# Foina

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="apps/desktop/resources/foina-dark.svg">
  <img src="apps/desktop/resources/foina.png" width="64" height="64" alt="Foina leaping stone marten">
</picture>

Foina is an independent agent harness for developers, named after the stone marten (*Martes foina*). Start a conversation in the desktop app or terminal and continue it in either one, even while a reply is streaming.

## Run the desktop app

Install [Node.js](https://nodejs.org/) 22.19 or later and [Bun](https://bun.sh/) 1.4.5 or later, then run these commands from the repository root.

```sh
bun install --frozen-lockfile
bun run setup:desktop
bun run dev
```

`bun run setup:desktop` downloads the Electron binary. The app connects to the local Foina Runtime when you open your first project. Browsing saved chats requires no model credentials.

Choose **Add project** in the sidebar and pick a folder. Select a project to browse its chats, or choose **New chat** beside the project name. The first message saves the chat and starts generating a reply and title. Use **Stop** to end the current reply and keep the text already shown.

On your next launch, expand a saved project and select a chat to reopen it with its history and model selection. New chats start with the most recently used model. You can change the model before sending your next message. A later request can include earlier messages and recorded tool results in its context, including when you switch providers.

### Work with the agent

Foina reads, lists, searches, and edits within the Git project automatically. When there is no Git repository, the folder you opened defines the project. Relative paths start from that folder. An absolute path can reach other parts of the repository. Native reads, listing, and search also run automatically under `~/.agents` and `~/.foina`. Other external access, access to private Runtime data, and all shell commands require approval. Review the target or command in the chat and choose **Approve once** or **Deny**.

The agent can find paths by glob and search file contents by literal text or regular expression. For example, in this repository, ask it to find `**/*.test.ts` under `packages/runtime/tests` and show lines matching `^test\(`. These searches include hidden files and normally follow `.gitignore`. You can ask to include ignored files. To edit part of a file, the agent supplies the exact text to replace and its replacement. Foina checks that the original text occurs exactly once and rejects the edit if it detects a change to the file.

When the agent needs your input, it can pause the Run and show up to four questions together. Choose an option, write your own answer, or select **Skip** for each question. Some questions allow multiple choices. Choose **Submit answers** to continue the same Run. Answers grant no tool permissions.

Before finishing, Foina asks the selected model to review the response and available evidence. The review can request more work, confirm completion, or confirm that the agent still needs your input. If the Run ends with a request for input, reply in the same chat to continue in a new Run.

On Windows, a command runs in PowerShell. On macOS and Linux, it runs in the system `sh`. Approved commands run noninteractively with your operating system account's file and network access. **Stop** cancels the current Run and stops a running command. Force-killing the Runtime or explicitly detaching a process from the shell can leave an already running process alive. The chat retains completed results and can expand captured output and provider-supplied thinking summaries. Reopening the app shows saved activity without executing it again.

Foina loads project instructions from the Git root to the folder you opened. In each directory it uses the first available instruction file in the order `AGENTS.override.md`, `AGENTS.md`, `CLAUDE.md`. Instructions closer to the folder take precedence. At the start of each Run, Foina sends the applicable instructions to the selected model along with information about the workspace and available tools.

Use the skills control in the composer or type `$skill-name` to start a request with an installed [Agent Skill](https://agentskills.io/specification). Foina discovers personal skills in `~/.agents/skills` and project skills in `.agents/skills` along the same path as project instructions. Project skills take precedence over personal skills with the same name. The model can load an available skill as needed. Its tool calls follow the same Runtime permissions as other calls.

### Connect a model

Open **Settings** and go to **Model Providers**. Choose **Sign in with ChatGPT** to connect an account, grant access to plan usage in your browser, and load the models available to that account. Or select **Add provider** and enter the provider's name, API base URL, protocol, and API key if required. Foina supports OpenAI Chat Completions, OpenAI Responses, Anthropic Messages, and Google Gemini. Use HTTPS for remote providers. A local loopback server can use HTTP.

Add the model IDs you want to use, or select **Fetch model list** when the server supports discovery. On a provider or signed-in account, expand **Connection check** and choose **Check connection** to make a short test request. The check can use provider or subscription quota. Open a chat and select a model beside the send button to start chatting.

## Run the CLI

The CLI uses the models you configure in [desktop settings](#connect-a-model). It starts the local Runtime when needed, so you can leave the desktop app closed.

With Node.js and Bun installed, run these commands from the repository root.

```sh
bun install --frozen-lockfile
bun run cli
```

Foina opens a full-screen chat in your terminal. The first message saves the Session. When you exit, Foina restores the terminal screen and any active Run continues.

Use `list` to see saved Sessions or `join` to choose one. Both commands use the current directory by default. To find a desktop Session, set `--workspace` to the exact folder you opened in the app, even if it's a subfolder of a Git repository.

```sh
bun run cli list
bun run cli join
bun run cli --workspace ./apps/desktop list
```

To open a Session directly, run `bun run cli join <session-id>` with its full ID. You can copy the ID from **Session details** beside the desktop chat title. The panel also shows each Run ID and its status.

When you join, the CLI shows the saved conversation and follows the active Run. To see a new CLI Session in an expanded desktop project, collapse and reopen the project.

For repeated launches, build once with `bun run build:cli` and run `node apps/cli/out/foina.mjs` with the same arguments. The CLI package exposes this entry point as `foina`.

| Action | Keys or command |
| --- | --- |
| Send a message or insert a newline | Enter or Ctrl+J |
| Recall a previous message | Up or Down in the editor |
| Scroll through the conversation | Page Up or Page Down |
| Jump to the start or end of the conversation | Ctrl+Home or Ctrl+End |
| Start a draft or switch Sessions | `/new`, `/join`, or `/join <session-id>` |
| Choose the model for the next Run | `/model` |
| Review an Approval or a Question | Up and Down to move, Enter to choose, Space to toggle multiple choices |
| Close a menu or return to a pending request | Esc or Tab |
| Stop the active Run from either client | Esc outside a menu or `/cancel` |
| Inspect a saved tool result | `/output <activity-id>` |
| Leave the Run active and disconnect | `/exit` or Ctrl+C with an empty editor |

If you join while a tool is waiting for Approval, check the request ID, workspace, action and target against the desktop card. Use Page Up to review long paths, commands or file changes. Choose **Approve once** or **Deny** in either client. The first valid decision applies to that call alone.

Both clients show the decision, the tool result and the model's reply in the same Run. If your decision arrives too late, check the original tool entry to see what happened. For example, a read can be approved and still fail if the file is missing.

For Questions, you can write an answer, choose options or skip each question, then review and submit the batch. If a request arrives while you type, press Tab to respond without losing your draft.

If the desktop and CLI send messages to the same idle Session at once, only one enters the conversation. The other client shows the active Run ID and follows the reply. The desktop and interactive CLI keep your unsent message in the editor and remind you when you can send it. Foina never sends it automatically. If you already started typing another message in the CLI, press Up at the start of the first line to recall the unsent one.

With redirected input or output, the CLI reads one message or command per line and streams plain text. Use `/model` to list choices and `/model 1` to select the first. For `/approve <activity-id>` or `/deny <activity-id>`, use the request ID shown on the pending Approval. For a batch of two questions, `/answer <activity-id> [{"selected":[0]},{"skipped":true}]` chooses the first option and skips the second. Use `//` to start a message with a literal slash.

At the end of input, the CLI normally follows the Run until it finishes or needs another decision. If the Session was busy when you sent a message, the CLI prints the active Run ID immediately and exits with code `1` at the end of input without waiting for that Run. Keep input open to follow the reply, or rejoin with `bun run cli join <session-id>`. An explicit `/exit` disconnects with code `0`.

## Local data

The Runtime stores credentials separately from the Session database and restricts access to the current OS user. Foina reads custom provider definitions from `~/.foina/providers.json`.

| Platform | Runtime directory |
| --- | --- |
| Windows | `%LOCALAPPDATA%\foina` |
| macOS | `~/Library/Application Support/Foina/runtime` |
| Linux | `${XDG_DATA_HOME:-~/.local/share}/foina/runtime` |

Reopening a chat while the Runtime is still running restores pending questions and approvals. Stopping the Run or restarting the Runtime expires pending requests. Submitted answers remain in the chat.

## Verify both clients

After desktop setup, run these checks from the repository root. A real CLI process and Electron window share an isolated Runtime. A local test server pauses replies so the tests can submit competing messages, reconnect during streaming and race cancellation against completion. The tests also cover questions, approvals and follow-ups without live model credentials.

```sh
bun run typecheck
bun run test
```

For just the build step, run `bun run build`. To try the native folder picker, launch the built app with `bun run start`.

## Architecture

Both clients use the [same application interface](packages/runtime/src/client.ts) and build the [same Runtime entry point](packages/runtime/src/worker.ts). The Runtime owns Session storage, drives the [agent loop](packages/runtime/src/run-service.ts) and uses a Foina adapter backed by Pi's `pi-ai` for model access. The CLI uses `pi-tui` for terminal interaction. After changing the loop, rebuild both clients and restart the existing Runtime to load the new code. See [how the clients share a Session](docs/adr/0006-share-session-execution-and-observation-across-clients.md).

[Local Runtime and Session storage](docs/adr/0001-local-runtime-and-session-storage.md) · [Conversation and Run persistence](docs/adr/0002-persist-conversations-in-sqlite.md) · [Agent tool execution](docs/adr/0003-own-agent-tool-execution-in-the-runtime.md) · [Run review and project scope](docs/adr/0004-review-run-completion-and-use-project-scope.md) · [File tools and questions during a Run](docs/adr/0005-extend-file-tools-and-ask-questions-during-a-run.md) · [Pi upstream](https://github.com/earendil-works/pi)

## Contributing

Use [GitHub Issues](https://github.com/zhoux77899/foina/issues) to see what's planned, report a bug, or propose a change.

Read [CONTRIBUTING.md](CONTRIBUTING.md) for the contribution workflow and commit rules. See [AGENTS.md](AGENTS.md) for instructions for coding agents.

## License

Foina uses the [MIT License](LICENSE).
