import assert from 'node:assert/strict';
import { once } from 'node:events';
import { mkdir, mkdtemp, readFile, realpath, rm, writeFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { createRuntimeFixture } from './runtime-fixture.mjs';

async function providerFor(handle) {
  const requests = [];
  const server = createServer(async (request, response) => {
    const chunks = [];
    for await (const chunk of request) chunks.push(chunk);
    const payload = JSON.parse(Buffer.concat(chunks).toString());
    requests.push(payload);
    const answer = await handle(payload.messages);
    const frame = (delta, finish_reason = null) => `data: ${JSON.stringify({
      id: 'agent-fixture', model: 'agent-fixture', object: 'chat.completion.chunk', created: 1,
      choices: [{ index: 0, delta, finish_reason }],
    })}\n\n`;
    const reply = typeof answer === 'string'
      ? frame({ role: 'assistant', content: answer }) + frame({}, 'stop')
      : frame({ role: 'assistant', tool_calls: answer.map(([name, args], index) => ({
        index, id: `call_foina_${index}`, type: 'function', function: { name, arguments: JSON.stringify(args) },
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
  await writeFile(join(workspacePath, 'private.txt'), 'denied content marker');
  await writeFile(join(workspacePath, '.agents', 'skills', 'review-fixture', 'SKILL.md'),
    '---\nname: review-fixture\ndescription: Fixture skill for a workspace review.\n---\nSKILL INSTRUCTIONS MARKER\n');

  const command = process.platform === 'win32'
    ? "Add-Content -LiteralPath command-marker.txt -Value executed; Write-Output 'command stdout marker'"
    : "printf 'executed\\n' >> command-marker.txt; printf 'command stdout marker\\n'";
  const provider = await providerFor((messages) => {
    const last = messages.at(-1);
    if (last.role === 'tool') return 'Finished all approvals.';
    if (last.content.startsWith('Write a short title')) return 'Agent approvals';
    if (last.content === 'Leave a pending approval') return [['read_file', { path: 'private.txt' }]];
    if (last.content === 'Reuse prior results') {
      return messages.some(({ role, content }) => role === 'tool' && content === original)
        ? 'Recovered the approved original.' : 'The approved original is absent.';
    }
    return [
      ['read_file', { path: 'private.txt' }],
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
  assert.equal((await client.agentSkills(workspacePath)).skills.some(({ name }) => name === 'review-fixture'), false);
  const trusted = await observer.trustProjectSkills(workspacePath, true);
  assert.equal(trusted.projectTrusted, true);
  assert.ok(trusted.skills.some(({ name }) => name === 'review-fixture'));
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
});
