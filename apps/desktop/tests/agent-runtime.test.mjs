import assert from 'node:assert/strict';
import { once } from 'node:events';
import { mkdir, mkdtemp, readFile, realpath, rm, writeFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { isCompletionReview, originalRequest } from './provider-requests.mjs';
import { createRuntimeFixture } from './runtime-fixture.mjs';

async function providerFor(handle) {
  const requests = [];
  const server = createServer(async (request, response) => {
    const chunks = [];
    for await (const chunk of request) chunks.push(chunk);
    const payload = JSON.parse(Buffer.concat(chunks).toString());
    requests.push(payload);
    const requestIndex = requests.length;
    const answer = await handle(payload.messages);
    const frame = (delta, finish_reason = null) => `data: ${JSON.stringify({
      id: 'agent-fixture', model: 'agent-fixture', object: 'chat.completion.chunk', created: 1,
      choices: [{ index: 0, delta, finish_reason }],
    })}\n\n`;
    const reply = typeof answer === 'string'
      ? frame({ role: 'assistant', content: answer }) + frame({}, 'stop')
      : frame({ role: 'assistant', tool_calls: answer.map(([name, args], index) => ({
        index, id: `call_foina_${requestIndex}_${index}`, type: 'function', function: { name, arguments: JSON.stringify(args) },
      })) }) + frame({}, 'tool_calls');
    response.writeHead(200, { 'content-type': 'text/event-stream' });
    response.end(`${reply}data: [DONE]\n\n`);
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  return {
    requests,
    url: `http://127.0.0.1:${server.address().port}/v1`,
    async close() {
      const closed = once(server, 'close');
      server.close();
      server.closeAllConnections();
      await closed;
    },
  };
}

async function waitFor(client, sessionId, signal, pick) {
  for await (const update of client.observeConversation(sessionId, signal)) {
    const match = pick(update);
    if (match) return match;
  }
  assert.fail('Conversation observation ended before the expected update');
}

function pending(client, sessionId, signal, action) {
  return waitFor(client, sessionId, signal, (update) => {
    const activities = update.type === 'snapshot' ? update.snapshot.activities : update.type === 'activity' ? [update.activity] : [];
    return activities.find((activity) => activity.kind === 'tool' && activity.status === 'pending' && activity.tool.action === action);
  });
}

function terminal(client, sessionId, signal, runId) {
  return waitFor(client, sessionId, signal, (update) => {
    const runs = update.type === 'snapshot' ? update.snapshot.runs : update.type === 'run' ? [update.run] : [];
    return runs.find((run) => run.id === runId && run.status !== 'running');
  });
}

test('runs approved tools in order and restores their results without executing them again', { timeout: 35_000 }, async (t) => {
  const directory = await mkdtemp(join(tmpdir(), 'foina-agent-runtime-'));
  const runtime = createRuntimeFixture(join(directory, 'runtime'));
  const project = join(directory, 'project');
  const outside = join(directory, 'outside');
  await mkdir(join(project, '.agents', 'skills', 'review-fixture'), { recursive: true });
  await mkdir(outside);
  const workspacePath = await realpath(project);
  const outsidePath = await realpath(outside);
  const note = join(outsidePath, 'notes.txt');
  const original = 'approved original fixture\n';
  const edited = 'approved edited fixture\n';
  const commandMarker = join(workspacePath, 'command-marker.txt');
  await writeFile(note, original);
  const privateFile = join(outsidePath, 'private.txt');
  await writeFile(privateFile, 'denied content marker');
  await writeFile(join(workspacePath, '.agents', 'skills', 'review-fixture', 'SKILL.md'),
    '---\nname: review-fixture\ndescription: Fixture skill for a workspace review.\n---\nSKILL INSTRUCTIONS MARKER\n');

  const command = process.platform === 'win32'
    ? "Add-Content -LiteralPath command-marker.txt -Value executed; Write-Output 'command stdout marker'"
    : "printf 'executed\\n' >> command-marker.txt; printf 'command stdout marker\\n'";
  const provider = await providerFor((messages) => {
    const last = messages.at(-1);
    if (isCompletionReview(messages)) return '{"decision":"finish"}';
    if (last.role === 'tool') return 'Finished all approvals.';
    const prompt = originalRequest(last.content);
    if (prompt.startsWith('Write a short title')) return 'Agent approvals';
    if (prompt === 'Leave a pending approval') return [['read_file', { path: privateFile }]];
    if (prompt === 'Reuse prior results') {
      return messages.some(({ role, content }) => role === 'tool' && content === original)
        ? 'Recovered the approved original.' : 'The approved original is absent.';
    }
    return [
      ['read_file', { path: privateFile }],
      ['read_file', { path: note }],
      ['edit_file', { path: note, oldText: original, newText: edited }],
      ['run_command', { command }],
      ['search_files', { path: outsidePath, query: 'edited fixture' }],
      ['use_skill', { name: 'review-fixture' }],
    ];
  });
  t.after(async () => {
    try {
      await runtime.stop();
    } finally {
      await provider.close();
      await rm(directory, { recursive: true, force: true, maxRetries: 5 });
    }
  });

  const { client, observer } = runtime;
  const configuration = await client.modelCommand({ action: 'save-provider', provider: {
    label: 'Agent fixture', protocol: 'openai-completions', baseUrl: provider.url, auth: 'none',
    models: [{ id: 'agent-fixture', label: 'Agent fixture' }],
  } });
  assert.equal(configuration.status, 'configuration');
  assert.ok((await client.agentSkills(workspacePath)).skills.some(({ name }) => name === 'review-fixture'));
  const opened = await client.submitPrompt({ workspacePath, requestId: 'agent-tools', text: 'Run the fixture tools', model: {
    connectionId: configuration.configuration.connections[0].id, modelId: 'agent-fixture',
  } });
  assert.equal(opened.status, 'accepted');
  const sessionId = opened.session.id;
  const denied = await pending(observer, sessionId, t.signal, 'read_file');
  assert.equal((await client.readConversation(sessionId)).activities.length, 1);
  assert.equal(await observer.agentOutput(sessionId, denied.id), null);
  assert.equal(provider.requests.some(({ messages }) => messages.some(({ role }) => role === 'tool')), false);
  const other = await client.createSession(workspacePath, 'Other chat');
  assert.deepEqual(await client.answerAgentApproval(other.id, denied.id, 'approve'), { status: 'stale' });
  assert.deepEqual(await client.answerAgentApproval(sessionId, denied.id, 'deny'), { status: 'accepted' });
  assert.deepEqual(await observer.answerAgentApproval(sessionId, denied.id, 'approve'), { status: 'stale' });

  const allowed = await pending(observer, sessionId, t.signal, 'read_file');
  assert.equal(allowed.tool.external, true);
  assert.equal(allowed.tool.path, note);
  assert.deepEqual(await observer.answerAgentApproval(sessionId, allowed.id, 'approve'), { status: 'accepted' });

  const edit = await pending(client, sessionId, t.signal, 'edit_file');
  assert.match(edit.tool.diff, /approved edited fixture/);
  assert.equal(await readFile(note, 'utf8'), original);
  assert.deepEqual(await observer.answerAgentApproval(sessionId, edit.id, 'approve'), { status: 'accepted' });

  const execution = await pending(client, sessionId, t.signal, 'run_command');
  assert.equal(execution.tool.command, command);
  await assert.rejects(readFile(commandMarker), { code: 'ENOENT' });
  assert.deepEqual(await client.answerAgentApproval(sessionId, execution.id, 'approve'), { status: 'accepted' });
  assert.deepEqual(await observer.answerAgentApproval(sessionId, execution.id, 'approve'), { status: 'stale' });

  const search = await pending(observer, sessionId, t.signal, 'search_files');
  assert.equal(search.tool.external, true);
  assert.deepEqual(await client.answerAgentApproval(sessionId, search.id, 'approve'), { status: 'accepted' });
  assert.equal((await terminal(observer, sessionId, t.signal, opened.run.id)).status, 'completed');
  const snapshot = await observer.readConversation(sessionId);
  assert.deepEqual(snapshot.activities.map(({ status }) => status), ['denied', ...Array(5).fill('succeeded')]);
  assert.equal(snapshot.messages.at(-1).text, 'Finished all approvals.');
  assert.equal(await readFile(note, 'utf8'), edited);
  assert.equal((await readFile(commandMarker, 'utf8')).trim(), 'executed');
  assert.equal((await observer.agentOutput(sessionId, allowed.id)).text, original);
  assert.match((await observer.agentOutput(sessionId, execution.id)).text, /command stdout marker/);
  assert.match((await observer.agentOutput(sessionId, snapshot.activities.at(-1).id)).text, /SKILL INSTRUCTIONS MARKER/);
  assert.equal(JSON.stringify(provider.requests).includes('denied content marker'), false);

  const paused = await client.submitPrompt({ sessionId, requestId: 'leave-pending', text: 'Leave a pending approval' });
  const unfinished = await pending(observer, sessionId, t.signal, 'read_file');
  await runtime.stop();
  await client.connect();
  const restored = await observer.readConversation(sessionId);
  assert.equal(restored.runs.find(({ id }) => id === paused.run.id).status, 'interrupted');
  assert.equal(restored.activities.find(({ id }) => id === unfinished.id).status, 'expired');
  assert.equal((await observer.agentOutput(sessionId, allowed.id)).text, original);
  assert.deepEqual(await client.answerAgentApproval(sessionId, unfinished.id, 'approve'), { status: 'stale' });
  assert.equal((await readFile(commandMarker, 'utf8')).trim(), 'executed');
  const followUp = await client.submitPrompt({ sessionId, requestId: 'use-history', text: 'Reuse prior results' });
  assert.equal((await terminal(observer, sessionId, t.signal, followUp.run.id)).status, 'completed');
  assert.equal((await observer.readConversation(sessionId)).messages.at(-1).text, 'Recovered the approved original.');

  const contested = await client.submitPrompt({ sessionId, requestId: 'conflict', text: 'Leave a pending approval' });
  const approval = await pending(observer, sessionId, t.signal, 'read_file');
  const decisions = await Promise.all([
    client.answerAgentApproval(sessionId, approval.id, 'approve'),
    observer.answerAgentApproval(sessionId, approval.id, 'deny'),
  ]);
  assert.deepEqual(decisions.map(({ status }) => status).sort(), ['accepted', 'stale']);
  const approved = decisions[0].status === 'accepted';
  assert.equal((await terminal(observer, sessionId, t.signal, contested.run.id)).status, 'completed');
  const recorded = (await client.readConversation(sessionId)).activities.at(-1);
  assert.equal(recorded.id, approval.id);
  assert.equal(recorded.status, approved ? 'succeeded' : 'denied');
  const output = await observer.agentOutput(sessionId, approval.id);
  assert.equal(output?.text, approved ? 'denied content marker' : undefined);
  const result = provider.requests.filter(({ messages }) => messages.at(-1).role === 'tool').at(-1);
  assert.equal(result.messages.at(-1).content, approved ? 'denied content marker' : 'The user denied this tool call.');
});

test('discovers, asks, edits and verifies a repair after four completion reviews in one Run', { timeout: 55_000 }, async (t) => {
  const directory = await mkdtemp(join(tmpdir(), 'foina-review-runtime-'));
  const runtime = createRuntimeFixture(join(directory, 'runtime'));
  const project = join(directory, 'project');
  await mkdir(project);
  const workspacePath = await realpath(project);
  const stateFile = join(workspacePath, 'state.txt');
  const ruleFile = join(workspacePath, 'AGENTS.md');
  await writeFile(stateFile, 'state=original');
  await writeFile(join(workspacePath, 'ignored.txt'), 'state=ignored');
  await writeFile(join(workspacePath, '.gitignore'), 'ignored.txt\n');
  await writeFile(ruleFile, 'Use the verification check. FIRST_RULE_MARKER');

  const command = process.platform === 'win32'
    ? "if ((Get-Content -Raw -LiteralPath state.txt) -eq 'state=fixed') { Write-Output 'check passed' } else { Write-Output 'check failed'; exit 7 }"
    : "if [ \"$(cat state.txt)\" = state=fixed ]; then printf 'check passed\\n'; else printf 'check failed\\n'; exit 7; fi";
  const request = 'Update the state and verify it';
  const blockedRequest = 'Use the missing setting';
  const handoff = 'I checked for the setting and found it missing. Please tell me its value before I continue.';
  const questions = [
    { question: 'Which state?', options: [{ label: 'original' }, { label: 'fixed', recommended: true }] },
    { question: 'Any extra checks?' },
  ];
  const answers = [{ selected: [1] }, { skipped: true }];
  const replies = [
    'Ready to finish before doing any work.',
    [['glob_files', { pattern: '**/*.txt' }]],
    (path) => [['search_files', { mode: 'regex', query: '^state=[a-z]+$', glob: path }]],
    (match) => [['read_file', { path: match.split(':')[0] }]],
    [['ask_question', { questions }]],
    [['edit_file', { path: 'state.txt', mode: 'replace', oldText: 'original', newText: 'broken' }]],
    [['run_command', { command }]],
    'The check failed. I could stop here.',
    'I found the invalid state.',
    'I have identified how to repair it.',
    [['edit_file', { path: 'state.txt', mode: 'replace', oldText: 'broken', newText: 'fixed' }]],
    [['run_command', { command }]],
    'I repaired the state and the check passed.',
  ];
  let turn = 0;
  let reviewCount = 0;
  const provider = await providerFor((messages) => {
    const last = messages.at(-1).content;
    if (isCompletionReview(messages)) {
      const review = JSON.parse(last);
      if (review.request === blockedRequest) return '{"decision":"blocked"}';
      if (review.request === request && ++reviewCount <= 4) {
        return JSON.stringify({ decision: 'continue', feedback: `PRIVATE_REVIEW_MARKER ${reviewCount}` });
      }
      return '{"decision":"finish"}';
    }
    const prompt = originalRequest(last);
    if (prompt === blockedRequest) return handoff;
    if (prompt === 'Leave a question open') return [['ask_question', { questions }]];
    const reply = replies[turn++];
    return typeof reply === 'function' ? reply(last) : reply ?? 'Unexpected work request.';
  });
  t.after(async () => {
    try {
      await runtime.stop();
    } finally {
      await provider.close();
      await rm(directory, { recursive: true, force: true, maxRetries: 5 });
    }
  });

  const { client, observer } = runtime;
  const configuration = await client.modelCommand({ action: 'save-provider', provider: {
    label: 'Review fixture', protocol: 'openai-completions', baseUrl: provider.url, auth: 'none',
    models: [{ id: 'agent-fixture', label: 'Agent fixture' }],
  } });
  assert.equal(configuration.status, 'configuration');
  const model = { connectionId: configuration.configuration.connections[0].id, modelId: 'agent-fixture' };
  const { id: sessionId } = await client.createSession(workspacePath, 'Completion review');
  const opened = await client.submitPrompt({ sessionId, requestId: 'review-and-repair', text: request, model });
  assert.equal(opened.status, 'accepted');
  const pendingQuestion = () => waitFor(observer, sessionId, t.signal, (update) => {
    const activities = update.type === 'snapshot' ? update.snapshot.activities : update.type === 'activity' ? [update.activity] : [];
    return activities.find((item) => item.kind === 'question' && item.status === 'pending');
  });
  const question = await pendingQuestion();
  assert.deepEqual(question.questions, questions);
  assert.deepEqual((await client.readConversation(sessionId)).activities.at(-1), question);
  assert.equal(await readFile(stateFile, 'utf8'), 'state=original');
  assert.deepEqual(await client.answerAgentApproval(sessionId, question.id, 'approve'), { status: 'stale' });
  await assert.rejects(client.answerAgentQuestion(sessionId, question.id, [{ selected: [5] }, { skipped: true }]), {
    code: 'invalid-request',
  });
  const decisions = await Promise.all([client, observer].map((source) => source.answerAgentQuestion(sessionId, question.id, answers)));
  assert.deepEqual(decisions.map(({ status }) => status).sort(), ['accepted', 'stale']);
  const initialCheck = await pending(observer, sessionId, t.signal, 'run_command');
  assert.equal(await readFile(stateFile, 'utf8'), 'state=broken');
  assert.equal(await observer.agentOutput(sessionId, initialCheck.id), null);
  assert.deepEqual(await client.answerAgentApproval(sessionId, initialCheck.id, 'approve'), { status: 'accepted' });
  const finalCheck = await pending(client, sessionId, t.signal, 'run_command');
  assert.notEqual(finalCheck.id, initialCheck.id);
  assert.equal(await readFile(stateFile, 'utf8'), 'state=fixed');
  assert.equal(await observer.agentOutput(sessionId, finalCheck.id), null);
  assert.deepEqual(await observer.answerAgentApproval(sessionId, finalCheck.id, 'approve'), { status: 'accepted' });

  assert.equal((await terminal(observer, sessionId, t.signal, opened.run.id)).status, 'completed');
  const snapshot = await observer.readConversation(sessionId);
  assert.deepEqual(snapshot.runs.map(({ id, status }) => [id, status]), [[opened.run.id, 'completed']]);
  assert.deepEqual(snapshot.messages.filter(({ role }) => role === 'user').map(({ text }) => text), [request]);
  assert.equal(snapshot.messages.at(-1).text, 'I repaired the state and the check passed.');
  assert.deepEqual(snapshot.activities.map((item) => item.tool?.action ?? item.kind), [
    'glob_files', 'search_files', 'read_file', 'question', 'edit_file', 'run_command', 'edit_file', 'run_command',
  ]);
  assert.deepEqual(snapshot.activities.map(({ approval, status }) => [approval, status]), [
    ['automatic', 'succeeded'], ['automatic', 'succeeded'], ['automatic', 'succeeded'], [undefined, 'answered'],
    ['automatic', 'succeeded'], ['user', 'failed'],
    ['automatic', 'succeeded'], ['user', 'succeeded'],
  ]);
  const [glob, search, read, answered, edit] = snapshot.activities;
  assert.equal((await observer.agentOutput(sessionId, glob.id)).text, 'state.txt');
  assert.equal((await observer.agentOutput(sessionId, search.id)).text, 'state.txt:1: state=original');
  assert.equal((await observer.agentOutput(sessionId, read.id)).text, 'state=original');
  assert.deepEqual(answered.answers, answers);
  assert.equal(edit.tool.mode, 'replace');
  assert.doesNotMatch(edit.tool.diff, /state=/);
  assert.equal((await observer.agentOutput(sessionId, initialCheck.id)).exitCode, 7);
  assert.match((await observer.agentOutput(sessionId, finalCheck.id)).text, /check passed/);
  assert.equal(JSON.stringify(snapshot).includes('PRIVATE_REVIEW_MARKER'), false);
  const checks = provider.requests.filter(({ messages }) => isCompletionReview(messages));
  assert.equal(checks.length, 5);
  assert.ok(checks.every(({ tools }) => tools === undefined));
  const answeredText = JSON.parse(checks.at(-1).messages.at(-1).content).evidence.answers[0].text;
  assert.deepEqual(JSON.parse(answeredText), [
    { question: 'Which state?', selected: ['fixed'] }, { question: 'Any extra checks?', skipped: true },
  ]);
  const workRequests = provider.requests.filter(({ messages }) => !isCompletionReview(messages));
  assert.equal(workRequests.length, replies.length);
  assert.equal(workRequests[5].messages.at(-1).content, answeredText);
  assert.ok(workRequests.every(({ messages }) => JSON.stringify(messages).split('FIRST_RULE_MARKER').length === 2));

  await writeFile(ruleFile, 'Use the latest instructions. SECOND_RULE_MARKER');
  const blocked = await observer.submitPrompt({ sessionId, requestId: 'blocked', text: blockedRequest });
  assert.equal(blocked.status, 'accepted');
  const end = await terminal(client, sessionId, t.signal, blocked.run.id);
  assert.equal(end.status, 'completed');
  assert.equal(end.endReason, 'blocked');
  assert.equal(end.failure, undefined);
  const latestWork = provider.requests.filter(({ messages }) => !isCompletionReview(messages)).at(-1);
  assert.match(JSON.stringify(latestWork.messages), /SECOND_RULE_MARKER/);
  assert.doesNotMatch(JSON.stringify(latestWork.messages), /FIRST_RULE_MARKER|PRIVATE_REVIEW_MARKER/);
  const paused = await client.submitPrompt({ sessionId, requestId: 'pause', text: 'Leave a question open' });
  const unanswered = await pendingQuestion();
  const count = provider.requests.length;
  await runtime.stop();
  await client.connect();
  const restored = await observer.readConversation(sessionId);
  assert.equal(restored.runs.at(-2).endReason, 'blocked');
  assert.equal(restored.messages.at(-3).text, handoff);
  assert.equal(restored.runs.at(-1).id, paused.run.id);
  assert.equal(restored.runs.at(-1).status, 'interrupted');
  assert.equal(restored.activities.at(-1).status, 'expired');
  assert.deepEqual(restored.activities.find(({ id }) => id === answered.id), answered);
  assert.deepEqual(await client.answerAgentQuestion(sessionId, unanswered.id, answers), { status: 'stale' });
  assert.equal((await observer.agentOutput(sessionId, read.id)).text, 'state=original');
  assert.equal(await readFile(stateFile, 'utf8'), 'state=fixed');
  assert.equal(provider.requests.length, count);
});
