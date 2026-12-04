# Foina

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="apps/desktop/resources/foina-dark.svg">
  <img src="apps/desktop/resources/foina.png" width="64" height="64" alt="Foina leaping stone marten">
</picture>

Foina is an independent agent harness for developers, named after the stone marten (*Martes foina*). Its desktop app opens local workspaces and lets you browse their Sessions.

## Run the desktop app

Install [Node.js](https://nodejs.org/) 22.12 or later and [Bun](https://bun.sh/) 1.4.5 or later, then run these commands from the repository root.

```sh
bun install --frozen-lockfile
bun run setup:desktop
bun run dev
```

`bun run setup:desktop` downloads the Electron binary. The app connects to the local Foina Runtime when you open your first project. Browsing Sessions requires no model credentials.

Choose **Add project** in the sidebar and pick a folder. Select a project name to expand or collapse its Sessions. You can expand several projects at once. Select an existing Session to open it, then use **Copy session ID** to copy its full ID. Use the **New session** plus button beside a project name to open a blank draft. Sending from a draft will be available in a later release. Hover over a project name or focus it with the keyboard to see its full path.

On your next launch, expand a saved project and select a Session to reopen it. Open **Settings** from the sidebar to set the theme and display language. Both preferences carry over when you restart.

## Verify the desktop app

After setup, run these checks from the repository root. The tests use isolated Runtime directories, exercise independent Runtime clients, and launch Electron with a temporary profile and simulated folder choices. They run offline and need no model.

```sh
bun run typecheck
bun run test
```

For just the build step, run `bun run build`. To try the native folder picker, launch the built app with `bun run start`.

## Architecture

The local Foina Runtime owns Session storage and stays running after the desktop closes. The desktop and planned CLI use the same Foina application interface for Session operations. The Runtime will also run the agent loop, authorize tools, and manage Runs. A Foina adapter will use Pi's `pi-ai` for model access and streaming. [Local Runtime and Session storage](docs/adr/0001-local-runtime-and-session-storage.md) · [Pi upstream](https://github.com/earendil-works/pi)

## Contributing

Use [GitHub Issues](https://github.com/zhoux77899/foina/issues) to see what's planned, report a bug, or propose a change.

Read [CONTRIBUTING.md](CONTRIBUTING.md) for the contribution workflow and commit rules. See [AGENTS.md](AGENTS.md) for instructions for coding agents.

## License

Foina uses the [MIT License](LICENSE).
