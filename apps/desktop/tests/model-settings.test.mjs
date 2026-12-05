import assert from "node:assert/strict";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { _electron, expect } from "@playwright/test";
import electronPath from "electron";
import { createRuntimeFixture } from "./runtime-fixture.mjs";

const desktopDirectory = fileURLToPath(new URL("../", import.meta.url));
const mainEntry = fileURLToPath(new URL("../out/main/index.js", import.meta.url));
const firstKey = "foina-recognizable-original-key";
const replacementKey = "foina-recognizable-replacement-key";

async function launch(t) {
  const directory = await mkdtemp(join(tmpdir(), "foina-model-settings-"));
  const userData = join(directory, "user-data");
  const runtime = createRuntimeFixture(join(directory, "runtime"));
  let app;

  t.after(async () => {
    try {
      if (app) {
        const desktopProcess = app.process();
        await app.evaluate(({ app, BrowserWindow }) => {
          setImmediate(() => {
            for (const window of BrowserWindow.getAllWindows()) window.close();
            if (process.platform === "darwin") app.quit();
          });
        });
        await expect.poll(() => desktopProcess.exitCode, { timeout: 10_000 }).toBe(0);
      }
    } finally {
      try {
        await runtime.stop();
      } finally {
        await rm(directory, { recursive: true, force: true, maxRetries: 5 });
      }
    }
  });

  await mkdir(userData);
  await writeFile(join(userData, "preferences.json"), JSON.stringify({ version: 1, languagePreference: "en", recentWorkspaces: [] }));
  const entry = join(directory, "test-main.cjs");
  await writeFile(entry, [
    'const { app } = require("electron");',
    `app.setPath("userData", ${JSON.stringify(userData)});`,
    `require(${JSON.stringify(mainEntry)});`,
  ].join("\n"));

  const env = { ...process.env, FOINA_RUNTIME_DIRECTORY: runtime.directory };
  delete env.ELECTRON_RUN_AS_NODE;
  delete env.ELECTRON_RENDERER_URL;
  app = await _electron.launch({
    executablePath: electronPath, args: [entry], chromiumSandbox: true, cwd: desktopDirectory, env,
  });
  return { app, window: await app.firstWindow(), runtime };
}

async function serveModels(t) {
  const requests = [];
  const server = createServer(async (request, response) => {
    const authorization = request.headers.authorization;
    if (request.method === "GET" && request.url === "/v1/models") {
      requests.push({ authorization, model: "catalog" });
      response.setHeader("Content-Type", "application/json");
      response.end(JSON.stringify({ data: [{ id: "model-a" }] }));
      return;
    }
    if (request.method !== "POST" || request.url !== "/v1/chat/completions") {
      response.writeHead(404).end();
      return;
    }
    const chunks = [];
    for await (const chunk of request) chunks.push(chunk);
    const { model } = JSON.parse(Buffer.concat(chunks).toString("utf8"));
    requests.push({ authorization, model });
    if (model === "model-b" && authorization !== `Bearer ${replacementKey}`) {
      response.writeHead(429, { "Content-Type": "application/json" });
      response.end(JSON.stringify({ error: { message: `Quota reached for ${firstKey}` } }));
      return;
    }
    response.writeHead(200, { "Content-Type": "text/event-stream" });
    const envelope = { id: "test-chat", object: "chat.completion.chunk", created: 1, model };
    for (const choice of [
      { index: 0, delta: { role: "assistant", content: "OK" }, finish_reason: null },
      { index: 0, delta: {}, finish_reason: "stop" },
    ]) response.write(`data: ${JSON.stringify({ ...envelope, choices: [choice] })}\n\n`);
    response.end("data: [DONE]\n\n");
  });
  await new Promise((resolve, reject) => {
    server.once("error", reject);
    server.listen(0, "127.0.0.1", resolve);
  });
  t.after(() => new Promise((resolve, reject) => {
    server.close((error) => error ? reject(error) : resolve());
    server.closeAllConnections();
  }));
  return { baseUrl: `http://127.0.0.1:${server.address().port}/v1`, requests };
}

test("edits model settings in Electron without exposing provider or ChatGPT credentials", { timeout: 60_000 }, async (t) => {
  const { baseUrl, requests } = await serveModels(t);
  const { app, window, runtime } = await launch(t);
  const rendererLogs = [];
  window.on("console", (entry) => rendererLogs.push(entry.text()));
  window.on("pageerror", (error) => rendererLogs.push(error.message));
  await app.evaluate(({ shell }) => {
    globalThis.foinaOpenedBrowserUrls = [];
    shell.openExternal = async (url) => { globalThis.foinaOpenedBrowserUrls.push(url); };
  });

  await window.getByTestId("settings-open").click();
  const settings = window.getByTestId("model-settings");
  const editor = settings.getByTestId("model-provider-editor");
  await settings.getByTestId("add-model-provider").click();
  await editor.getByLabel("Provider name", { exact: true }).fill("Local API");
  await editor.getByLabel("API base URL", { exact: true }).fill(baseUrl);
  await editor.getByLabel("API key", { exact: true }).and(editor.locator('input[type="password"]')).fill(firstKey);
  await editor.getByTestId("discover-provider-models").click();
  await editor.getByTestId("provider-discovered-models").click();
  await window.getByRole("option", { name: "model-a", exact: true }).click();
  const manual = editor.getByLabel("Model ID", { exact: true });
  await manual.fill("model-b");
  await manual.press("Enter");
  await editor.getByRole("button", { name: "Save provider", exact: true }).click();
  await expect(editor).toHaveCount(0);
  await expect(settings.getByText("API key configured", { exact: true })).toBeVisible();

  async function check(model) {
    await settings.getByTestId("check-model-picker").click();
    await window.getByRole("option", { name: `${model} · Local API`, exact: true }).click();
    await settings.getByTestId("check-model-connection").click();
  }

  await check("model-a");
  await expect(settings.getByText("The model replied successfully.", { exact: true })).toBeVisible();
  await check("model-b");
  await expect(settings.getByRole("alert")).toHaveText("The provider reached a limit. Check your usage or try again later.");

  await settings.getByRole("button", { name: "Edit", exact: true }).click();
  const secret = editor.getByLabel("New API key", { exact: true });
  await expect(secret).toHaveValue("");
  await secret.fill(replacementKey);
  await editor.getByRole("button", { name: "Save provider", exact: true }).click();
  await expect(editor).toHaveCount(0);
  await settings.getByTestId("check-model-connection").click();
  await expect(settings.getByText("The model replied successfully.", { exact: true })).toBeVisible();
  assert.deepEqual(requests, [
    { authorization: `Bearer ${firstKey}`, model: "catalog" },
    { authorization: `Bearer ${firstKey}`, model: "model-a" },
    { authorization: `Bearer ${firstKey}`, model: "model-b" },
    { authorization: `Bearer ${replacementKey}`, model: "model-b" },
  ]);

  const result = await window.evaluate(() => window.foina.modelCommand({ action: "start-sign-in" }));
  assert.equal(result.status, "sign-in-started");
  assert.deepEqual(Object.keys(result).sort(), ["attemptId", "status"]);
  assert.deepEqual(await window.evaluate((attemptId) => window.foina.modelCommand({ action: "cancel-sign-in", attemptId }), result.attemptId), { status: "canceled" });
  await settings.getByTestId("chatgpt-sign-in").click();
  await expect(settings.getByText("Complete sign-in in your browser.", { exact: true })).toBeVisible();
  await settings.getByRole("button", { name: "Cancel", exact: true }).click();
  await expect(settings.getByText("Sign-in canceled.", { exact: true })).toBeVisible();
  const browserUrls = await app.evaluate(() => globalThis.foinaOpenedBrowserUrls);
  assert.equal(browserUrls.length, 2);
  for (const url of browserUrls.map((value) => new URL(value))) {
    assert.equal(url.origin, "https://auth.openai.com");
    assert.equal(url.searchParams.get("agent_name_hint"), "Foina");
  }

  const configuration = JSON.stringify(await runtime.observer.modelCommand({ action: "configuration" }));
  const visibleText = await settings.innerText();
  for (const marker of [firstKey, replacementKey, "https://auth.openai.com/api/accounts/authorize?"]) {
    assert(![configuration, visibleText, ...rendererLogs].some((value) => value.includes(marker)));
  }
});
