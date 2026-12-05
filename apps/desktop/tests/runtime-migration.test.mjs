import assert from "node:assert/strict";
import { mkdtemp, mkdir, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import test from "node:test";
import { createRuntimeFixture } from "./runtime-fixture.mjs";

test("migrates Windows Sessions to the new data directory without starting a second Runtime", {
  skip: process.platform !== "win32",
  timeout: 35_000,
}, async (t) => {
  const directory = await mkdtemp(join(tmpdir(), "foina-runtime-migration-"));
  const workspace = join(directory, "workspace");
  const previousAppData = process.env.LOCALAPPDATA;
  const previousProfile = process.env.USERPROFILE;
  const legacyDirectory = join(directory, "Foina Runtime");
  const legacy = createRuntimeFixture(legacyDirectory);
  const current = createRuntimeFixture(join(directory, "foina"));

  t.after(async () => {
    try {
      await Promise.all([current.stop(), legacy.stop()]);
    } finally {
      if (previousAppData === undefined) delete process.env.LOCALAPPDATA;
      else process.env.LOCALAPPDATA = previousAppData;
      if (previousProfile === undefined) delete process.env.USERPROFILE;
      else process.env.USERPROFILE = previousProfile;
      await rm(directory, { recursive: true, force: true, maxRetries: 5 });
    }
  });

  process.env.LOCALAPPDATA = directory;
  process.env.USERPROFILE = directory;
  await mkdir(workspace);
  const existing = await legacy.client.createSession(workspace, "Existing session");
  await assert.rejects(current.client.connect(), { code: "legacy-runtime-active" });

  await legacy.stop();
  await current.client.connect();
  assert.deepEqual(await current.observer.listSessions(workspace), [existing]);
  const added = await current.client.createSession(workspace, "New session");

  await current.stop();
  await current.client.connect();
  assert.deepEqual(await current.observer.listSessions(workspace), [added, existing]);
  const original = new DatabaseSync(join(legacyDirectory, "sessions.sqlite"), { readOnly: true });
  try {
    const rows = original.prepare("SELECT id FROM sessions").all();
    assert.deepEqual(rows.map(({ id }) => id), [existing.id]);
  } finally {
    original.close();
  }
});
