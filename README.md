# Foina

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="apps/desktop/resources/foina-dark.svg">
  <img src="apps/desktop/resources/foina.png" width="64" height="64" alt="Foina leaping stone marten">
</picture>

Foina is an independent agent harness for developers, named after the stone marten (*Martes foina*). Open a local workspace in the desktop app and work with a model in a Session.

## Run the desktop app

Install [Node.js](https://nodejs.org/) 22.19 or later and [Bun](https://bun.sh/) 1.4.5 or later, then run these commands from the repository root.

```sh
bun install --frozen-lockfile
bun run setup:desktop
bun run dev
```

`bun run setup:desktop` downloads the Electron binary. The app connects to the local Foina Runtime when you open your first project. Browsing Sessions requires no model credentials.

Choose **Add project** in the sidebar and pick a folder. Select a project to browse its Sessions, or choose **New session** beside the project name. The first message saves the draft and starts the reply and title generation. Use **Stop** to keep the visible reply and end the current Run. Select **Export JSONL** to save the conversation to a file.

On your next launch, expand a saved project and select a Session to reopen it with its history and model selection. New Sessions start with the most recently used model. You can change the model before the next send. On a provider change the selected provider receives the completed conversation as context for that request.

### Connect a model

Open **Settings** and go to **Models**. Choose **Sign in with ChatGPT** to connect an account, grant access to plan usage in your browser, and load the models available to that account. Or select **Add provider** and enter the provider's name, API base URL, protocol, and API key if required. Foina supports OpenAI Chat Completions, OpenAI Responses, Anthropic Messages, and Google Gemini. Use HTTPS for remote providers. A local loopback server can use HTTP.

Add the model IDs you want to use, or select **Fetch model list** when the server supports discovery. Select a model and choose **Check connection** to make a short test request. Then open a Session, check the model below the input, send a message, and ask a follow-up that refers to the reply. The connection check can use provider or subscription quota.

### Local data

On Windows the Runtime stores its database and protected credentials in `%LOCALAPPDATA%\foina`. On macOS the directory is `~/Library/Application Support/Foina/runtime`. On Linux it is `${XDG_DATA_HOME:-~/.local/share}/foina/runtime`. Custom provider definitions are in `~/.foina/providers.json`. Credentials are saved separately in the Runtime directory with access limited to the current OS user.

On Windows, the first launch after upgrade copies the existing Session database from `%LOCALAPPDATA%\Foina Runtime` to the new location. If the older Runtime is still running, use the Command line column in Task Manager's Details view to find the process whose `runtime.js --directory` argument points to the old directory. Stop that process, then retry. The older database remains available as a backup.

## Verify the desktop app

After setup, run these checks from the repository root. The tests exercise isolated Runtime directories and real Electron windows. A local test server pauses model replies to check streaming, cancellation, and follow-ups without network credentials.

```sh
bun run typecheck
bun run test
```

For just the build step, run `bun run build`. To try the native folder picker, launch the built app with `bun run start`.

## Architecture

The local Foina Runtime owns Session storage and stays running after the desktop closes. The desktop and planned CLI use the same Foina application interface for Sessions and Runs. The Runtime drives the agent loop and uses a Foina adapter backed by Pi's `pi-ai` for model access. [Local Runtime and Session storage](docs/adr/0001-local-runtime-and-session-storage.md) · [Conversation and Run persistence](docs/adr/0002-persist-conversations-in-sqlite.md) · [Pi upstream](https://github.com/earendil-works/pi)

## Contributing

Use [GitHub Issues](https://github.com/zhoux77899/foina/issues) to see what's planned, report a bug, or propose a change.

Read [CONTRIBUTING.md](CONTRIBUTING.md) for the contribution workflow and commit rules. See [AGENTS.md](AGENTS.md) for instructions for coding agents.

## License

Foina uses the [MIT License](LICENSE).
