import assert from "node:assert/strict";
import { execFile, fork } from "node:child_process";
import { randomUUID } from "node:crypto";
import { once } from "node:events";
import { mkdir, mkdtemp, readFile, realpath, rm } from "node:fs/promises";
import { createConnection } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createInterface } from "node:readline";
import test from "node:test";
import { promisify } from "node:util";
import electronPath from "electron";
import { createRuntimeFixture, runtimeEntry } from "./runtime-fixture.mjs";

const runFile = promisify(execFile);

async function createFixture(t) {
  const directory = await mkdtemp(join(tmpdir(), "foina-runtime-test-"));
  const runtime = createRuntimeFixture(join(directory, "runtime"));
  t.after(async () => {
    try {
      await runtime.stop();
    } finally {
      await rm(directory, { recursive: true, force: true, maxRetries: 5 });
    }
  });

  const first = join(directory, "Example project");
  const second = join(directory, "Foina 桌面");
  await Promise.all([mkdir(first), mkdir(second)]);
  return { ...runtime, first: await realpath(first), second: await realpath(second) };
}

function launchContender(t, directory, workspacePath, title) {
  const script = new URL("./runtime-contender.mjs", import.meta.url);
  const child = fork(script, [directory, workspacePath, title], { stdio: ["ignore", "ignore", "inherit", "ipc"] });
  t.after(() => {
    if (child.exitCode === null && child.signalCode === null) child.kill();
  });
  const exited = once(child, "exit").then(([code, signal]) => {
    throw new Error(`Runtime contender ${child.pid} exited (${signal ?? code}) without responding`);
  });
  const response = () => Promise.race([once(child, "message").then(([message]) => message), exited]);
  return {
    ready: response(),
    start() {
      const result = response();
      child.send("start");
      return result;
    },
  };
}

test("independent cold starts share one Runtime and the same workspace Sessions", { timeout: 25_000 }, async (t) => {
  const { directory, first, second, observer } = await createFixture(t);
  await assert.rejects(observer.connect(), { code: "unavailable" });

  const alpha = launchContender(t, directory, first, "First Session");
  const beta = launchContender(t, directory, first, "Second Session");
  assert.deepEqual(await Promise.all([alpha.ready, beta.ready]), ["ready", "ready"]);
  const [a, b] = await Promise.all([alpha.start(), beta.start()]);

  assert.notEqual(a.pid, b.pid);
  assert.notEqual(a.pid, a.identity.pid);
  assert.notEqual(b.pid, b.identity.pid);
  assert.deepEqual(a.identity, b.identity);
  assert.deepEqual(await observer.connect(), a.identity);
  await runFile(electronPath, [runtimeEntry, "--directory", directory], {
    env: { ...process.env, ELECTRON_RUN_AS_NODE: "1" },
    timeout: 8_000,
    windowsHide: true,
  });
  assert.deepEqual(await observer.connect(), a.identity);
  assert.notEqual(a.session.id, b.session.id);
  assert.equal(a.session.title, "First Session");
  assert.equal(b.session.title, "Second Session");
  assert.equal(a.session.workspacePath, first);
  assert.deepEqual(await observer.openSession(a.session.id), a.session);
  assert.deepEqual(await observer.openSession(b.session.id), b.session);
  assert.equal(await observer.openSession(randomUUID()), null);

  const sessions = await observer.listSessions(first);
  assert.equal(sessions.length, 2);
  assert.deepEqual(new Set(sessions), new Set([a.session, b.session]));
  assert.deepEqual(await observer.listSessions(second), []);
  const other = await observer.createSession(second, "Other Session");
  assert.equal(other.workspacePath, second);
  assert.equal(other.title, "Other Session");
  assert.deepEqual(await observer.listSessions(second), [other]);
  assert.deepEqual(await observer.listSessions(first), sessions);
});

test("a new Runtime opens the same persisted Session once", { timeout: 25_000 }, async (t) => {
  const fixture = await createFixture(t);
  const { client, observer, first } = fixture;
  const original = await client.connect();
  const session = await client.createSession(first, "Durable Session");
  await fixture.stop();
  await assert.rejects(observer.connect(), { code: "unavailable" });

  const restarted = await client.connect();
  assert.notEqual(restarted.id, original.id);
  assert.deepEqual(await observer.connect(), restarted);
  assert.deepEqual(await observer.listSessions(first), [session]);
  assert.deepEqual(await observer.openSession(session.id), session);
});

test("lists Sessions whose combined metadata exceeds a message frame", { timeout: 25_000 }, async (t) => {
  const { client, observer, first } = await createFixture(t);
  const titleSize = 3 * 1024 * 1024;
  const created = [];
  for (const character of ["A", "B", "C"]) {
    created.push(await client.createSession(first, character.repeat(titleSize)));
  }
  const sessions = await observer.listSessions(first);
  assert.deepEqual(sessions.map(({ id }) => id), created.reverse().map(({ id }) => id));
  assert.deepEqual(sessions.map(({ title }) => title.length), [titleSize, titleSize, titleSize]);
});

function requestWithInvalidProof(endpoint, workspacePath) {
  return new Promise((resolve, reject) => {
    const connection = createConnection(endpoint);
    const responses = [];
    const lines = createInterface({ input: connection });

    connection.setTimeout(5_000, () => connection.destroy(new Error("Runtime did not close the rejected connection")));
    connection.once("connect", () => {
      connection.write(`${JSON.stringify({ version: 1, nonce: "a".repeat(64) })}\n`);
    });
    lines.on("line", (line) => {
      responses.push(line);
      if (responses.length !== 1) return;

      const request = { command: "create-session", workspacePath, title: "Unauthorized Session" };
      connection.write(`${JSON.stringify({ proof: "0".repeat(64), request })}\n`);
    });
    connection.on("error", (error) => {
      if (error.code !== "ECONNRESET" || responses.length !== 1) reject(error);
    });
    connection.once("close", () => resolve(responses));
  });
}

test("the Runtime rejects an invalid credential before changing Sessions", { timeout: 15_000 }, async (t) => {
  const { client, observer, directory, first } = await createFixture(t);
  const identity = await client.connect();
  const { endpoint } = JSON.parse(await readFile(join(directory, "endpoint.json"), "utf8"));

  const responses = await requestWithInvalidProof(endpoint, first);
  assert.equal(responses.length, 1, "Only the handshake challenge should be returned");
  const challenge = JSON.parse(responses[0]);
  assert.match(challenge.nonce, /^[0-9a-f]{64}$/);
  assert.match(challenge.proof, /^[0-9a-f]{64}$/);
  assert.deepEqual(await observer.connect(), identity);
  assert.deepEqual(await observer.listSessions(first), []);
});
