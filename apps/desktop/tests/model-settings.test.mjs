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
  await runtime.client.connect();
  await writeFile(join(runtime.directory, "chatgpt-auth.json"), JSON.stringify({
    hostId: "urn:uuid:52896f95-fdd9-4099-73f1-7ba7d470cec3",
    registrations: [
      {
        id: "account-with-email", name: "Saved display name", email: "subscriber@example.test", state: "signed-out",
        clientId: "email-fixture", subject: "example-user",
      },
      {
        id: "second-account-with-email", name: "Second saved display name", email: "subscriber@example.test", state: "signed-out",
        clientId: "second-email-fixture", subject: "example-user",
      },
      {
        id: "account-without-email", name: "Legacy account", state: "signed-out",
        clientId: "legacy-fixture", subject: "legacy-user",
      },
    ],
  }), { mode: 0o600 });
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
  const generalPage = window.getByTestId("settings-general");
  const providerPage = window.getByTestId("settings-model-providers");
  await providerPage.click();
  const settings = window.getByTestId("model-settings");
  const editor = settings.getByTestId("model-provider-editor");
  const save = editor.getByRole("button", { name: "Save", exact: true });
  const discover = editor.getByTestId("discover-provider-models");
  const password = editor.locator('input[type="password"]');
  const endpoint = editor.getByLabel("API base URL", { exact: true });
  const providerName = editor.getByLabel("Provider name", { exact: true });
  const existingProviders = async () => {
    const { configuration } = await runtime.observer.modelCommand({ action: "configuration" });
    return configuration.connections.filter(({ kind }) => kind === "custom");
  };
  await expect(window.getByRole("heading", { name: "Model Providers", exact: true })).toHaveCSS("font-size", "16px");
  const subscription = settings.getByTestId("model-provider-card");
  const subscriptionTitle = settings.getByRole("heading", { name: "ChatGPT", exact: true });
  await expect(subscriptionTitle).toHaveCSS("font-size", "14px");
  await expect(subscriptionTitle).toHaveCSS("font-weight", "400");
  await expect(subscription.getByRole("heading", { name: "ChatGPT", exact: true })).toHaveCount(0);
  await expect(subscription.getByTestId("chatgpt-sign-in")).toHaveCount(0);
  await expect(subscription).toHaveCSS("corner-top-left-shape", "superellipse(1.1)");
  await expect(subscription).toHaveCSS("border-top-left-radius", "12px");
  await expect(subscription).toHaveCSS("padding", "12px");
  const accounts = subscription.getByTestId("subscription-account-row");
  await expect(accounts.getByText("subscriber@example.test · account-with-email", { exact: true })).toBeVisible();
  await expect(accounts.getByText("subscriber@example.test · second-account-with-email", { exact: true })).toBeVisible();
  await expect(accounts.getByText("legacy-user", { exact: true })).toBeVisible();
  await expect(accounts.filter({ hasText: /Saved display name|Legacy account/i })).toHaveCount(0);
  await expect(accounts.getByTestId("connection-check-toggle")).toHaveCount(0);

  async function openNew(name, key = "") {
    await settings.getByTestId("add-model-provider").click();
    await providerName.fill(name);
    await endpoint.fill(baseUrl);
    if (key) await password.fill(key);
  }

  await openNew("Discarded preview", firstKey);
  await expect(save).toHaveCSS("font-weight", "400");
  await generalPage.click();
  await expect(editor).toBeHidden();
  await providerPage.click();
  await expect(providerName).toHaveValue("Discarded preview");
  await expect(endpoint).toHaveValue(baseUrl);
  await discover.click();
  await expect(editor.getByTestId("provider-discovered-models")).toBeVisible();
  assert.deepEqual(await existingProviders(), []);
  await editor.getByRole("button", { name: "Cancel", exact: true }).click();
  await expect(editor).toHaveCount(0);
  assert.deepEqual(await existingProviders(), []);

  await openNew("Local API", firstKey);
  await discover.click();
  await editor.getByTestId("provider-discovered-models").click();
  await window.getByRole("option", { name: "model-a", exact: true }).click();
  await editor.getByTestId("add-provider-model-id").click();
  const manual = editor.getByLabel("Model ID", { exact: true }).last();
  await expect(manual).toBeFocused();
  await manual.fill("model-b");
  await manual.press("Enter");
  await save.click();
  await expect(editor).toHaveCount(0);
  const local = settings.getByTestId("custom-provider-row").filter({ hasText: "Local API" });
  await expect(local.getByRole("heading", { name: "Local API", exact: true })).toHaveCSS("font-weight", "400");
  await expect(local.getByText("API key configured", { exact: true })).toBeVisible();
  const connectionToggle = local.getByTestId("connection-check-toggle");
  const connectionPanel = local.getByTestId("connection-check-panel");
  await expect(connectionToggle).toHaveAttribute("aria-expanded", "false");
  await expect(connectionPanel).toBeHidden();
  await connectionToggle.hover();
  await expect(connectionToggle).toHaveCSS("background-color", "rgba(0, 0, 0, 0)");
  await expect(connectionToggle).toHaveCSS("box-shadow", "none");

  async function check(row, model) {
    const toggle = row.getByTestId("connection-check-toggle");
    if (await toggle.getAttribute("aria-expanded") !== "true") await toggle.click();
    if (model) {
      await row.getByTestId("check-model-picker").click();
      await window.getByRole("option", { name: new RegExp(`^${model}.*Local API`) }).click();
    }
    await row.getByTestId("check-model-connection").click();
  }

  await openNew("Keyless API");
  await discover.click();
  await editor.getByTestId("provider-discovered-models").click();
  await window.getByRole("option", { name: "model-a", exact: true }).click();
  await save.click();
  const keyless = settings.getByTestId("custom-provider-row").filter({ hasText: "Keyless API" });
  await expect(keyless.getByText("No API key", { exact: true })).toBeVisible();
  await expect(settings.locator(".model-provider-card")).toHaveCount(3);
  assert.deepEqual(requests.at(-1), { authorization: undefined, model: "catalog" });

  const success = "The model replied successfully.";
  await connectionToggle.press("Space");
  await expect(connectionToggle).toBeFocused();
  await expect(connectionToggle).toHaveAttribute("aria-expanded", "true");
  await expect(connectionPanel).toBeVisible();
  await check(local, "model-a");
  await expect(local.getByText(success, { exact: true })).toBeVisible();
  assert.deepEqual(requests.at(-1), { authorization: `Bearer ${firstKey}`, model: "model-a" });
  const checks = requests.length;
  await connectionToggle.press("Enter");
  await expect(connectionPanel).toBeHidden();
  await connectionToggle.press("Enter");
  await expect(local.getByText(success, { exact: true })).toBeVisible();
  assert.equal(requests.length, checks);
  await expect(keyless.getByText(success, { exact: true })).toHaveCount(0);
  await check(local, "model-b");
  await expect(local.getByRole("alert")).toHaveText("The provider reached a limit. Check your usage or try again later.");
  await expect(keyless.getByRole("alert")).toHaveCount(0);

  await local.getByRole("button", { name: "Edit", exact: true }).click();
  await expect(password).toHaveValue("");
  await endpoint.fill(`${baseUrl}/different`);
  await expect(discover).toBeDisabled();
  await expect(save).toBeDisabled();
  await endpoint.fill(baseUrl);
  await providerName.fill("Local API renamed");
  await save.click();
  await expect(local).toContainText("Local API renamed");
  await check(local, "model-a");
  await expect(local.getByText(success, { exact: true })).toBeVisible();
  assert.deepEqual(requests.at(-1), { authorization: `Bearer ${firstKey}`, model: "model-a" });

  await local.getByRole("button", { name: "Edit", exact: true }).click();
  await password.fill(replacementKey);
  await save.click();
  await expect(editor).toHaveCount(0);
  await check(local, "model-b");
  await expect(local.getByText(success, { exact: true })).toBeVisible();
  assert.deepEqual(requests.at(-1), { authorization: `Bearer ${replacementKey}`, model: "model-b" });

  await local.getByRole("button", { name: "Edit", exact: true }).click();
  await editor.getByRole("button", { name: /remove.*(?:api )?key/i }).click();
  await editor.getByRole("button", { name: "Keep saved key", exact: true }).click();
  await editor.getByRole("button", { name: /remove.*(?:api )?key/i }).click();
  await save.click();
  await expect(local.getByText("No API key", { exact: true })).toBeVisible();
  await check(local, "model-a");
  await expect(local.getByText(success, { exact: true })).toBeVisible();
  assert.deepEqual(requests.at(-1), { authorization: undefined, model: "model-a" });

  const result = await window.evaluate(() => window.foina.modelCommand({ action: "start-sign-in" }));
  assert.equal(result.status, "sign-in-started");
  assert.deepEqual(Object.keys(result).sort(), ["attemptId", "status"]);
  assert.deepEqual(await window.evaluate((attemptId) => window.foina.modelCommand({ action: "cancel-sign-in", attemptId }), result.attemptId), { status: "canceled" });
  await settings.getByTestId("chatgpt-sign-in").click();
  await expect(settings.getByText("Complete sign-in in your browser.", { exact: true })).toBeVisible();
  await generalPage.click();
  await expect(settings).toBeHidden();
  await providerPage.click();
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
