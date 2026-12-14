# Foina

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="apps/desktop/resources/foina-dark.svg">
  <img src="apps/desktop/resources/foina.png" width="64" height="64" alt="Foina leaping stone marten">
</picture>

Foina is an independent agent harness for developers, named after the stone marten (*Martes foina*). Open a local workspace in the desktop app and chat with an agent.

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

### Local data

On Windows the Runtime stores its database and protected credentials in `%LOCALAPPDATA%\foina`. On macOS the directory is `~/Library/Application Support/Foina/runtime`. On Linux it is `${XDG_DATA_HOME:-~/.local/share}/foina/runtime`. Custom provider definitions are in `~/.foina/providers.json`. Credentials are saved separately in the Runtime directory with access limited to the current OS user.

On Windows, the first launch after upgrade copies the existing Session database from `%LOCALAPPDATA%\Foina Runtime` to the new location. If the older Runtime is still running, use the Command line column in Task Manager's Details view to find the process whose `runtime.js --directory` argument points to the old directory. Stop that process, then retry. The older database remains available as a backup.

Reopening a chat while the Runtime is still running restores pending questions and approvals. Stopping the Run or restarting the Runtime expires pending requests. Submitted answers remain in the chat.

If the app reports an earlier Runtime is still running after upgrading, stop the process with the `runtime.js --directory` argument for your current Runtime directory and retry. The new Runtime opens the existing Session database.

## Verify the desktop app

After setup, run these checks from the repository root. The tests exercise isolated Runtime directories and real Electron windows. A local test server pauses model replies to check streaming, cancellation, and follow-ups without network credentials.

```sh
bun run typecheck
bun run test
```

For just the build step, run `bun run build`. To try the native folder picker, launch the built app with `bun run start`.

## Architecture

The local Foina Runtime owns Session storage and stays running after the desktop closes. The desktop and planned CLI use the same Foina application interface for Sessions and Runs. The Runtime drives the agent loop and uses a Foina adapter backed by Pi's `pi-ai` for model access. [Local Runtime and Session storage](docs/adr/0001-local-runtime-and-session-storage.md) · [Conversation and Run persistence](docs/adr/0002-persist-conversations-in-sqlite.md) · [Agent tool execution](docs/adr/0003-own-agent-tool-execution-in-the-runtime.md) · [Run review and project scope](docs/adr/0004-review-run-completion-and-use-project-scope.md) · [File tools and questions during a Run](docs/adr/0005-extend-file-tools-and-ask-questions-during-a-run.md) · [Pi upstream](https://github.com/earendil-works/pi)

## Contributing

Use [GitHub Issues](https://github.com/zhoux77899/foina/issues) to see what's planned, report a bug, or propose a change.

Read [CONTRIBUTING.md](CONTRIBUTING.md) for the contribution workflow and commit rules. See [AGENTS.md](AGENTS.md) for instructions for coding agents.

## License

Foina uses the [MIT License](LICENSE).
