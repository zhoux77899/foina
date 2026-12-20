import assert from 'node:assert/strict';
import { createHmac, randomUUID } from 'node:crypto';
import { EventEmitter, once } from 'node:events';
import { mkdir, mkdtemp, realpath, rm, writeFile } from 'node:fs/promises';
import { createServer as createHttpServer } from 'node:http';
import { createServer as createSocketServer } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createInterface } from 'node:readline';
import { setTimeout as delay } from 'node:timers/promises';
import test from 'node:test';
import { isCompletionReview, originalRequest } from './provider-requests.mjs';
import { createRuntimeFixture } from './runtime-fixture.mjs';

async function createProvider() {
  const paused = new Map();
  const requests = [];
  const available = new EventEmitter();
  const server = createHttpServer(async (request, response) => {
    try {
      if (request.url !== '/v1/chat/completions') return response.writeHead(404).end();
      const buffers = [];
      for await (const buffer of request) buffers.push(buffer);
      const { messages } = JSON.parse(Buffer.concat(buffers).toString('utf8'));
      const prompt = originalRequest(messages.at(-1).content);
      const repeated = requests.some((history) => originalRequest(history.at(-1).content) === prompt);
      requests.push(messages);
      response.writeHead(200, { 'content-type': 'text/event-stream' });

      function part(delta, finishReason) {
        return `data: ${JSON.stringify({
          id: 'fixture', model: 'fixture-model', object: 'chat.completion.chunk', created: 1,
          choices: [{ index: 0, delta, finish_reason: finishReason }],
        })}\n\n`;
      }

      function finish(text) {
        if (response.destroyed) return;
        response.end(part({ content: text.slice(0, 3) }, null) + part({ content: text.slice(3) }, null)
          + part({}, 'stop') + 'data: [DONE]\n\n');
      }

      if (isCompletionReview(messages)) {
        finish('{"decision":"finish"}');
      } else if ((prompt === 'Pause this reply' && !repeated) || prompt === 'Interrupt this reply') {
        response.write(part({ role: 'assistant', content: 'Partial reply' }, null));
        paused.set(prompt, finish);
      } else if (prompt === 'Slow first reply') {
        response.flushHeaders();
        paused.set(prompt, finish);
      } else if (prompt === 'Large reply') {
        finish('x'.repeat(4 * 1024 * 1024 + 32));
      } else if (prompt.startsWith('Write a short title')) {
        finish('Stored title');
      } else if (prompt === 'Pause this reply') {
        finish('Retried successfully');
      } else {
        finish('Remembered cedar');
      }
      if (paused.has(prompt)) available.emit(prompt);
    } catch {
      response.destroy();
    }
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  return {
    baseUrl: `http://127.0.0.1:${server.address().port}/v1`,
    requests,
    async waitForPause(prompt, signal) {
      if (!paused.has(prompt)) await once(available, prompt, { signal });
    },
    complete(prompt) {
      const finish = paused.get(prompt);
      assert.ok(finish, `Provider did not pause for ${prompt}`);
      paused.delete(prompt);
      finish(' late text');
    },
    async close() {
      const closed = once(server, 'close');
      server.close();
      server.closeAllConnections();
      await closed;
    },
  };
}

async function nextMatching(updates, predicate) {
  for (;;) {
    const { value, done } = await updates.next();
    assert.equal(done, false, 'Conversation observation ended before the expected update');
    if (predicate(value)) return value;
  }
}

async function terminalRun(client, accepted, signal) {
  assert.equal(accepted.status, 'accepted');
  for await (const update of client.observeConversation(accepted.session.id, signal)) {
    const run = update.type === 'snapshot'
      ? update.snapshot.runs.find(({ id }) => id === accepted.run.id)
      : update.type === 'run' && update.run.id === accepted.run.id ? update.run : undefined;
    if (run && run.status !== 'running') return run;
  }
  assert.fail('Conversation observation ended before its Run settled');
}

async function createConversationFixture(t) {
  const directory = await mkdtemp(join(tmpdir(), 'foina-conversation-runtime-'));
  const runtime = createRuntimeFixture(join(directory, 'runtime'));
  const provider = await createProvider();
  t.after(async () => {
    try {
      await runtime.stop();
    } finally {
      await provider.close();
      await rm(directory, { recursive: true, force: true, maxRetries: 5 });
    }
  });

  const project = join(directory, 'project');
  await mkdir(project);
  const workspacePath = await realpath(project);
  return { runtime, provider, workspacePath };
}

async function configureModel(client, provider) {
  const result = await client.modelCommand({ action: 'save-provider', provider: {
    label: 'Local fixture', protocol: 'openai-completions', baseUrl: provider.baseUrl, auth: 'none',
    models: [{ id: 'fixture-model', label: 'Fixture model' }, { id: 'alternate-model', label: 'Alternate model' }],
  } });
  assert.equal(result.status, 'configuration');
  const connection = result.configuration.connections.find(({ label }) => label === 'Local fixture');
  return { connectionId: connection.id, modelId: 'fixture-model' };
}

test('competing clients share one active Run and one outcome when cancellation races completion', { timeout: 25_000 }, async (t) => {
  const { runtime, provider, workspacePath } = await createConversationFixture(t);
  const { client, observer } = runtime;
  const model = await configureModel(client, provider);
  const { id: sessionId } = await client.createSession(workspacePath, 'Contested Session');
  const stream = observer.observeConversation(sessionId, t.signal)[Symbol.asyncIterator]();
  await nextMatching(stream, (event) => event.type === 'snapshot');
  const prompts = ['Pause this reply', 'Interrupt this reply'];
  const results = await Promise.all([client, observer].map((source, index) => source.submitPrompt({
    sessionId, model, text: prompts[index], requestId: String(index),
  })));
  const winner = results.findIndex(({ status }) => status === 'accepted');
  assert.notEqual(winner, -1);
  const accepted = results[winner];
  const id = accepted.run.id;
  const rejected = prompts[1 - winner];
  assert.deepEqual(results[1 - winner], { status: 'busy', runId: id });
  await nextMatching(stream, (event) => event.type === 'text' && event.text === 'Partial reply');
  const active = await client.readConversation(sessionId);
  assert.deepEqual(active.runs, [accepted.run]);
  assert.deepEqual(active.messages.map(({ text }) => text), [prompts[winner], 'Partial reply']);
  assert.ok(provider.requests.some((messages) => originalRequest(messages.at(-1).content) === prompts[winner]));

  const cancellation = observer.cancelRun(sessionId, id);
  provider.complete(prompts[winner]);
  const canceled = await cancellation;
  const first = await nextMatching(stream, (event) => event.type === 'run');
  assert.equal(first.run.id, id);
  assert.equal(first.run.status, canceled ? 'canceled' : 'completed');
  assert.deepEqual((await client.readConversation(sessionId)).runs, [first.run]);

  const next = await client.submitPrompt({ sessionId, text: 'Slow first reply', requestId: 'next' });
  assert.equal(next.status, 'accepted');
  await provider.waitForPause('Slow first reply', t.signal);
  assert.equal(await observer.cancelRun(sessionId, id), false);
  provider.complete('Slow first reply');
  const started = await nextMatching(stream, (event) => event.type === 'run');
  assert.deepEqual(started.run, next.run);
  const ended = await nextMatching(stream, (event) => event.type === 'run');
  assert.deepEqual(ended.run, { ...next.run, status: 'completed' });
  await stream.return();
  const final = await client.readConversation(sessionId);
  assert.deepEqual(final.runs, [first.run, ended.run]);
  assert.deepEqual(final.messages.filter(({ role }) => role === 'user').map(({ text }) => text), [prompts[winner], 'Slow first reply']);
  assert.ok(!JSON.stringify(provider.requests).includes(rejected), 'The rejected prompt reached the provider');
});

test('deduplicates drafts, preserves partial output, and recovers an interrupted Run', { timeout: 45_000 }, async (t) => {
  const { runtime, provider, workspacePath } = await createConversationFixture(t);
  const { client, observer } = runtime;
  const missing = await client.submitPrompt({ workspacePath, text: 'Needs model', requestId: 'no-model' });
  assert.deepEqual(missing, { status: 'failed', reason: 'model-required' });
  assert.deepEqual(await observer.listSessions(workspacePath), []);
  const model = await configureModel(client, provider);
  const opening = { workspacePath, text: 'Remember cedar', requestId: 'draft', model };
  const [accepted, repeated] = await Promise.all([client.submitPrompt(opening), observer.submitPrompt(opening)]);
  assert.equal(accepted.status, 'accepted');
  assert.equal(repeated.status, 'accepted');
  assert.equal(repeated.session.id, accepted.session.id);
  assert.equal(repeated.run.id, accepted.run.id);
  const sessionId = accepted.session.id;
  assert.equal((await observer.listSessions(workspacePath)).length, 1);
  await assert.rejects(client.submitPrompt({ ...opening, text: 'Different draft' }), { code: 'invalid-request' });

  const clientSignal = new AbortController();
  const updates = client.observeConversation(sessionId, AbortSignal.any([clientSignal.signal, t.signal]))[Symbol.asyncIterator]();
  const initial = await nextMatching(updates, ({ type }) => type === 'snapshot');
  if (initial.snapshot.runs[0].status === 'running') {
    await nextMatching(updates, (event) => event.type === 'run' && event.run.status === 'completed');
  }
  assert.equal(provider.requests.filter((history) => originalRequest(history.at(-1).content) === 'Remember cedar').length, 1);
  assert.equal(provider.requests.filter(isCompletionReview).length, 1);
  const followUp = await client.submitPrompt({ sessionId, text: 'Pause this reply', requestId: 'paused' });
  assert.equal(followUp.status, 'accepted');
  await nextMatching(updates, (event) => event.type === 'text' && event.text === 'Partial reply');
  clientSignal.abort();
  await updates.return();

  const joined = observer.observeConversation(sessionId, t.signal)[Symbol.asyncIterator]();
  const joinedSnapshot = await nextMatching(joined, ({ type }) => type === 'snapshot');
  assert.equal(joinedSnapshot.snapshot.messages.at(-1).text, 'Partial reply');
  assert.equal(joinedSnapshot.snapshot.runs.at(-1).status, 'running');
  assert.deepEqual(await observer.submitPrompt({ sessionId, text: 'Competing prompt', requestId: 'busy' }), {
    status: 'busy', runId: followUp.run.id,
  });
  await delay(2_100, undefined, { signal: t.signal });
  assert.equal(await client.cancelRun(sessionId, followUp.run.id), true);
  assert.equal(await observer.cancelRun(sessionId, followUp.run.id), false);
  const cancellation = await nextMatching(joined, (event) => event.type === 'run' && event.run.status === 'canceled');
  assert.equal(cancellation.run.id, followUp.run.id);
  provider.complete('Pause this reply');
  assert.equal((await observer.readConversation(sessionId)).messages.at(-1).text, 'Partial reply');

  const retry = await observer.submitPrompt({ sessionId, text: '', requestId: 'retry', retryRunId: followUp.run.id });
  assert.equal(retry.status, 'accepted');
  assert.notEqual(retry.run.id, followUp.run.id);
  assert.equal(retry.run.userMessageId, followUp.run.userMessageId);
  await nextMatching(joined, (event) => event.type === 'run' && event.run.id === retry.run.id && event.run.status === 'completed');
  assert.equal((await observer.readConversation(sessionId)).messages.filter(({ role }) => role === 'user').length, 2);

  const interrupted = await client.submitPrompt({ sessionId, text: 'Interrupt this reply', requestId: 'interrupted' });
  assert.equal(interrupted.status, 'accepted');
  await nextMatching(joined, (event) => event.type === 'text' && event.text === 'Partial reply');
  const history = provider.requests.find((messages) => originalRequest(messages.at(-1).content) === 'Interrupt this reply');
  assert.equal(history[0].role, 'system');
  assert.deepEqual(history.slice(1, -1).map(({ role, content }) => [role, content]), [
    ['user', 'Remember cedar'], ['assistant', 'Remembered cedar'], ['user', 'Pause this reply'],
    ['assistant', 'Retried successfully'],
  ]);
  assert.equal(history.at(-1).role, 'user');
  assert.equal(originalRequest(history.at(-1).content), 'Interrupt this reply');
  await joined.return();
  await runtime.stop();
  provider.complete('Interrupt this reply');
  await client.connect();
  const restored = await observer.readConversation(sessionId);
  assert.equal(restored.session.id, sessionId);
  assert.deepEqual(restored.model, model);
  assert.equal(restored.runs.at(-1).id, interrupted.run.id);
  assert.equal(restored.runs.at(-1).status, 'interrupted');
  assert.equal(restored.messages.at(-1).text, 'Partial reply');

  const earlierSession = await client.createSession(workspacePath, 'Earlier Session');
  const laterSession = await client.createSession(workspacePath, 'Later Session');
  const alternate = { ...model, modelId: 'alternate-model' };
  const earlier = await observer.submitPrompt({
    sessionId: earlierSession.id, text: 'Slow first reply', requestId: 'earlier', model,
  });
  await provider.waitForPause('Slow first reply', t.signal);
  const later = await client.submitPrompt({
    sessionId: laterSession.id, text: 'Quick reply', requestId: 'later', model: alternate,
  });
  assert.equal((await terminalRun(client, later, t.signal)).status, 'completed');
  provider.complete('Slow first reply');
  assert.equal((await terminalRun(observer, earlier, t.signal)).status, 'completed');
  const failed = await client.submitPrompt({
    sessionId: laterSession.id, text: 'Unknown model', requestId: 'failed',
    model: { ...model, modelId: 'missing-model' },
  });
  assert.equal((await terminalRun(client, failed, t.signal)).failure, 'model-unavailable');
  const current = await observer.modelCommand({ action: 'configuration' });
  assert.equal(current.status, 'configuration');
  assert.deepEqual(current.configuration.recentModel, alternate);

  const largeTitle = 'a'.repeat(4 * 1024 * 1024 + 32);
  const largeSession = await client.createSession(workspacePath, largeTitle);
  const large = await observer.submitPrompt({
    sessionId: largeSession.id, text: 'Large reply', requestId: 'large', model,
  });
  assert.equal((await terminalRun(observer, large, t.signal)).status, 'completed');
  const largeSnapshot = await client.readConversation(largeSession.id);
  assert.ok(largeSnapshot.session.title === largeTitle);
  assert.equal(largeSnapshot.messages.at(-1).text.length, 4 * 1024 * 1024 + 32);
});

test('checks the conversation version and waits for a busy Runtime during a Session', { timeout: 30_000 }, async (t) => {
  const directory = await mkdtemp(join(tmpdir(), 'foina-runtime-capability-'));
  const runtime = createRuntimeFixture(join(directory, 'runtime'));
  const endpoint = process.platform === 'win32' ? `\\\\.\\pipe\\foina-runtime-${randomUUID()}` : join(directory, 'runtime.sock');
  const token = 'a'.repeat(64);
  const nonce = 'b'.repeat(64);
  const session = { id: 'session', workspacePath: directory, title: 'Session', createdAt: new Date().toISOString() };
  let conversationVersion;
  let delayChallenge = false;
  const received = [];
  const server = createSocketServer((socket) => {
    const lines = createInterface({ input: socket });
    void (async () => {
      const [line] = await once(lines, 'line');
      const { nonce: clientNonce } = JSON.parse(line);
      const proof = createHmac('sha256', Buffer.from(token, 'hex'))
        .update(`foina-runtime-v1:server:${clientNonce}:${nonce}`).digest('hex');
      // Windows process creation can delay the next handshake past the two-second discovery timeout.
      if (delayChallenge) await delay(2300);
      if (socket.destroyed) return;
      const request = once(lines, 'line');
      socket.write(`${JSON.stringify({ nonce, proof })}\n`);
      const [body] = await request;
      const { command } = JSON.parse(body).request;
      received.push(command);
      if (command === 'open-session' || command === 'answer-agent-question') await delay(2300);
      const result = command === 'identity'
        ? { id: 'fixture-runtime', pid: process.pid, conversationVersion }
        : command === 'open-session' ? session : { status: 'stale' };
      socket.end(`${JSON.stringify({ ok: true, result })}\n`);
    })().catch(() => socket.destroy());
  });
  let stopped = false;
  t.after(async () => {
    if (!stopped) await runtime.stop();
    if (server.listening) {
      const closed = once(server, 'close');
      server.close();
      await closed;
    }
    await rm(directory, { recursive: true, force: true, maxRetries: 5 });
  });

  await runtime.client.connect();
  await runtime.stop();
  stopped = true;
  server.listen(endpoint);
  await once(server, 'listening');
  await writeFile(join(runtime.directory, 'endpoint.json'), JSON.stringify({ version: 1, endpoint, token }), { mode: 0o600 });
  await assert.rejects(runtime.observer.connect(), { code: 'legacy-runtime-active' });
  conversationVersion = 2;
  await assert.rejects(runtime.observer.connect(), { code: 'legacy-runtime-active' });
  conversationVersion = 3;
  await assert.rejects(runtime.observer.connect(), { code: 'legacy-runtime-active' });
  conversationVersion = 4;
  await runtime.observer.connect();
  delayChallenge = true;
  // The desktop verifies the Session's workspace before forwarding a decision.
  const opened = await runtime.observer.openSession(session.id);
  assert.deepEqual(opened, session);
  assert.deepEqual(await runtime.observer.answerAgentApproval(opened.id, 'activity', 'approve'), { status: 'stale' });
  delayChallenge = false;
  assert.deepEqual(await runtime.observer.answerAgentQuestion(opened.id, 'question', [{ skipped: true }]), { status: 'stale' });
  assert.deepEqual(received, [
    'identity', 'identity', 'identity', 'identity', 'open-session', 'answer-agent-approval', 'answer-agent-question',
  ]);
});
