import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { access, mkdir, mkdtemp, readFile, realpath, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { basename, join, sep } from "node:path";
import { createServer } from "node:http";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { _electron, expect } from "@playwright/test";
import electronPath from "electron";
import { isCompletionReview, originalRequest } from "./provider-requests.mjs";
import { createRuntimeFixture } from "./runtime-fixture.mjs";

const desktopDirectory = fileURLToPath(new URL("../", import.meta.url));
const mainEntry = fileURLToPath(new URL("../out/main/index.js", import.meta.url));
const cliEntry = fileURLToPath(new URL("../../cli/out/foina.mjs", import.meta.url));

function interceptRequests(ipcMain, remaining, pauseChannel) {
  const handle = ipcMain.handle;
  globalThis.foinaLostSubmitAcknowledgments = [];
  function pause(stage) {
    return new Promise((resume) => { globalThis.foinaRequest = { stage, resume }; });
  }
  ipcMain.handle = (channel, listener) => {
    if (channel !== (pauseChannel ?? "desktop:submit-prompt")) return handle.call(ipcMain, channel, listener);
    ipcMain.handle = handle;
    return handle.call(ipcMain, channel, async (event, ...args) => {
      if (pauseChannel) await pause("request");
      const result = await listener(event, ...args);
      if (pauseChannel) await pause("response");
      if (remaining > 0 && result.status === "accepted") {
        remaining -= 1;
        globalThis.foinaLostSubmitAcknowledgments.push(args[0].requestId);
        throw new Error("Simulated lost submit acknowledgment");
      }
      return result;
    });
  };
}

async function createFixture(t, { lostSubmitAcknowledgments = 0, pauseChannel = null } = {}) {
  await access(mainEntry);
  const directory = await mkdtemp(join(tmpdir(), "foina-desktop-"));
  const runtime = createRuntimeFixture(join(directory, "runtime"));
  let app;

  async function close() {
    if (!app) return;

    const desktopProcess = app.process();
    await app.evaluate(({ app, BrowserWindow }) => {
      setImmediate(() => {
        for (const window of BrowserWindow.getAllWindows()) window.close();
        if (process.platform === "darwin") app.quit();
      });
    });
    // The Runtime can outlive the app and keep Playwright's launch streams open on Windows.
    await expect.poll(() => desktopProcess.exitCode, { timeout: 10_000 }).toBe(0);
    app = undefined;
  }

  t.after(async () => {
    try {
      await close();
    } finally {
      try {
        await runtime.stop();
      } finally {
        await rm(directory, { recursive: true, force: true, maxRetries: 5 });
      }
    }
  });

  const userData = join(directory, "user data");
  const first = join(directory, "Example project");
  const second = join(directory, "Foina 桌面");
  const entry = join(directory, "test-main.cjs");
  const missing = join(directory, "Removed project");
  const file = join(directory, "notes.txt");

  await Promise.all([mkdir(userData), mkdir(first), mkdir(second), writeFile(file, "example")]);
  await writeFile(
    entry,
    [
      'const { app, ipcMain } = require("electron");',
      `app.setPath("userData", ${JSON.stringify(userData)});`,
      ...(lostSubmitAcknowledgments > 0 || pauseChannel
        ? [`(${interceptRequests.toString()})(ipcMain, ${lostSubmitAcknowledgments}, ${JSON.stringify(pauseChannel)});`] : []),
      `require(${JSON.stringify(mainEntry)});`,
    ].join("\n"),
  );

  const env = { ...process.env, FOINA_RUNTIME_DIRECTORY: runtime.directory };
  delete env.ELECTRON_RUN_AS_NODE;
  delete env.ELECTRON_RENDERER_URL;

  return {
    first: await realpath(first),
    second: await realpath(second),
    missing,
    file,
    preferencesFile: join(userData, "preferences.json"),
    runtime,
    close,
    async launch() {
      app = await _electron.launch({
        executablePath: electronPath,
        args: [entry],
        chromiumSandbox: true,
        cwd: desktopDirectory,
        env,
        colorScheme: null,
        timeout: 20_000,
      });
      const window = await app.firstWindow();
      return { app, window };
    },
  };
}

async function respondToPicker(app, button, selectedPath) {
  await app.evaluate(({ BrowserWindow, dialog }, path) => {
    globalThis.foinaTestDialogCalls = [];
    dialog.showOpenDialog = async (owner, options) => {
      globalThis.foinaTestDialogCalls.push({
        hasOwner: owner instanceof BrowserWindow,
        directoryOnly:
          options.properties.includes("openDirectory") &&
          !options.properties.includes("openFile") &&
          !options.properties.includes("multiSelections"),
      });
      return { canceled: path === null, filePaths: path === null ? [] : [path] };
    };
  }, selectedPath);

  await expect(button).toBeEnabled();
  await button.press("Enter");
  await expect
    .poll(() => app.evaluate(() => globalThis.foinaTestDialogCalls))
    .toEqual([{ hasOwner: true, directoryOnly: true }]);
}

function projectButton(window, path) {
  return window.getByRole("button", { name: basename(path), exact: true });
}

async function expectExpandedProject(window, path) {
  const project = projectButton(window, path);
  await expect(project).toHaveAttribute("aria-expanded", "true");
  await expect(project).toHaveAccessibleDescription(path);
}

function sessionButton(window, title) {
  return window.getByTestId("session-row").and(window.getByRole("button", { name: title, exact: true }));
}

async function expectSidebarRowGap(above, below) {
  await expect.poll(async () => {
    const [upper, lower] = await Promise.all([above.boundingBox(), below.boundingBox()]);
    return upper && lower ? lower.y - (upper.y + upper.height) : null;
  }).toBeCloseTo(2);
}

async function selectSetting(window, setting, option) {
  const trigger = window.getByTestId(`settings-${setting}`);
  await trigger.click();
  await window.getByRole("option", { name: option, exact: true }).click();
  await expect(trigger).toContainText(option);
}

async function expectTheme(app, window, preference) {
  await expect.poll(() => app.evaluate(({ nativeTheme }) => nativeTheme.themeSource)).toBe(preference);
  const isDark = await app.evaluate(({ nativeTheme }) => nativeTheme.shouldUseDarkColors);
  await expect.poll(() => window.evaluate(() => matchMedia("(prefers-color-scheme: dark)").matches)).toBe(isDark);
  if (await window.evaluate(() => matchMedia("(forced-colors: none)").matches)) {
    await expect.poll(() => window.evaluate(() => {
      const root = document.documentElement;
      return {
        thumb: getComputedStyle(root, "::-webkit-scrollbar-thumb").backgroundColor,
        track: getComputedStyle(root, "::-webkit-scrollbar-track").backgroundColor,
        button: getComputedStyle(root, "::-webkit-scrollbar-button").display,
        width: getComputedStyle(root, "::-webkit-scrollbar").width,
        standardColor: getComputedStyle(root).scrollbarColor,
        standardWidth: getComputedStyle(root).scrollbarWidth,
      };
    })).toEqual({
      thumb: isDark ? "rgb(85, 85, 85)" : "rgb(184, 184, 184)",
      track: "rgba(0, 0, 0, 0)", button: "none", width: "6px", standardColor: "auto", standardWidth: "auto",
    });
  }
}

async function createConversationProvider(t, externalReadme = "README.md") {
  const pending = new Map();
  const requests = [];
  const credential = "foina-fixture-credential-marker";
  const chunk = { id: "chatcmpl-fixture", model: "deterministic-model", object: "chat.completion.chunk", created: 1 };

  function startReply(response) {
    response.writeHead(200, { "content-type": "text/event-stream" });
    return {
      delta(content) {
        if (!response.destroyed) response.write(`data: ${JSON.stringify({
          ...chunk, choices: [{ index: 0, delta: { role: "assistant", content }, finish_reason: null }],
        })}\n\n`);
      },
      call(name, args) {
        if (!response.destroyed) response.write(`data: ${JSON.stringify({
          ...chunk, choices: [{ index: 0, finish_reason: null, delta: {
            role: "assistant", tool_calls: [{ index: 0, id: `call_fixture_${requests.length}`, type: "function",
              function: { name, arguments: JSON.stringify(args) } }],
          } }],
        })}\n\n`);
      },
      finish(reason = "stop") {
        if (response.destroyed) return;
        response.end(`data: ${JSON.stringify({
          ...chunk, choices: [{ index: 0, delta: {}, finish_reason: reason }],
        })}\n\ndata: [DONE]\n\n`);
      },
    };
  }

  const server = createServer(async (request, response) => {
    try {
      if (request.url !== "/v1/chat/completions") {
        response.writeHead(404).end();
        return;
      }
      const buffers = [];
      for await (const data of request) buffers.push(data);
      const { messages } = JSON.parse(Buffer.concat(buffers).toString("utf8"));
      requests.push(messages);
      const prompt = originalRequest(messages.at(-1).content);
      if (prompt === "Try the repaired connection" && request.headers.authorization !== `Bearer ${credential}`) {
        response.writeHead(401).end(credential);
        return;
      }
      const reply = startReply(response);
      if (isCompletionReview(messages)) {
        const review = JSON.parse(messages.at(-1).content);
        if (review.request === "Race cancellation") {
          pending.set("review", reply);
          return;
        }
        reply.delta(JSON.stringify({ decision: review.request === "Check the blocked case" ? "blocked" : "finish" }));
        reply.finish();
      } else if (prompt.startsWith("Write a short title")) {
        pending.set("title", reply);
      } else if (prompt === "Remember the word cedar") {
        reply.delta("I remember");
        pending.set("opening", reply);
      } else if (prompt === "What word did I give you?" || prompt === "Repeat the word slowly") {
        const contextMatches = messages.some(({ role, content }) => role === "user" && content === "Remember the word cedar")
          && messages.some(({ role, content }) => role === "assistant" && content === "I remember cedar.");
        if (prompt === "Repeat the word slowly") {
          reply.delta(contextMatches ? "The word was" : "Context missing");
          pending.set("follow-up", reply);
        } else {
          reply.delta(contextMatches ? "The word was cedar." : "Context missing");
          reply.finish();
        }
      } else if (prompt === "Race cancellation") {
        reply.delta("Ready for review.");
        reply.finish();
      } else if (prompt === "Stop this reply") {
        reply.delta("Retained partial reply");
        pending.set("cancel", reply);
      } else if (prompt === "Try the repaired connection") {
        reply.delta("Connection restored.");
        reply.finish();
      } else if (prompt === "Read the external README" || prompt === "Request the external README again") {
        reply.delta("I will request the README.");
        reply.call("read_file", { path: externalReadme });
        reply.finish("tool_calls");
      } else if (prompt === "Read the project note") {
        reply.call("read_file", { path: "note.txt" });
        reply.finish("tool_calls");
      } else if (prompt === "Ask for preferences") {
        reply.call("ask_question", { questions: [
          { question: "Choose a format", options: [{ label: "Text", recommended: true }, { label: "JSON" }] },
          { question: "Which checks?", multiple: true, options: [{ label: "Types" }, { label: "Tests" }] },
          { question: "What is the title?" },
          { question: "Who will review it?" },
        ] });
        reply.finish("tool_calls");
      } else if (prompt === "Search the external folder") {
        reply.call("search_files", { path: externalReadme, mode: "regex", query: "^draft$", glob: "**/*.md",
          includeIgnored: true, caseSensitive: false });
        reply.finish("tool_calls");
      } else if (prompt === "Replace the external fragment") {
        reply.call("edit_file", { path: join(externalReadme, "note.md"), mode: "replace", oldText: "draft", newText: "published" });
        reply.finish("tool_calls");
      } else if (prompt === "Check the blocked case") {
        reply.delta("I found a missing setting. Please tell me its value so I can continue.");
        reply.finish();
      } else if (messages.at(-1).role === "tool") {
        reply.delta(prompt.includes("Choose a format") ? "Preferences received."
          : prompt.includes("immutable-read-marker") ? "I received the README."
          : prompt.includes("project-note-marker") ? "I received the note."
          : prompt.includes("Foina tool error: not-found.") ? "The README is missing."
          : prompt.includes("The user denied this tool call.") ? "The request was denied."
          : prompt.includes("File updated.") ? "I updated the file."
          : "Unexpected tool result.");
        reply.finish();
      } else {
        reply.delta("Unexpected prompt");
        reply.finish();
      }
    } catch {
      response.destroy();
    }
  });

  await new Promise((resolve, reject) => {
    server.once("error", reject);
    server.listen(0, "127.0.0.1", resolve);
  });
  t.after(async () => {
    await new Promise((resolve, reject) => {
      server.close((error) => error ? reject(error) : resolve());
      server.closeAllConnections();
    });
  });

  async function waitForReply(key) {
    await expect.poll(() => pending.has(key)).toBe(true);
    return pending.get(key);
  }

  return {
    baseUrl: `http://127.0.0.1:${server.address().port}/v1`,
    credential,
    requests,
    waitForReply,
    async release(key, text) {
      const reply = await waitForReply(key);
      pending.delete(key);
      reply.delta(text);
      reply.finish();
    },
  };
}

async function createExchange(t, options) {
  // Release the CLI working directory before the desktop fixture removes the project.
  const clients = new Set();
  t.after(() => Promise.all([...clients].map((child) => {
    const closed = once(child, "close");
    child.kill();
    return closed;
  })));
  const fixture = await createFixture(t, options);
  await writeFile(fixture.preferencesFile, JSON.stringify({ version: 1, languagePreference: "en", recentWorkspaces: [] }));
  const readme = join(fixture.second, "README.md");
  await writeFile(readme, "immutable-read-marker");
  const provider = await createConversationProvider(t, readme);

  async function configureModel() {
    const result = await fixture.runtime.observer.modelCommand({ action: "save-provider", provider: {
      label: "Local fixture", protocol: "openai-completions", baseUrl: provider.baseUrl, auth: "none",
      models: [{ id: "deterministic-model", label: "Deterministic" }],
    } });
    assert.equal(result.status, "configuration");
    const connection = result.configuration.connections.find(({ label }) => label === "Local fixture");
    return { connectionId: connection.id, modelId: "deterministic-model" };
  }

  function cli(...args) {
    const child = spawn(process.execPath, [cliEntry, ...args], {
      cwd: fixture.first,
      env: { ...process.env, FOINA_RUNTIME_DIRECTORY: fixture.runtime.directory },
      windowsHide: true,
    });
    clients.add(child);
    let output = "";
    let errors = "";
    let exitCode;
    child.stdout.setEncoding("utf8").on("data", (chunk) => { output += chunk; });
    child.stderr.setEncoding("utf8").on("data", (chunk) => { errors += chunk; });
    child.once("close", (code) => {
      clients.delete(child);
      exitCode = code;
    });
    return {
      send(text) { child.stdin.write(`${text}\n`); },
      end() { child.stdin.end(); },
      async see(text) {
        await expect.poll(() => exitCode === undefined ? output : output + errors, { timeout: 10_000 }).toContain(text);
      },
      async finished(expectedCode = 0) {
        await expect.poll(() => exitCode, { timeout: 15_000 }).not.toBeUndefined();
        assert.equal(exitCode, expectedCode, output + errors);
        return output;
      },
    };
  }
  return { ...fixture, cli, configureModel, provider, readme };
}

async function openDesktopSession(t, options) {
  const fixture = await createExchange(t, options);
  const { client } = fixture.runtime;
  await client.connect();
  const model = await fixture.configureModel();
  const session = await client.createSession(fixture.first, "Shared conversation");
  await client.setSessionModel(session.id, model);
  const { app, window } = await fixture.launch();
  await respondToPicker(app, window.getByTestId("sidebar-open"), fixture.first);
  await sessionButton(window, session.title).click();
  const stage = () => app.evaluate(() => globalThis.foinaRequest?.stage);
  const resume = () => app.evaluate(() => globalThis.foinaRequest.resume());
  return { fixture, session, window, stage, resume };
}

async function openSharedSession(t, options) {
  const desktop = await openDesktopSession(t, options);
  const terminal = desktop.fixture.cli("join", desktop.session.id);
  await terminal.see(`Session ${desktop.session.id}`);
  return { ...desktop, terminal };
}

async function expectDesktopRun(window, id, status) {
  await window.getByRole("button", { name: "Session details", exact: true }).click();
  const row = window.getByTestId("run-details").filter({ hasText: id });
  await expect(row.getByRole("status")).toHaveText(status);
  await window.keyboard.press("Escape");
}

test("competing desktop and CLI submissions keep the rejected draft out of the Run", { timeout: 60_000 }, async (t) => {
  const { fixture, session, window, terminal, stage, resume } = await openSharedSession(t, { pauseChannel: "desktop:submit-prompt" });
  const { observer } = fixture.runtime;
  const prompt = window.getByTestId("chat-prompt");
  const send = window.getByRole("button", { name: "Send", exact: true });
  const timeline = window.getByTestId("conversation-messages").locator(".message-text");
  const unsent = window.getByText("Message not sent. You can send it now.", { exact: true });
  const desktopDraft = "Check the desktop draft";
  const cliDraft = "Check the CLI draft";

  // Pause only the Electron IPC request or response. Both clients still submit through the real Runtime.
  await prompt.fill(desktopDraft);
  await send.click();
  await expect.poll(stage).toBe("request");
  terminal.send("Remember the word cedar");
  await terminal.see("Foina: I remember");
  await resume();
  await expect.poll(stage).toBe("response");
  await resume();
  const [first] = (await observer.readConversation(session.id)).runs;
  await expect(window.getByText(`Message not sent. Active Run ${first.id}.`, { exact: true })).toBeVisible();
  await expect(prompt).toHaveValue(desktopDraft);
  await expect(timeline).toHaveText(["Remember the word cedar", "I remember"]);
  await fixture.provider.release("opening", " cedar.");
  await terminal.see(`Run ${first.id} completed`);
  await expect(unsent).toBeVisible();
  await expect(prompt).toHaveValue(desktopDraft);
  await expect(send).toBeEnabled();
  await expectDesktopRun(window, first.id, "Completed");

  // Reverse the order while the desktop is still waiting for its acknowledgment.
  await prompt.fill("Stop this reply");
  await send.click();
  await expect.poll(stage).toBe("request");
  await resume();
  await expect.poll(stage).toBe("response");
  terminal.send(cliDraft);
  const second = (await observer.readConversation(session.id)).runs.at(-1);
  await terminal.see(`Session busy. Follow active Run ${second.id}`);
  await resume();
  await expect(unsent).toHaveCount(0);
  await expect(prompt).toHaveValue("");
  await terminal.see("Retained partial reply");
  const reply = await fixture.provider.waitForReply("cancel");
  reply.delta(" from the desktop");
  await terminal.see(" from the desktop");

  const pipe = fixture.cli("join", session.id);
  pipe.send(cliDraft);
  pipe.end();
  assert.ok((await pipe.finished(1)).includes(`Session busy. Follow active Run ${second.id}`));
  terminal.send("/cancel");
  await terminal.see(`Run ${second.id} canceled`);
  await expectDesktopRun(window, second.id, "Run canceled");
  await fixture.provider.release("cancel", "late text");
  const expected = ["Remember the word cedar", "I remember cedar.", "Stop this reply", "Retained partial reply from the desktop"];
  await expect(timeline).toHaveText(expected);
  const saved = await observer.readConversation(session.id);
  assert.deepEqual(saved.messages.map(({ text }) => text), expected);
  assert.deepEqual(saved.runs.map(({ id }) => id), [first.id, second.id]);
  for (const rejected of [desktopDraft, cliDraft]) {
    assert.ok(!JSON.stringify(fixture.provider.requests).includes(rejected));
  }
  terminal.send("/exit");
  assert.ok(!(await terminal.finished()).includes(cliDraft));
});

test("a late busy response keeps the desktop draft through the next CLI Run", { timeout: 60_000 }, async (t) => {
  const { fixture, session, window, terminal, stage, resume } = await openSharedSession(t, { pauseChannel: "desktop:submit-prompt" });
  const prompt = window.getByTestId("chat-prompt");
  await prompt.fill("Unsent message");
  await window.getByRole("button", { name: "Send", exact: true }).click();
  await expect.poll(stage).toBe("request");
  terminal.send("Remember the word cedar");
  await terminal.see("Foina: I remember");
  await resume();
  await expect.poll(stage).toBe("response");
  await fixture.provider.release("opening", " cedar.");
  const [first] = (await fixture.runtime.observer.readConversation(session.id)).runs;
  await terminal.see(`Run ${first.id} completed`);
  await expectDesktopRun(window, first.id, "Completed");
  await resume();
  const reminder = window.getByText("Message not sent. You can send it now.", { exact: true });
  await expect(reminder).toBeVisible();
  await expect(prompt).toHaveValue("Unsent message");

  await prompt.fill("Edited draft");
  terminal.send("Ask for preferences");
  await expect(window.getByTestId("chat-question-activity")).toHaveAttribute("data-status", "pending");
  const next = (await fixture.runtime.observer.readConversation(session.id)).runs.at(-1);
  const feedback = window.locator(".composer-feedback");
  await expect(feedback).toContainText(`Message not sent. Active Run ${next.id}.`);
  await expect(feedback).toContainText("Waiting for your answers…");
  await window.getByRole("button", { name: "Stop", exact: true }).click();
  await terminal.see(`Run ${next.id} canceled`);
  await expectDesktopRun(window, next.id, "Run canceled");
  await expect(reminder).toBeVisible();
  await expect(prompt).toHaveValue("Edited draft");
  terminal.send("/exit");
  await terminal.finished();
});

for (const sender of ["desktop", "CLI"]) {
  test(`the ${sender} can rejoin its own Run between reply fragments`, { timeout: 60_000 }, async (t) => {
    const shared = await openSharedSession(t);
    const { fixture, session } = shared;
    let { window, terminal } = shared;
    const request = "Remember the word cedar";
    const timeline = () => window.getByTestId("conversation-messages").locator(".message-text");
    const first = "I remember";
    const middle = first + " the word";
    const complete = middle + " cedar.";

    if (sender === "desktop") {
      await window.getByTestId("chat-prompt").fill(request);
      await window.getByRole("button", { name: "Send", exact: true }).click();
    } else {
      terminal.send(request);
    }
    await expect(timeline()).toHaveText([request, first]);
    await terminal.see(`Foina: ${first}`);
    const [run] = (await fixture.runtime.observer.readConversation(session.id)).runs;
    if (sender === "desktop") {
      await fixture.close();
    } else {
      terminal.send("/exit");
      await terminal.finished();
    }

    const reply = await fixture.provider.waitForReply("opening");
    reply.delta(" the word");
    if (sender === "desktop") {
      await terminal.see(`Foina: ${middle}`);
      window = (await fixture.launch()).window;
      await projectButton(window, fixture.first).click();
      await sessionButton(window, session.title).click();
    } else {
      await expect(timeline()).toHaveText([request, middle]);
      terminal = fixture.cli("join", session.id);
    }
    await expect(timeline()).toHaveText([request, middle]);
    await terminal.see(`Run ${run.id} running`);
    await terminal.see(`Foina: ${middle}`);
    await fixture.provider.release("opening", " cedar.");
    await terminal.see(`Run ${run.id} completed`);
    await expect(timeline()).toHaveText([request, complete]);
    await expectDesktopRun(window, run.id, "Completed");
    terminal.send("/exit");
    const output = await terminal.finished();
    assert.deepEqual(output.match(/^(?:User|Foina): .*$/gm), [`User: ${request}`, `Foina: ${complete}`]);
  });
}

test("desktop and CLI agree when cancellation races the completion review", { timeout: 60_000 }, async (t) => {
  const { fixture, session, window, terminal } = await openSharedSession(t);
  const { observer } = fixture.runtime;
  const read = () => observer.readConversation(session.id);
  await window.getByTestId("chat-prompt").fill("Race cancellation");
  await window.getByRole("button", { name: "Send", exact: true }).click();
  await terminal.see("Foina: Ready for review.");
  const [run] = (await read()).runs;
  const review = await fixture.provider.waitForReply("review");
  // Send directly so the CLI cannot discard the cancellation if it sees completion first.
  const cancellation = observer.cancelRun(session.id, run.id);
  review.delta(JSON.stringify({ decision: "finish" }));
  review.finish();

  const canceled = await cancellation;
  const [outcome] = (await read()).runs;
  assert.deepEqual(outcome, { ...run, status: canceled ? "canceled" : "completed" });
  await terminal.see(`Run ${run.id} ${outcome.status}`);
  const status = outcome.status === "completed" ? "Completed" : "Run canceled";
  await expectDesktopRun(window, run.id, status);

  terminal.send("Remember the word cedar");
  await terminal.see("Foina: I remember");
  const next = (await read()).runs[1];
  assert.equal(await observer.cancelRun(session.id, run.id), false);
  await fixture.provider.release("opening", " cedar.");
  await terminal.see(`Run ${next.id} completed`);
  await expectDesktopRun(window, next.id, "Completed");
  await expectDesktopRun(window, run.id, status);
  assert.deepEqual((await read()).runs, [outcome, { ...next, status: "completed" }]);
  terminal.send("/exit");
  const output = await terminal.finished();
  const outcomes = output.split("\n").filter(line => line.startsWith(`Run ${run.id} `) && !line.endsWith(" running"));
  assert.deepEqual(outcomes, [`Run ${run.id} ${outcome.status}`]);
});

test("a CLI joins a streaming desktop Session and streams its follow-up back to the same window", { timeout: 60_000 }, async (t) => {
  const fixture = await createExchange(t);
  const { observer } = fixture.runtime;
  const { app, window } = await fixture.launch();
  await respondToPicker(app, window.getByTestId("sidebar-open"), fixture.first);
  await expectExpandedProject(window, fixture.first);
  await expect.poll(() => observer.connect().catch(() => null), { timeout: 10_000 }).not.toBeNull();
  const identity = await observer.connect();
  await fixture.configureModel();
  const project = projectButton(window, fixture.first);
  await project.hover();
  await project.locator("..").getByTestId("new-session").click();
  await window.getByTestId("chat-model").click();
  await window.getByRole("option", { name: /^Deterministic.*Local fixture$/ }).click();
  await window.getByTestId("chat-prompt").fill("Remember the word cedar");
  await window.getByRole("button", { name: "Send", exact: true }).click();
  const timeline = window.getByTestId("conversation-messages").locator(".message-text");
  await expect(timeline).toHaveText(["Remember the word cedar", "I remember"]);
  await fixture.provider.release("title", "Cedar exchange");
  const [session] = await observer.listSessions(fixture.first);
  const [first] = (await observer.readConversation(session.id)).runs;
  await window.getByRole("button", { name: "Session details", exact: true }).click();
  const details = window.getByRole("dialog", { name: "Session details" });
  await expect(details.getByTestId("session-id")).toHaveText(session.id);
  const run = (id) => details.getByTestId("run-details").filter({ hasText: id }).getByRole("status");
  await expect(run(first.id)).toHaveText("Generating a reply…");

  const terminal = fixture.cli("join", session.id);
  await terminal.see(`Session ${session.id}`);
  await terminal.see(`Run ${first.id} running`);
  await terminal.see("Foina: I remember");
  await fixture.provider.release("opening", " cedar.");
  await terminal.see(`Run ${first.id} completed`);
  await expect(run(first.id)).toHaveText("Completed");
  terminal.send("Repeat the word slowly");
  const messages = ["Remember the word cedar", "I remember cedar.", "Repeat the word slowly", "The word was"];
  await expect(timeline).toHaveText(messages);
  const second = (await observer.readConversation(session.id)).runs.at(-1);
  assert.notEqual(first.id, second.id);
  await expect(run(second.id)).toHaveText("Generating a reply…");
  await terminal.see(`Run ${second.id} running`);
  await terminal.see("Foina: The word was");
  await fixture.provider.release("follow-up", " cedar.");
  await terminal.see(`Run ${second.id} completed`);
  await expect(run(second.id)).toHaveText("Completed");
  await expect(details.getByTestId("run-details")).toHaveCount(2);
  messages[3] = "The word was cedar.";
  await expect(timeline).toHaveText(messages);
  terminal.send("/exit");
  const output = await terminal.finished();
  assert.deepEqual(output.match(/^(?:User|Foina): .*$/gm), messages.map((text, index) =>
    `${index % 2 === 0 ? "User" : "Foina"}: ${text}`));
  assert.equal(fixture.provider.requests.filter(isCompletionReview).length, 2);
  assert.deepEqual(await observer.connect(), identity);
});

test("a CLI joins a pending Approval and shares competing README decisions with the desktop", { timeout: 60_000 }, async (t) => {
  const { fixture, session, window, stage, resume } = await openDesktopSession(t, {
    pauseChannel: "desktop:answer-agent-approval",
  });
  const read = () => fixture.runtime.observer.readConversation(session.id);
  const tool = window.getByTestId("chat-tool-activity").last();
  const stale = "This request has already been handled or expired.";

  async function requestRead() {
    await window.getByTestId("chat-prompt").fill("Read the external README");
    await window.getByRole("button", { name: "Send", exact: true }).click();
    await expect(tool).toHaveAttribute("data-status", "pending");
    const activity = (await read()).activities.at(-1);
    await expect(tool.getByRole("heading")).toHaveText("Read file");
    await expect(tool.getByRole("status")).toHaveText("Read-only · Approval required");
    await expect(tool).toContainText(`Request ID ${activity.id}`);
    await expect(tool).toContainText(`Workspace ${fixture.first}`);
    await expect(tool).toContainText(fixture.readme);
    return activity;
  }

  const first = await requestRead();
  const terminal = fixture.cli("join", session.id);
  await terminal.see(`Run ${first.runId} running`);
  await terminal.see(`Approval ${first.id} read_file pending · Read-only\nWorkspace ${fixture.first}`);
  await terminal.see(`path: ${JSON.stringify(fixture.readme)}`);
  await terminal.see(`/approve ${first.id} or /deny ${first.id}`);

  async function expectOutcome(activity, status, cliResult, reply) {
    await terminal.see(`Tool ${activity.id} read_file ${cliResult}`);
    await terminal.see(`Foina: ${reply}`);
    await terminal.see(`Run ${activity.runId} completed`);
    await expect(tool).toHaveAttribute("data-status", status);
    await expect(tool.locator(".activity-actions")).toHaveCount(0);
    await expect(window.getByText(reply, { exact: true })).toBeVisible();
    const snapshot = await read();
    assert.equal(snapshot.activities.at(-1).id, activity.id);
    assert.equal(snapshot.messages.at(-1).runId, activity.runId);
    assert.equal(snapshot.messages.at(-1).text, reply);
  }

  // Hold the desktop decision before it reaches the Runtime so the CLI denial wins.
  await tool.getByRole("button", { name: "Approve once" }).press("Enter");
  await expect.poll(stage).toBe("request");
  terminal.send(`/deny ${first.id}`);
  await terminal.see(`Tool ${first.id} read_file denied`);
  await resume();
  await expect.poll(stage).toBe("response");
  await resume();
  await expect(tool.getByText(stale)).toBeVisible();
  await expectOutcome(first, "denied", "denied", "The request was denied.");
  await expect(tool.getByText("Denied", { exact: true })).toBeVisible();

  // Submit the CLI denial while the desktop is still waiting for its approval acknowledgment.
  const second = await requestRead();
  assert.notEqual(second.id, first.id);
  await terminal.see(`Approval ${second.id} read_file pending`);
  await tool.getByRole("button", { name: "Approve once" }).press("Enter");
  await expect.poll(stage).toBe("request");
  await resume();
  await expect.poll(stage).toBe("response");
  terminal.send(`/deny ${second.id}`);
  await terminal.see(stale);
  await resume();
  await expectOutcome(second, "succeeded", "succeeded · Approved once", "I received the README.");
  await expect(tool.getByRole("status")).toHaveText("Approved once · Completed");

  await rm(fixture.readme);
  const missing = await requestRead();
  await terminal.see(`Approval ${missing.id} read_file pending`);
  await window.getByTestId("settings-open").click();
  await selectSetting(window, "language", "简体中文");
  await window.getByTestId("settings-back").press("Enter");
  await expect(tool).toContainText(`请求 ID ${missing.id}`);
  await expect(tool.getByRole("status")).toHaveText("只读 · 等待批准");
  terminal.send(`/approve ${missing.id}`);
  await expectOutcome(missing, "failed", "failed not-found · Approved once", "The README is missing.");
  await expect(tool.getByRole("status")).toHaveText("已批准一次 · 执行失败");
  await expect(tool).toContainText("目标不存在。");
  terminal.send("/exit");
  await terminal.finished();
});

test("a standalone CLI and desktop share cancellation, an Approval and a Question", { timeout: 75_000 }, async (t) => {
  const fixture = await createExchange(t);
  const { observer } = fixture.runtime;
  await assert.rejects(observer.connect(), { code: "unavailable" });
  await fixture.cli("list").finished();
  const identity = await observer.connect();
  await fixture.configureModel();
  const opening = fixture.cli();
  opening.send("/model 1");
  opening.send("Stop this reply");
  await opening.see("Foina: Retained partial reply");
  await fixture.provider.release("title", "CLI conversation");
  await expect.poll(async () => (await observer.listSessions(fixture.first))[0]?.title).toBe("CLI conversation");
  const [session] = await observer.listSessions(fixture.first);
  await opening.see(`Session ${session.id}`);
  opening.send("/exit");
  await opening.finished();
  const list = await fixture.cli("list").finished();
  assert.ok(list.includes(session.id) && list.includes("CLI conversation"));
  assert.ok(!(await fixture.cli("--workspace", fixture.second, "list").finished()).includes(session.id));
  const wrong = await fixture.cli("--workspace", fixture.second, "join", session.id).finished(1);
  assert.ok(wrong.includes("Session not found in this workspace"));
  assert.ok(!wrong.includes("Retained partial reply"));

  const { app, window } = await fixture.launch();
  await respondToPicker(app, window.getByTestId("sidebar-open"), fixture.first);
  await sessionButton(window, "CLI conversation").click();
  const prompt = window.getByTestId("chat-prompt");
  const send = window.getByRole("button", { name: "Send", exact: true });
  await expect(window.getByText("Retained partial reply", { exact: true })).toBeVisible();
  const [first] = (await observer.readConversation(session.id)).runs;
  const terminal = fixture.cli("join", session.id);
  await terminal.see(`Run ${first.id} running`);
  terminal.send("Do not queue this request");
  await terminal.see(`Session busy. Follow active Run ${first.id}`);
  await window.getByRole("button", { name: "Stop", exact: true }).click();
  await terminal.see(`Run ${first.id} canceled`);
  await fixture.provider.release("cancel", " late text");

  async function respondFromCli(activity, waiting, command) {
    await window.getByRole("button", { name: "Session details", exact: true }).click();
    const row = window.getByTestId("run-details").filter({ hasText: activity.runId });
    await expect(row).toContainText(activity.id);
    await expect(row.getByRole("status")).toHaveText(waiting);
    terminal.send(command);
    await terminal.see(`Run ${activity.runId} completed`);
    await expect(row.getByRole("status")).toHaveText("Completed");
    await expect(row).not.toContainText(activity.id);
    await window.keyboard.press("Escape");
  }

  await prompt.fill("Read the external README");
  await send.click();
  const tool = window.getByTestId("chat-tool-activity");
  await expect(tool).toHaveAttribute("data-status", "pending");
  const approval = (await observer.readConversation(session.id)).activities.at(-1);
  await terminal.see(`Approval ${approval.id}`);
  await terminal.see("README.md");
  await respondFromCli(approval, "Waiting for your approval…", `/approve ${approval.id}`);
  terminal.send(`/deny ${approval.id}`);
  await terminal.see("This request has already been handled or expired.");
  await expect(tool).toHaveAttribute("data-status", "succeeded");
  await expect(window.getByText("I received the README.", { exact: true })).toBeVisible();

  await prompt.fill("Ask for preferences");
  await send.click();
  const card = window.getByTestId("chat-question-activity");
  await expect(card).toHaveAttribute("data-status", "pending");
  const question = (await observer.readConversation(session.id)).activities.at(-1);
  await terminal.see(`Question ${question.id}`);
  await terminal.see("Choose a format");
  await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].setContentSize(640, 520));
  await expect(card.getByText("Choose a format")).toBeInViewport({ ratio: 1 });
  const answers = [{ selected: [1] }, { selected: [0, 1], text: "Lint" }, { selected: [], text: "Notes" }, { skipped: true }];
  await respondFromCli(question, "Waiting for your answers…", `/answer ${question.id} ${JSON.stringify(answers)}`);
  await expect(card).toHaveAttribute("data-status", "answered");
  await expect(card.getByText("Notes", { exact: true })).toBeVisible();
  const reply = window.getByText("Preferences received.");
  await expect(reply).toBeVisible();
  await expect.poll(async () => {
    const message = await reply.boundingBox();
    const composer = await window.locator(".composer").boundingBox();
    return message.y + message.height <= composer.y;
  }).toBe(true);

  await prompt.fill("Stop this reply");
  await send.click();
  await expect(window.getByText("Retained partial reply", { exact: true })).toHaveCount(2);
  const last = (await observer.readConversation(session.id)).runs.at(-1);
  await terminal.see(`Run ${last.id} running`);
  terminal.send("/cancel");
  await terminal.see(`Run ${last.id} canceled`);
  await expect(window.getByText("Run canceled", { exact: true })).toHaveCount(2);
  await fixture.provider.release("cancel", " late text");

  await prompt.fill("Remember the word cedar");
  await send.click();
  await terminal.see("Foina: I remember");
  await fixture.close();
  await fixture.provider.release("opening", " cedar.");
  await terminal.see("Foina: I remember cedar.");
  const resumed = (await fixture.launch()).window;
  await projectButton(resumed, fixture.first).press("Enter");
  await sessionButton(resumed, "CLI conversation").press("Enter");
  const saved = await observer.readConversation(session.id);
  await terminal.see(`Run ${saved.runs.at(-1).id} completed`);
  await expect(resumed.getByTestId("conversation-messages").locator(".message-text"))
    .toHaveText(saved.messages.map(({ text }) => text).filter(Boolean));
  terminal.send("/exit");
  const output = await terminal.finished();
  assert.equal(output.match(/I remember cedar\./g)?.length, 1);
  assert.equal(output.match(/Retained partial reply/g)?.length, 2);
  assert.ok(!output.includes("late text"));
  assert.ok(!output.includes("Do not queue this request"));
  assert.deepEqual(await observer.connect(), identity);
});

test("reuses a draft request after visiting settings unless the selected model changes", { timeout: 45_000 }, async (t) => {
  const fixture = await createFixture(t, { lostSubmitAcknowledgments: 2 });
  await writeFile(fixture.preferencesFile, JSON.stringify({ version: 1, languagePreference: "en", recentWorkspaces: [] }));
  const provider = await createConversationProvider(t);
  const { client, observer } = fixture.runtime;
  await client.connect();
  const configuration = await observer.modelCommand({ action: "save-provider", provider: {
    label: "Local fixture", protocol: "openai-completions", baseUrl: provider.baseUrl, auth: "none",
    models: [
      { id: "deterministic-model", label: "Original model" },
      { id: "alternate-model", label: "Alternate model" },
    ],
  } });
  assert.equal(configuration.status, "configuration");

  const { app, window } = await fixture.launch();
  await respondToPicker(app, window.getByTestId("sidebar-open"), fixture.first);
  const project = projectButton(window, fixture.first);
  await project.hover();
  await project.locator("..").getByTestId("new-session").click();
  const draft = window.getByTestId("session-draft");
  const prompt = draft.getByTestId("chat-prompt");
  const modelPicker = draft.getByTestId("chat-model");
  const send = draft.getByRole("button", { name: "Send", exact: true });
  const submitError = draft.getByRole("alert").getByText("Foina could not send the message. Try again.");
  const lost = () => app.evaluate(() => globalThis.foinaLostSubmitAcknowledgments);
  const text = "Recover this draft";
  await modelPicker.click();
  await window.getByRole("option", { name: /^Original model.*Local fixture$/ }).click();
  await prompt.fill(text);

  await send.click();
  await expect.poll(lost).toHaveLength(1);
  await expect(submitError).toBeVisible();
  await expect(prompt).toHaveValue(text);
  const [originalSession] = await observer.listSessions(fixture.first);
  const original = await observer.readConversation(originalSession.id);
  assert.equal(original.runs.length, 1);
  const [originalRun] = original.runs;
  assert.equal(originalRun.model.modelId, "deterministic-model");

  await expect.poll(async () => {
    const result = await observer.modelCommand({ action: "configuration" });
    return result.status === "configuration" ? result.configuration.recentModel : null;
  }).toEqual(originalRun.model);
  await window.getByTestId("settings-open").click();
  await expect(window.getByTestId("settings-page")).toBeVisible();
  await expect(draft).toBeHidden();
  await window.getByTestId("settings-back").click();
  await expect(prompt).toHaveValue(text);
  await expect(modelPicker).toContainText("Original model");

  await send.click();
  await expect.poll(lost).toEqual([originalRun.requestId, originalRun.requestId]);
  await expect(submitError).toBeVisible();
  await expect(prompt).toHaveValue(text);
  assert.deepEqual((await observer.listSessions(fixture.first)).map(({ id }) => id), [originalSession.id]);
  assert.equal((await observer.readConversation(originalSession.id)).runs.length, 1);

  await modelPicker.click();
  await window.getByRole("option", { name: /^Alternate model.*Local fixture$/ }).click();
  await send.click();
  await expect(draft).toHaveCount(0);
  const sessions = await observer.listSessions(fixture.first);
  assert.equal(sessions.length, 2);
  const alternateSession = sessions.find(({ id }) => id !== originalSession.id);
  const alternate = await observer.readConversation(alternateSession.id);
  assert.equal(alternate.runs.length, 1);
  const [alternateRun] = alternate.runs;
  assert.notEqual(alternateRun.requestId, originalRun.requestId);
  assert.equal(alternateRun.model.modelId, "alternate-model");
  assert.equal(alternate.messages[0].text, text);
});

test("streams a desktop conversation, shares it with an independent observer, and cancels a Run", { timeout: 60_000 }, async (t) => {
  const fixture = await createFixture(t);
  await writeFile(fixture.preferencesFile, JSON.stringify({ version: 1, languagePreference: "en", recentWorkspaces: [] }));
  const fake = await createConversationProvider(t);
  const { client, observer } = fixture.runtime;
  await client.connect();
  const provider = {
    label: "Local fixture", protocol: "openai-completions", baseUrl: fake.baseUrl, auth: "none",
    models: [
      { id: "deterministic-model", label: "Deterministic" },
      { id: "long-model", label: "A deliberately long model name to exercise overflow in the compact chooser" },
    ],
  };
  const configuration = await observer.modelCommand({ action: "save-provider", provider });
  assert.equal(configuration.status, "configuration");

  const { app, window } = await fixture.launch();
  await window.evaluate(() => {
    window.composerResizeErrors = [];
    window.addEventListener("error", (event) => {
      if (event.message.startsWith("ResizeObserver")) window.composerResizeErrors.push(event.message);
    });
  });
  await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].setContentSize(640, 520));
  await respondToPicker(app, window.getByTestId("sidebar-open"), fixture.first);
  const project = projectButton(window, fixture.first);
  await project.hover();
  await project.locator("..").getByTestId("new-session").click();
  await expect(window.getByTestId("session-draft")).toBeAttached();
  const prompt = window.getByTestId("chat-prompt");
  await expect(prompt).toBeVisible();
  assert.deepEqual(await observer.listSessions(fixture.first), []);
  const initialPromptHeight = (await prompt.boundingBox()).height;
  await prompt.fill(Array.from({ length: 40 }, (_, index) => `Draft line ${index + 1}`).join("\n"));
  const grownPrompt = await prompt.evaluate((element) => ({
    height: element.getBoundingClientRect().height,
    cap: Math.min(innerHeight * 0.28, 12 * Number.parseFloat(getComputedStyle(document.documentElement).fontSize)),
    scrollable: element.scrollHeight > element.clientHeight,
  }));
  assert(grownPrompt.height > initialPromptHeight && grownPrompt.height <= grownPrompt.cap + 1);
  assert(grownPrompt.scrollable);
  await prompt.fill("Wrapping draft text ".repeat(10));
  const narrowPromptHeight = (await prompt.boundingBox()).height;
  await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].setContentSize(1040, 520));
  await expect.poll(async () => (await prompt.boundingBox()).height).toBeLessThan(narrowPromptHeight);
  await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].setContentSize(640, 520));
  await expect.poll(async () => (await prompt.boundingBox()).height).toBe(narrowPromptHeight);
  await prompt.fill("Remember the word cedar");
  await window.getByRole("button", { name: "Model settings", exact: true }).click();
  await expect(window.getByTestId("model-settings")).toBeVisible();
  await expect(window.getByTestId("settings-model-providers")).toHaveAttribute("aria-current", "page");
  await expect(window.getByTestId("settings-theme")).toBeHidden();
  await window.getByTestId("settings-back").click();
  await expect(prompt).toHaveValue("Remember the word cedar");
  await expect(window.getByRole("button", { name: "Model settings", exact: true })).toBeFocused();
  const modelPicker = window.getByTestId("chat-model");
  await modelPicker.click();
  const model = window.getByRole("option", { name: /^Deterministic.*Local fixture$/ });
  const optionFits = await model.evaluate((option) => {
    const menu = option.closest("[role=listbox]").getBoundingClientRect();
    const vendor = option.querySelector(".model-option-provider").getBoundingClientRect();
    const icon = option.querySelector("svg");
    const iconBounds = icon.getBoundingClientRect();
    const label = option.querySelector(".model-option-label").getBoundingClientRect();
    const center = ({ top, height }) => top + height / 2;
    return vendor.width > 0 && vendor.right <= menu.right && getComputedStyle(icon).stroke !== "none"
      && Math.abs(center(iconBounds) - center(label) - 1) < 0.75;
  });
  assert(optionFits, "The model icon and provider fit inside the compact chooser");
  await model.click();
  await expect(modelPicker.locator("svg")).toHaveCount(1);
  const shortModelWidth = (await modelPicker.boundingBox()).width;
  await modelPicker.press("Enter");
  await window.getByRole("option", { name: /^A deliberately long model name/ }).click();
  assert((await modelPicker.boundingBox()).width > shortModelWidth, "The button grows with the model name");
  await modelPicker.press("Enter");
  await model.click();

  const send = window.getByRole("button", { name: "Send", exact: true });
  const stop = window.getByRole("button", { name: "Stop", exact: true });
  const timeline = window.getByTestId("conversation-messages");
  await send.click();
  await expect(timeline.getByText("I remember", { exact: true })).toBeVisible();
  await expect(window.locator(".workspace")).toHaveCSS("corner-top-left-shape", "superellipse(1.1)");
  await expect(window.getByTestId("tab-chat")).toHaveCSS("corner-top-left-shape", /^(round|superellipse\(1\))$/);
  await expect(window.locator(".composer-form")).toHaveCSS("corner-top-left-shape", "superellipse(1.1)");
  await expect(window.locator(".composer-form")).toHaveCSS("border-top-left-radius", "14px");
  await expect(timeline.locator('[data-role="user"]')).toHaveCSS("corner-top-left-shape", "superellipse(1.1)");
  const assistantFillsColumn = await timeline.evaluate((list) => {
    const style = getComputedStyle(list);
    const contentWidth = list.clientWidth - parseFloat(style.paddingLeft) - parseFloat(style.paddingRight);
    const replyWidth = list.querySelector('[data-role="assistant"]').getBoundingClientRect().width;
    return Math.abs(contentWidth - replyWidth) < 1;
  });
  assert(assistantFillsColumn, "The assistant message fills the message column");
  await expect(sessionButton(window, "Remember the word cedar")).toHaveAttribute("aria-current", "true");
  const [session] = await observer.listSessions(fixture.first);
  const sessionId = session.id;
  await expect(window.getByTestId("session-id")).toHaveCount(0);

  const observation = observer.observeConversation(sessionId, AbortSignal.timeout(15_000))[Symbol.asyncIterator]();
  try {
    const initial = await observation.next();
    assert.equal(initial.done, false);
    assert.equal(initial.value.type, "snapshot");
    assert.deepEqual(initial.value.snapshot.messages.map(({ role, text }) => [role, text]), [
      ["user", "Remember the word cedar"], ["assistant", "I remember"],
    ]);
    assert.equal(initial.value.snapshot.runs[0].status, "running");

    await fake.release("title", "Cedar conversation");
    await expect(sessionButton(window, "Cedar conversation")).toHaveAttribute("aria-current", "true");
    const heading = window.getByRole("heading", { name: "Cedar conversation", exact: true });
    await expect(heading).toBeVisible();
    await expect(heading).toHaveCSS("font-weight", "400");
    const titleBar = heading.locator("..");
    await expect(titleBar).toHaveCSS("height", "32px");
    await expect(window.getByRole("tablist")).toHaveCSS("height", "32px");
    const bar = await titleBar.boundingBox();
    const title = await heading.boundingBox();
    assert(title.x >= bar.x && title.x - bar.x <= 16, "The chat title starts at the leading edge");
    await expect(timeline.getByText("I remember", { exact: true })).toBeVisible();
    await fake.release("opening", " cedar.");

    const updates = [];
    for (;;) {
      const { done, value } = await observation.next();
      assert.equal(done, false);
      updates.push(value);
      if (value.type === "run" && value.run.status === "completed") break;
    }
    assert.deepEqual(updates.filter(({ type }) => type === "text").map(({ text }) => text), [" cedar."]);
  } finally {
    await observation.return();
  }

  await expect(timeline.getByText("I remember cedar.", { exact: true })).toBeVisible();
  await expect(timeline.getByRole("listitem")).toHaveCount(2);
  await expect(send).toBeVisible();
  await expect(window.getByText("Reply complete", { exact: true })).toHaveCount(0);
  const first = await observer.readConversation(sessionId);
  assert.deepEqual(first.messages.map(({ text }) => text), ["Remember the word cedar", "I remember cedar."]);
  assert.equal(first.runs[0].status, "completed");

  await prompt.fill("What word did I give you?");
  await send.click();
  await expect(timeline.getByText("The word was cedar.", { exact: true })).toBeVisible();
  await expect(send).toBeVisible();
  await prompt.fill("Stop this reply");
  await send.click();
  await expect(timeline.getByText("Retained partial reply", { exact: true })).toBeVisible();
  await stop.click();
  await expect(timeline.getByText("Run canceled", { exact: true })).toBeVisible();
  await expect(timeline.getByTestId("chat-error-card")).toHaveCount(0);
  await fake.release("cancel", " later content");
  const final = await observer.readConversation(sessionId);
  assert.deepEqual(final.runs.map(({ status }) => status), ["completed", "completed", "canceled"]);
  assert.deepEqual(final.messages.map(({ text }) => text), [
    "Remember the word cedar", "I remember cedar.", "What word did I give you?", "The word was cedar.",
    "Stop this reply", "Retained partial reply",
  ]);
  await expect(timeline.getByRole("listitem")).toHaveCount(6);
  await expect(timeline.getByText("Retained partial reply", { exact: true })).toBeVisible();
  await expect(prompt).toBeEnabled();
  assert.equal(fake.requests.filter((messages) => !isCompletionReview(messages)).length, 4);
  assert.equal(fake.requests.filter(isCompletionReview).length, 2);

  await prompt.fill("Try the repaired connection");
  await send.click();
  const errorCard = timeline.getByTestId("chat-error-card");
  await expect(errorCard).toHaveCount(1);
  await expect(errorCard.getByRole("alert")).toHaveCount(1);
  await expect(errorCard.getByText("Run failed", { exact: true })).toBeVisible();
  await expect(errorCard.getByText("The provider rejected the credentials. Update them and try again.")).toBeVisible();
  await expect(errorCard.locator("svg")).toHaveCount(1);
  const errorColor = await window.evaluate(() =>
    matchMedia("(prefers-color-scheme: dark)").matches ? "rgb(255, 143, 143)" : "rgb(180, 35, 35)",
  );
  await expect(errorCard).toHaveCSS("color", errorColor);
  const failed = await observer.readConversation(sessionId);
  assert.equal(failed.runs.at(-1).failure, "invalid-credentials");
  assert(!JSON.stringify(failed).includes(fake.credential));

  const repaired = await observer.modelCommand({ action: "save-provider", provider: {
    ...provider, id: configuration.configuration.connections[0].id, auth: "api-key", apiKey: fake.credential,
  } });
  assert.equal(repaired.status, "configuration");
  assert(!JSON.stringify(repaired).includes(fake.credential));
  await window.getByRole("button", { name: "Try again", exact: true }).click();
  await expect(timeline.getByText("Connection restored.", { exact: true })).toBeVisible();
  await expect(send).toBeVisible();
  await expect(errorCard.getByRole("alert")).toHaveCount(0);
  await expect(timeline.getByText("Try the repaired connection", { exact: true })).toHaveCount(1);
  assert.deepEqual((await observer.listSessions(fixture.first)).map(({ id }) => id), [sessionId]);
  await expect(timeline).not.toContainText(fake.credential);
  assert.deepEqual((await observer.readConversation(sessionId)).runs.slice(-2).map(({ status }) => status), ["failed", "completed"]);

  await prompt.fill(Array.from({ length: 40 }, (_, index) => `Draft line ${index + 1}`).join("\n"));
  const scrollArea = window.getByTestId("conversation-scroll");
  await expect.poll(() => scrollArea.evaluate((area) => {
    const chat = area.closest('[data-testid="conversation"]');
    const composer = chat.querySelector(".composer").getBoundingClientRect();
    const lastMessage = area.querySelector("li:last-child").getBoundingClientRect();
    const bottom = area.getBoundingClientRect().bottom;
    return Math.abs(bottom - chat.getBoundingClientRect().bottom) < 1
      && bottom > composer.top && lastMessage.bottom <= composer.top + 1
      && area.scrollHeight > area.clientHeight
      && area.scrollHeight - area.clientHeight - area.scrollTop < 2;
  })).toBe(true);
  assert.deepEqual(await window.evaluate(() => window.composerResizeErrors), [],
    "Resizing the Composer keeps the timeline pinned without renderer errors");

  const exportPath = join(fixture.first, "Conversation.jsonl");
  await app.evaluate(({ dialog }, path) => {
    dialog.showSaveDialog = async () => ({ canceled: false, filePath: path });
  }, exportPath);
  await expect(window.getByRole("button", { name: "Export JSONL", exact: true })).toHaveCount(0);
  const result = await window.evaluate(async (id) => {
    const { activeWorkspace } = await window.foina.getState();
    return window.foina.exportConversation(activeWorkspace.id, id);
  }, sessionId);
  assert.equal(result, "saved");
  const exported = await readFile(exportPath, "utf8");
  assert(!exported.includes(fake.credential));
  const [header, ...rows] = exported.trimEnd().split("\n").map(JSON.parse);
  assert.equal(header.type, "session");
  assert.equal(header.session.id, sessionId);
  assert.equal(rows.filter(({ type }) => type === "message").at(-1).message.text, "Connection restored.");
});

test("discovers project skills and distinguishes approvals, automatic tools, and blocked Runs", { timeout: 60_000 }, async (t) => {
  const fixture = await createFixture(t);
  await writeFile(fixture.preferencesFile, JSON.stringify({ version: 1, languagePreference: "en", recentWorkspaces: [] }));
  const readme = join(fixture.second, "README.md");
  const skillDirectory = join(fixture.first, ".agents", "skills", "foina-desktop-fixture");
  const original = "# Notes\n\nimmutable-read-marker <strong>plain source</strong>\n";
  await writeFile(readme, original);
  await writeFile(join(fixture.first, "note.txt"), "project-note-marker\n");
  await mkdir(skillDirectory, { recursive: true });
  await writeFile(join(skillDirectory, "SKILL.md"),
    "---\nname: foina-desktop-fixture\ndescription: Use the test skill.\n---\nThe test instructions.\n");
  const fake = await createConversationProvider(t, readme);
  const { client, observer } = fixture.runtime;
  await client.connect();
  await observer.modelCommand({ action: "save-provider", provider: {
    label: "Local fixture", protocol: "openai-completions", baseUrl: fake.baseUrl, auth: "none",
    models: [{ id: "deterministic-model", label: "Deterministic" }],
  } });
  const session = await observer.createSession(fixture.first, "Approval keyboard test");
  const { app, window } = await fixture.launch();
  await respondToPicker(app, window.getByTestId("sidebar-open"), fixture.first);
  await sessionButton(window, session.title).press("Enter");
  await window.getByTestId("chat-model").press("Enter");
  await window.getByRole("option", { name: /^Deterministic.*Local fixture$/ }).press("Enter");
  const prompt = window.getByTestId("chat-prompt");
  const skills = window.getByRole("button", { name: "Skills", exact: true });
  const projectSkill = window.getByRole("button", { name: /^\$foina-desktop-fixture/ });
  await skills.press("Enter");
  await expect(projectSkill).toBeVisible();
  await projectSkill.press("Enter");
  await expect(prompt).toHaveValue("$foina-desktop-fixture ");
  await expect(prompt).toBeFocused();
  const tools = window.getByTestId("chat-tool-activity");
  const first = tools.first();
  const sendPrompt = process.platform === "darwin" ? "Meta+Enter" : "Control+Enter";
  await prompt.fill("Read the external README");
  await prompt.press(sendPrompt);
  await expect(first).toHaveAttribute("data-status", "pending");
  await expect(first).toContainText("Read file");
  await expect(first).toContainText(fixture.first);
  await expect(first).toContainText("README.md");
  await expect(prompt).toBeFocused();
  const approve = first.getByRole("button", { name: "Approve once" });
  const deny = first.getByRole("button", { name: "Deny" });
  await window.keyboard.press("Shift+Tab");
  await expect(deny).toBeFocused();
  await window.keyboard.press("Shift+Tab");
  await expect(approve).toBeFocused();
  await window.keyboard.press("Enter");
  await expect(first).toHaveAttribute("data-status", "succeeded");
  await expect(first.getByRole("status")).toContainText("Approved once");
  await expect(window.getByText("I received the README.", { exact: true })).toBeVisible();
  await expect(first.locator("pre")).toHaveCount(0);
  await writeFile(readme, "Changed after approval.\n");

  await prompt.fill("Request the external README again");
  await prompt.press(sendPrompt);
  await expect(tools).toHaveCount(2);
  await expect(tools.last()).toHaveAttribute("data-status", "pending");
  await window.keyboard.press("Shift+Tab");
  await expect(tools.last().getByRole("button", { name: "Deny" })).toBeFocused();
  await window.keyboard.press("Space");
  await expect(tools.last()).toHaveAttribute("data-status", "denied");
  await expect(window.getByText("The request was denied.", { exact: true })).toBeVisible();
  await expect(tools.last().getByRole("button", { name: "Output" })).toHaveCount(0);

  const send = window.getByRole("button", { name: "Send", exact: true });
  await expect(send).toBeVisible();
  await prompt.fill("Read the project note");
  await prompt.press(sendPrompt);
  await expect(tools).toHaveCount(3);
  await expect(tools.last()).toHaveAttribute("data-status", "succeeded");
  await expect(tools.last().getByRole("status")).toHaveText("Automatic · Completed");
  await expect(window.getByText("I received the note.", { exact: true })).toBeVisible();
  await expect(send).toBeVisible();

  await rm(readme);
  await prompt.fill("Request the external README again");
  await prompt.press(sendPrompt);
  await expect(tools).toHaveCount(4);
  await expect(tools.last()).toHaveAttribute("data-status", "pending");
  await tools.last().getByRole("button", { name: "Approve once" }).press("Enter");
  await expect(tools.last()).toHaveAttribute("data-status", "failed");
  await expect(tools.last()).toContainText("The target does not exist.");
  await expect(window.getByText("The README is missing.", { exact: true })).toBeVisible();
  await expect(send).toBeVisible();
  const snapshot = await observer.readConversation(session.id);
  assert.equal(snapshot.activities.at(-1).failure, "not-found");
  assert.equal(snapshot.messages.at(-1).runId, snapshot.activities.at(-1).runId);
  assert.equal(snapshot.messages.at(-1).text, "The README is missing.");

  await prompt.fill("Check the blocked case");
  await prompt.press(sendPrompt);
  await expect(window.getByText("Your input is needed to continue.", { exact: true })).toBeVisible();
  await expect(window.getByRole("button", { name: "Try again", exact: true })).toHaveCount(0);

  await fixture.close();
  await fixture.runtime.stop();
  const reopened = (await fixture.launch()).window;
  await projectButton(reopened, fixture.first).press("Enter");
  await sessionButton(reopened, session.title).press("Enter");
  const saved = reopened.getByTestId("chat-tool-activity").first();
  await expect(saved).toHaveAttribute("data-status", "succeeded");
  const output = saved.getByRole("button", { name: "Output" });
  await expect(output).toHaveAttribute("aria-expanded", "false");
  await output.press("Enter");
  await expect(output).toHaveAttribute("aria-expanded", "true");
  const raw = saved.locator("pre");
  await expect.poll(() => raw.textContent()).toBe(original);
  await expect(raw.locator("strong")).toHaveCount(0);
});

test("answers questions inline and reviews external search and replacement details", { timeout: 60_000 }, async (t) => {
  const fixture = await createFixture(t);
  await writeFile(fixture.preferencesFile, JSON.stringify({ version: 1, languagePreference: "en", recentWorkspaces: [] }));
  const note = join(fixture.second, "note.md");
  await writeFile(note, "unseen context\ndraft\n");
  const fake = await createConversationProvider(t, fixture.second);
  const { client } = fixture.runtime;
  await client.connect();
  await client.modelCommand({ action: "save-provider", provider: {
    label: "Local fixture", protocol: "openai-completions", baseUrl: fake.baseUrl, auth: "none",
    models: [{ id: "deterministic-model", label: "Deterministic" }],
  } });
  const session = await client.createSession(fixture.first, "Questions and approvals");
  const { app, window } = await fixture.launch();
  await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].setContentSize(640, 520));
  await respondToPicker(app, window.getByTestId("sidebar-open"), fixture.first);
  await sessionButton(window, session.title).press("Enter");
  await window.getByTestId("chat-model").press("Enter");
  await window.getByRole("option", { name: /^Deterministic.*Local fixture$/ }).press("Enter");
  const prompt = window.getByTestId("chat-prompt");
  const send = window.getByRole("button", { name: "Send", exact: true });
  async function request(text) {
    await expect(send).toBeVisible();
    await prompt.fill(text);
    await prompt.press(process.platform === "darwin" ? "Meta+Enter" : "Control+Enter");
  }
  await request("Ask for preferences");
  const card = window.getByTestId("chat-question-activity").first();
  const heading = window.getByTestId("session-details").getByRole("heading");
  await expect(card).toHaveAttribute("data-status", "pending");
  await expect(card.getByText("Choose a format")).toBeInViewport({ ratio: 1 });
  await expect(heading).toBeInViewport({ ratio: 1 });
  await expect(card.getByRole("button", { name: "Approve once" })).toHaveCount(0);
  await expect(card.getByRole("radio", { name: /Text.*Recommended/ })).not.toBeChecked();
  await expect(window.getByRole("button", { name: "Stop", exact: true })).toBeVisible();
  await prompt.fill("Keep this draft");
  const submit = card.getByRole("button", { name: "Submit answers" });
  await expect(submit).toBeDisabled();
  await card.getByRole("radio", { name: "JSON" }).press("Space");
  await card.getByRole("checkbox", { name: "Types" }).press("Space");
  await card.getByRole("checkbox", { name: "Tests" }).press("Space");
  await expect(heading).toBeInViewport({ ratio: 1 });
  await card.getByRole("textbox", { name: "Other answer" }).last().fill("Lint");
  await card.getByRole("textbox", { name: "Your answer" }).first().fill("Release notes");
  await expect(submit).toBeDisabled();
  await card.getByRole("button", { name: "Skip", exact: true }).last().press("Enter");
  await expect(submit).toBeEnabled();
  await submit.press("Enter");
  await expect(card).toHaveAttribute("data-status", "answered");
  for (const answer of ["JSON", "Types", "Tests", "Lint", "Release notes", "Skipped"]) {
    await expect(card.getByText(answer, { exact: true })).toBeVisible();
  }
  await expect(prompt).toHaveValue("Keep this draft");
  await expect(window.getByText("Preferences received.")).toBeVisible();
  const tool = window.getByTestId("chat-tool-activity").last();
  await request("Search the external folder");
  await expect(tool).toHaveAttribute("data-status", "pending");
  const search = (await client.readConversation(session.id)).activities.at(-1);
  await expect(tool).toContainText(`Request ID ${search.id}`);
  await expect(tool).toContainText(fixture.first);
  for (const detail of ["Regular expression", "^draft$", "Case insensitive", "**/*.md", "Includes ignored files"]) {
    await expect(tool).toContainText(detail);
  }
  await tool.getByRole("button", { name: "Deny" }).press("Enter");
  await request("Replace the external fragment");
  await expect(tool).toHaveAttribute("data-status", "pending");
  const edit = (await client.readConversation(session.id)).activities.at(-1);
  await expect(tool).toContainText(`Request ID ${edit.id}`);
  assert.notEqual(edit.id, search.id);
  await expect(tool).toContainText("Replace text");
  await expect(tool.locator("pre")).toContainText("-draft");
  await expect(tool.locator("pre")).toContainText("+published");
  await expect(tool).not.toContainText("unseen context");
  assert.equal(await readFile(note, "utf8"), "unseen context\ndraft\n");
  await tool.getByRole("button", { name: "Approve once" }).press("Enter");
  await expect(tool).toHaveAttribute("data-status", "succeeded");
  assert.equal(await readFile(note, "utf8"), "unseen context\npublished\n");
  await request("Ask for preferences");
  const second = window.getByTestId("chat-question-activity").last();
  await expect(second).toHaveAttribute("data-status", "pending");
  await second.getByText("JSON", { exact: true }).click();
  await expect(heading).toBeInViewport({ ratio: 1 });
  await window.getByRole("button", { name: "Session details", exact: true }).click();
  const details = window.getByRole("dialog", { name: "Session details" });
  const latest = details.getByTestId("run-details").filter({ hasText: "Run 4" });
  const question = (await client.readConversation(session.id)).activities.at(-1);
  await expect(latest.getByText(question.id, { exact: true })).toBeInViewport({ ratio: 1 });
  await expect(details.getByTestId("session-id")).toBeInViewport({ ratio: 1 });
  await window.keyboard.press("Escape");
  await window.getByRole("button", { name: "Stop", exact: true }).press("Enter");
  await expect(second).toHaveAttribute("data-status", "expired");
  await expect(second.getByRole("button")).toHaveCount(0);
  await window.getByTestId("settings-open").click();
  await selectSetting(window, "language", "简体中文");
  await window.getByTestId("settings-back").press("Enter");
  await expect(card).toContainText("已跳过");
  await expect(second).toContainText("已过期");
  await tool.getByRole("button", { name: "拟议变更" }).press("Enter");
  await expect(tool.locator("pre")).toContainText("片段末尾没有换行符");
  await expect(tool.locator("pre")).toContainText("+published");
});

test("opens, cancels, retries, and switches workspaces from the built desktop app", async (t) => {
  const fixture = await createFixture(t);
  const firstSession = await fixture.runtime.client.createSession(fixture.first, "First project session");
  const secondSession = await fixture.runtime.client.createSession(fixture.second, "Second project session");
  const { app, window } = await fixture.launch();
  const addProject = window.getByTestId("sidebar-open");
  const toastRegion = window.getByTestId("toast-region");
  const alert = toastRegion.getByRole("alert");
  const folderToast = toastRegion.getByTestId("folder-error");
  const retry = window.getByTestId("retry-picker");
  const firstProject = projectButton(window, fixture.first);
  const secondProject = projectButton(window, fixture.second);
  const chat = window.getByTestId("tab-chat");
  const editor = window.getByTestId("tab-editor");

  await expect(window).toHaveURL(/^file:/);
  await expect(addProject).toBeVisible();
  await expect(window.getByTestId("tab-chat")).toHaveCount(0);
  const initialState = await window.evaluate(() => window.foina.getState());
  assert.equal(initialState.activeWorkspace, null);
  assert.deepEqual(initialState.openWorkspaces, []);
  assert.deepEqual(initialState.recentWorkspaces, []);
  assert.equal(initialState.languagePreference, "system");
  assert.equal(initialState.themePreference, "system");

  const restingColor = await addProject.evaluate((button) => getComputedStyle(button).color);
  await respondToPicker(app, addProject, null);
  await expect(addProject).toBeFocused();
  await expect(addProject.and(window.locator(":focus-visible"))).toBeVisible();
  await expect(addProject).toHaveCSS("opacity", "1");
  await expect(addProject).not.toHaveCSS("color", restingColor);
  await expect(addProject).toHaveCSS("outline-style", "none");
  await expect(addProject).toHaveCSS("background-color", "rgba(0, 0, 0, 0)");
  await expect(window.getByTestId("tab-chat")).toHaveCount(0);
  await expect(alert).toHaveCount(0);

  await respondToPicker(app, addProject, fixture.missing);
  await expect(alert).toBeVisible();
  await expect(addProject).toBeFocused();
  await expect(retry).toBeVisible();
  const missingMessage = await alert.innerText();
  assert.notEqual(missingMessage.trim(), "");

  await respondToPicker(app, retry, fixture.first);
  await expectExpandedProject(window, fixture.first);
  await expect(addProject).toBeFocused();
  await expect(alert).toHaveCount(0);
  await expect(chat).toHaveCount(0);
  await sessionButton(window, firstSession.title).press("Enter");
  await expect(chat).toHaveAttribute("aria-selected", "true");
  const firstHeading = window.getByRole("heading", { name: firstSession.title, exact: true });
  await expect(firstHeading).toBeVisible();
  await expect(editor).toBeVisible();
  await expect(firstProject).toHaveAttribute("data-open", "true");
  await window.getByRole("main").hover();
  await firstProject.hover();
  await expect(window.getByRole("tooltip")).toHaveText(fixture.first);

  await respondToPicker(app, addProject, fixture.second);
  await expectExpandedProject(window, fixture.second);
  await expect(firstProject).toHaveAttribute("data-open", "true");
  await expect(firstProject).not.toHaveAttribute("aria-current");
  await expect(secondProject).toHaveAttribute("data-open", "true");
  await expect(firstHeading).toBeVisible();
  await respondToPicker(app, addProject, null);
  await expectExpandedProject(window, fixture.second);
  await expect(addProject).toBeFocused();

  const tabStrip = window.getByRole("tablist");
  const tabStripBounds = await tabStrip.boundingBox();
  assert(tabStripBounds, "The active workspace must have a visible tab strip");
  await respondToPicker(app, addProject, fixture.file);
  await expect(alert).toBeVisible();
  await expect(alert).not.toHaveText(missingMessage);
  await expectExpandedProject(window, fixture.second);
  assert.deepEqual(await tabStrip.boundingBox(), tabStripBounds);
  await expect
    .poll(() => folderToast.evaluate((toast) => {
      const bounds = toast.getBoundingClientRect();
      return bounds.left > innerWidth / 2 && bounds.top > innerHeight / 2
        && bounds.right <= innerWidth && bounds.bottom <= innerHeight;
    }))
    .toBe(true);
  await editor.click();
  await expect(editor).toHaveAttribute("aria-selected", "true");

  await respondToPicker(app, retry, null);
  await expect(alert).toBeVisible();
  await expect(retry).toBeFocused();

  await respondToPicker(app, retry, `${fixture.second}${sep}.`);
  await expectExpandedProject(window, fixture.second);
  await expect(alert).toHaveCount(0);
  await expect(addProject).toBeFocused();
  await expect(secondProject).toHaveCount(1);
  await expect(editor).toHaveAttribute("aria-selected", "true");
  const finalState = await window.evaluate(() => window.foina.getState());
  assert.equal(finalState.recentWorkspaces.length, 2);
  assert.deepEqual(finalState.openWorkspaces.map(({ path }) => path), [fixture.first, fixture.second]);

  await firstProject.press("Enter");
  await expect(firstProject).toHaveAttribute("aria-expanded", "false");
  await expect(editor).toHaveAttribute("aria-selected", "true");
  await expect(secondProject).toHaveAttribute("data-open", "true");
  await expect(secondProject).not.toHaveAttribute("aria-current");

  await firstProject.press("Enter");
  await expectExpandedProject(window, fixture.first);
  await expect(editor).toHaveAttribute("aria-selected", "true");
  await sessionButton(window, secondSession.title).press("Enter");
  await expect(chat).toHaveAttribute("aria-selected", "true");
  await expect(window.getByRole("heading", { name: secondSession.title, exact: true })).toBeVisible();
});

test("restores saved projects, language, and theme behind an isolated preload", async (t) => {
  const fixture = await createFixture(t);
  const session = await fixture.runtime.client.createSession(fixture.second, "Restored project session");
  const saved = [fixture.first, fixture.second].map((path, index) => ({
    id: `saved-${index + 1}`,
    name: basename(path),
    path,
  }));
  await writeFile(fixture.preferencesFile, JSON.stringify({
    version: 1,
    languagePreference: "system",
    recentWorkspaces: saved,
  }));
  const { app, window } = await fixture.launch();

  const preferences = await app.evaluate(({ BrowserWindow }) => {
    const { contextIsolation, nodeIntegration, sandbox } =
      BrowserWindow.getAllWindows()[0].webContents.getLastWebPreferences();
    return { contextIsolation, nodeIntegration, sandbox };
  });
  assert.deepEqual(preferences, { contextIsolation: true, nodeIntegration: false, sandbox: true });

  const exposed = await window.evaluate(() => ({
    require: typeof window.require,
    members: Object.keys(window.foina).sort(),
  }));
  assert.deepEqual(exposed, {
    require: "undefined",
    members: [
      "agentOutput", "agentSkills", "answerAgentApproval", "answerAgentQuestion", "cancelRun", "copySessionId", "exportConversation", "getState", "listSessions",
      "modelCommand", "onConversation", "openSession", "openWorkspace", "pickWorkspace",
      "platform", "setLanguagePreference", "setSessionModel", "setThemePreference",
      "startObservation", "stopObservation", "submitPrompt",
    ],
  });

  const legacyState = await window.evaluate(() => window.foina.getState());
  assert.deepEqual(legacyState.recentWorkspaces, saved);
  assert.deepEqual(legacyState.openWorkspaces, []);
  assert.equal(legacyState.themePreference, "system");
  assert.equal(legacyState.storageError, null);
  await expectTheme(app, window, "system");

  await projectButton(window, fixture.first).click();
  await expectExpandedProject(window, fixture.first);
  await projectButton(window, fixture.second).click();
  await expectExpandedProject(window, fixture.second);
  await sessionButton(window, session.title).click();

  const editor = window.getByTestId("tab-editor");
  await editor.click();
  await expect(editor).toHaveAttribute("aria-selected", "true");
  const openSettings = window.getByTestId("settings-open");
  await openSettings.press("Enter");
  const settingsSidebar = window.getByTestId("settings-sidebar");
  const page = window.getByTestId("settings-page");
  const back = settingsSidebar.getByTestId("settings-back");
  await expect(settingsSidebar.getByRole("button")).toHaveCount(3);
  await expect(back).toBeFocused();
  await expect(page).toBeVisible();
  await expect(page.getByTestId("settings-back")).toHaveCount(0);
  await expect(window.getByTestId("project-row")).toHaveCount(0);
  await expect(window.getByTestId("sidebar-open")).toHaveCount(0);
  await expect(openSettings).toHaveCount(0);
  await expect(window.getByRole("tablist")).toHaveCount(0);
  const sidebarContent = await settingsSidebar.evaluate((sidebar) => {
    const { paddingLeft, paddingRight, paddingTop } = getComputedStyle(sidebar);
    return {
      top: sidebar.getBoundingClientRect().top + Number.parseFloat(paddingTop),
      width: sidebar.clientWidth - Number.parseFloat(paddingLeft) - Number.parseFloat(paddingRight),
    };
  });
  const backBounds = await back.boundingBox();
  assert(backBounds && Math.abs(backBounds.width - sidebarContent.width) < 1, "Back fills the sidebar width");
  assert(Math.abs(backBounds.y - sidebarContent.top) < 1, "Back is at the top of the sidebar");

  const language = window.getByTestId("settings-language");
  const theme = window.getByTestId("settings-theme");
  const general = window.getByTestId("settings-general");
  const modelProviders = window.getByTestId("settings-model-providers");
  await expect(general).toHaveAttribute("aria-current", "page");
  await expect(window.getByTestId("model-settings")).toBeHidden();
  await modelProviders.press("Enter");
  await expect(modelProviders).toHaveAttribute("aria-current", "page");
  await expect(general).not.toHaveAttribute("aria-current", "page");
  await expect(language).toBeHidden();
  await expect(window.getByTestId("model-settings")).toBeVisible();
  await general.press("Enter");
  await selectSetting(window, "language", "English");
  await expect(language).toHaveAccessibleName(/Language/);
  await expect(theme).toHaveAccessibleName(/Theme/);
  await expect(theme).toContainText("Follow system");
  await selectSetting(window, "theme", "Dark");
  await expectTheme(app, window, "dark");
  await expect(back).toHaveAccessibleName("Back to app");
  await back.press("Enter");
  await expect(openSettings).toBeFocused();
  await expect(settingsSidebar).toHaveCount(0);
  await expectExpandedProject(window, fixture.second);
  await expect(projectButton(window, fixture.first)).toHaveAttribute("data-open", "true");
  await expect(editor).toHaveAttribute("aria-selected", "true");

  await respondToPicker(app, window.getByTestId("sidebar-open"), fixture.missing);
  const englishToast = window.getByTestId("toast-region").getByTestId("folder-error");
  await expect(englishToast.getByRole("alert")).toContainText("Cannot open folder");
  await expect(englishToast.getByRole("alert")).toContainText("The folder may have been moved or deleted.");
  await expect(englishToast.getByTestId("retry-picker")).toHaveAccessibleName("Try again");
  const dismissEnglish = englishToast.getByTestId("dismiss-toast");
  await expect(dismissEnglish).toHaveAccessibleName("Dismiss notification");
  await expect(dismissEnglish).not.toHaveAttribute("aria-label");
  await dismissEnglish.press("Enter");
  await expect(englishToast).toHaveCount(0);
  await expect(window.getByTestId("sidebar-open")).toBeFocused();

  await openSettings.click();
  await selectSetting(window, "language", "简体中文");
  await expect(language).toHaveAccessibleName(/语言/);
  await expect(theme).toHaveAccessibleName(/主题/);
  await expect(theme).toContainText("深色");
  await expect(back).toHaveAccessibleName("返回应用");
  await expect(general).toHaveAccessibleName("常规");
  await expect(modelProviders).toHaveAccessibleName("模型供应商");
  await fixture.close();

  const restarted = await fixture.launch();
  const firstProject = projectButton(restarted.window, fixture.first);
  const secondProject = projectButton(restarted.window, fixture.second);
  await expect(firstProject).toBeVisible();
  await expect(secondProject).toBeVisible();
  await expect(firstProject).not.toHaveAttribute("data-open");
  await expect(secondProject).not.toHaveAttribute("data-open");
  await expect(restarted.window.getByTestId("tab-chat")).toHaveCount(0);
  const restoredState = await restarted.window.evaluate(() => window.foina.getState());
  assert.equal(restoredState.activeWorkspace, null);
  assert.deepEqual(restoredState.openWorkspaces, []);
  assert.equal(restoredState.themePreference, "dark");
  await expectTheme(restarted.app, restarted.window, "dark");
  assert.deepEqual(restoredState.recentWorkspaces.map(({ path }) => path), [
    fixture.first,
    fixture.second,
  ]);

  await respondToPicker(restarted.app, restarted.window.getByTestId("sidebar-open"), fixture.missing);
  const chineseToast = restarted.window.getByTestId("toast-region").getByTestId("folder-error");
  await expect(chineseToast.getByRole("alert")).toContainText("无法打开文件夹");
  await expect(chineseToast.getByRole("alert")).toContainText("文件夹可能已被移动或删除。");
  await expect(chineseToast.getByTestId("retry-picker")).toHaveAccessibleName("重试");
  const dismissChinese = chineseToast.getByTestId("dismiss-toast");
  await expect(dismissChinese).toHaveAccessibleName("关闭通知");
  await dismissChinese.press("Enter");
  await expect(chineseToast).toHaveCount(0);
  await expect(restarted.window.getByTestId("sidebar-open")).toBeFocused();

  const settings = restarted.window.getByTestId("settings-open");
  await expect(settings).toHaveAccessibleName("设置");
  await settings.click();
  const restoredBack = restarted.window.getByTestId("settings-sidebar").getByTestId("settings-back");
  await expect(restoredBack).toHaveAccessibleName("返回应用");
  const restoredLanguage = restarted.window.getByTestId("settings-language");
  await expect(restoredLanguage).toContainText("简体中文");
  const restoredTheme = restarted.window.getByTestId("settings-theme");
  await expect(restoredTheme).toHaveAccessibleName(/主题/);
  await expect(restoredTheme).toContainText("深色");
  await selectSetting(restarted.window, "theme", "浅色");
  await expectTheme(restarted.app, restarted.window, "light");
  await selectSetting(restarted.window, "theme", "跟随系统");
  await expectTheme(restarted.app, restarted.window, "system");

  await selectSetting(restarted.window, "language", "English");
  await expect(restoredLanguage).toHaveAccessibleName(/Language/);
  await expect(restoredBack).toHaveAccessibleName("Back to app");
  await restoredBack.press("Enter");
  await expect(settings).toBeFocused();
  await firstProject.press("Enter");
  await expectExpandedProject(restarted.window, fixture.first);
  await expect(firstProject).toHaveAttribute("data-open", "true");
  await expect(secondProject).not.toHaveAttribute("data-open");
});

test("selects project Sessions and reconnects to them from a new desktop window", { timeout: 45_000 }, async (t) => {
  const fixture = await createFixture(t);
  const { observer } = fixture.runtime;
  await writeFile(fixture.preferencesFile, JSON.stringify({
    version: 1,
    languagePreference: "en",
    recentWorkspaces: [fixture.first, fixture.second].map((path, index) => ({
      id: `saved-${index + 1}`,
      name: basename(path),
      path,
    })),
  }));
  const { app, window } = await fixture.launch();
  const addProject = window.getByTestId("sidebar-open");
  const firstProject = projectButton(window, fixture.first);
  const secondProject = projectButton(window, fixture.second);
  const firstBranch = window.getByRole("group", { name: `Chats in ${basename(fixture.first)}`, exact: true });
  const secondBranch = window.getByRole("group", { name: `Chats in ${basename(fixture.second)}`, exact: true });
  await assert.rejects(observer.connect(), { code: "unavailable" });
  await expectSidebarRowGap(firstProject, secondProject);

  await respondToPicker(app, addProject, fixture.first);
  const emptyAction = firstProject.locator("..").getByTestId("new-session");
  await expect(emptyAction).toBeEnabled();
  await expect(addProject).toHaveAccessibleName("Add project");
  await expect(emptyAction).toHaveAccessibleName("New chat");
  await expect(addProject).not.toHaveAttribute("aria-label");
  await expect(emptyAction).not.toHaveAttribute("aria-label");
  await expect(firstProject.locator("svg")).toHaveCount(1);
  await expect(emptyAction.locator("svg")).toHaveCount(1);

  const addBounds = await addProject.boundingBox();
  const newBounds = await emptyAction.boundingBox();
  const projectBounds = await firstProject.boundingBox();
  assert(addBounds && newBounds && projectBounds);
  assert(Math.abs(addBounds.x - newBounds.x) < 1, "The add and new actions share a column");
  assert.equal(newBounds.width, addBounds.width);
  assert.equal(newBounds.height, addBounds.height);
  assert(Math.abs(newBounds.y + newBounds.height / 2 - projectBounds.y - projectBounds.height / 2) < 1,
    "The new action is centered on the project row");

  await firstProject.hover();
  const hoverRow = firstProject.locator("..");
  await expect(hoverRow).not.toHaveCSS("background-color", "rgba(0, 0, 0, 0)");
  const hoverColor = await hoverRow.evaluate((row) => getComputedStyle(row).backgroundColor);
  await emptyAction.hover();
  await expect(hoverRow).toHaveCSS("background-color", hoverColor);
  const { right, left, gutterStart, gutterEnd } = await hoverRow.evaluate((row) => {
    const bounds = row.getBoundingClientRect();
    const rail = row.closest("aside").getBoundingClientRect();
    return {
      left: bounds.left,
      right: bounds.right,
      gutterStart: bounds.left - rail.left,
      gutterEnd: rail.right - bounds.right,
    };
  });
  assert(newBounds.x >= left && newBounds.x + newBounds.width <= right,
    "The new action stays inside the project hover background");
  assert(gutterStart > 0 && Math.abs(gutterStart - gutterEnd) < 1,
    "The project hover background has equal sidebar gutters");
  await window.getByRole("main").hover();

  await firstProject.press("Tab");
  await expect(emptyAction.and(window.locator(":focus-visible"))).toBeFocused();
  await expect(window.getByRole("tooltip").filter({ hasText: "New chat" })).toBeVisible();
  await expect.poll(async () => {
    try {
      return await observer.listSessions(fixture.first);
    } catch (error) {
      if (error.code !== "unavailable") throw error;
      return null;
    }
  }, { timeout: 12_000 }).toEqual([]);
  await expectSidebarRowGap(firstProject, secondProject);
  const identity = await observer.connect();

  await emptyAction.press("Enter");
  await expect(window.getByTestId("session-draft")).toBeVisible();
  await expect(window.getByTestId("session-id")).toHaveCount(0);
  await expect(firstBranch.getByTestId("session-row")).toHaveCount(0);
  assert.deepEqual(await observer.listSessions(fixture.first), []);

  // The first prompt materializes a draft in #4. Seed saved Sessions through the shared interface.
  const alpha = await observer.createSession(fixture.first, "Session alpha");
  const beta = await observer.createSession(fixture.first, "Session beta");
  const other = await observer.createSession(fixture.second, "Other project session");
  await firstProject.press("Enter");
  await expect(firstProject).toHaveAttribute("aria-expanded", "false");
  await expect(firstProject.locator("svg")).toHaveCount(1);
  await firstProject.hover();
  await expect(emptyAction).toHaveCSS("opacity", "1");
  await firstProject.press("Enter");
  await expect(firstBranch.getByTestId("session-row")).toHaveCount(2);
  await expect(window.getByTestId("session-draft")).toBeVisible();

  const alphaRow = sessionButton(window, alpha.title);
  const betaRow = sessionButton(window, beta.title);
  const alphaHeading = window.getByRole("heading", { name: alpha.title, exact: true });
  const betaHeading = window.getByRole("heading", { name: beta.title, exact: true });
  await expectSidebarRowGap(firstProject, betaRow);
  await expectSidebarRowGap(betaRow, alphaRow);
  await expectSidebarRowGap(alphaRow, secondProject);
  await expect(alphaRow.locator("svg")).toHaveCount(0);
  const chatBounds = await alphaRow.boundingBox();
  const projectHoverBounds = await hoverRow.boundingBox();
  assert(Math.abs(chatBounds.width - projectHoverBounds.width) < 1);
  assert(Math.abs(chatBounds.height - projectHoverBounds.height) < 1);
  const regularWeight = await alphaRow.evaluate((button) => getComputedStyle(button).fontWeight);
  await alphaRow.press("Enter");
  await expect(alphaRow).toHaveAttribute("aria-current", "true");
  await expect(alphaRow).toHaveCSS("font-weight", regularWeight);
  await expect(betaRow).not.toHaveAttribute("aria-current");
  await expect(alphaHeading).toBeVisible();
  await betaRow.press("Enter");
  await expect(betaRow).toHaveAttribute("aria-current", "true");
  await expect(alphaRow).not.toHaveAttribute("aria-current");
  await expect(betaHeading).toBeVisible();

  await app.evaluate(({ clipboard }) => {
    clipboard.writeText = (text) => { globalThis.foinaTestClipboardText = text; };
  });
  await expect(window.getByRole("button", { name: "Copy session ID", exact: true })).toHaveCount(0);
  await window.getByRole("button", { name: "Session details", exact: true }).press("Enter");
  const details = window.getByRole("dialog", { name: "Session details" });
  await expect(details.getByTestId("session-id")).toHaveText(beta.id);
  await details.getByRole("button", { name: "Copy session ID", exact: true }).press("Enter");
  await expect(details.getByRole("status")).toHaveText("Copied");
  await expect.poll(() => app.evaluate(() => globalThis.foinaTestClipboardText)).toBe(beta.id);
  await window.keyboard.press("Escape");
  await expect(details).toBeHidden();

  await respondToPicker(app, addProject, fixture.second);
  await expect(secondBranch.getByTestId("session-row")).toHaveCount(1);
  await expect(firstBranch.getByTestId("session-row")).toHaveCount(2);
  await expect(betaHeading).toBeVisible();
  const otherRow = sessionButton(window, other.title);
  await otherRow.press("Enter");
  await expect(otherRow).toHaveAttribute("aria-current", "true");
  await expect(betaRow).not.toHaveAttribute("aria-current");
  await expect(window.getByRole("heading", { name: other.title, exact: true })).toBeVisible();
  await expect(secondBranch.getByTestId("session-row")).toHaveAccessibleName(other.title);

  const firstWorkspaceId = await window.evaluate(async (path) => {
    const state = await window.foina.getState();
    return state.openWorkspaces.find((workspace) => workspace.path === path)?.id;
  }, fixture.first);
  assert(firstWorkspaceId);
  await assert.rejects(
    window.evaluate(([workspaceId, id]) => window.foina.copySessionId(workspaceId, id), [firstWorkspaceId, other.id]),
    /SESSION_NOT_FOUND_IN_WORKSPACE/,
  );
  assert.equal(await app.evaluate(() => globalThis.foinaTestClipboardText), beta.id);

  await alphaRow.press("Enter");
  await expect(alphaRow).toHaveAttribute("aria-current", "true");
  await expect(alphaHeading).toBeVisible();
  await firstProject.press("Enter");
  await expect(firstBranch).toHaveCount(0);
  await expect(alphaHeading).toBeVisible();
  await fixture.close();

  assert.deepEqual(await observer.connect(), identity);
  const reopened = (await fixture.launch()).window;
  await expect(reopened.getByTestId("session-row")).toHaveCount(0);
  await expect(reopened.getByTestId("tab-chat")).toHaveCount(0);
  const reopenedProject = projectButton(reopened, fixture.first);
  await expect(reopenedProject).toHaveAttribute("aria-expanded", "false");
  await reopenedProject.hover();
  const reopenedNewSession = reopenedProject.locator("..").getByTestId("new-session");
  await reopenedNewSession.click();
  await expect(reopened.getByTestId("session-draft")).toBeVisible();
  await expect(reopenedProject).toHaveAttribute("aria-expanded", "false");
  await expect(reopened.getByTestId("session-row")).toHaveCount(0);
  const restoredSessions = await observer.listSessions(fixture.first);
  assert.deepEqual(new Set(restoredSessions.map(({ id }) => id)), new Set([alpha.id, beta.id]));

  await reopenedProject.press("Enter");

  const reopenedAlpha = sessionButton(reopened, alpha.title);
  await expect(reopenedAlpha).toHaveCount(1);
  await expect(reopenedAlpha).not.toHaveAttribute("aria-current");
  await reopenedAlpha.press("Enter");
  await expect(reopenedAlpha).toHaveAttribute("aria-current", "true");
  await expect(reopened.getByRole("heading", { name: alpha.title, exact: true })).toBeVisible();
  assert.deepEqual(await observer.connect(), identity);
  assert.equal((await observer.listSessions(fixture.first)).filter(({ id }) => id === alpha.id).length, 1);
});

test("keeps a malformed preferences file intact while work continues in memory", async (t) => {
  const fixture = await createFixture(t);
  const brokenPreferences = '{"languagePreference":';
  await writeFile(fixture.preferencesFile, brokenPreferences);
  const { app, window } = await fixture.launch();

  const warning = window.getByTestId("toast-region").getByRole("status");
  await expect(warning).toBeVisible();
  const initialState = await window.evaluate(() => window.foina.getState());
  assert.equal(initialState.storageError, "read");

  await respondToPicker(app, window.getByTestId("sidebar-open"), fixture.first);
  await expectExpandedProject(window, fixture.first);
  await window.getByTestId("settings-open").click();
  await selectSetting(window, "language", "English");
  await expect(warning).toBeVisible();
  await window.getByTestId("toast-region").getByTestId("dismiss-toast").press("Enter");
  await expect(warning).toHaveCount(0);
  await expect(window.getByTestId("settings-back")).toBeFocused();

  const state = await window.evaluate(() => window.foina.getState());
  assert.equal(state.activeWorkspace?.path, fixture.first);
  assert.equal(state.languagePreference, "en");
  assert.equal(state.storageError, "read");
  assert.equal(await readFile(fixture.preferencesFile, "utf8"), brokenPreferences);
});
