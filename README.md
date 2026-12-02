# Foina

<img src="apps/desktop/resources/foina.png" width="64" height="64" alt="Foina leaping stone marten">

Foina is an independent agent harness for developers. The desktop app can open and switch between local workspaces. Foina takes its name from the stone marten (*Martes foina*).

## Run the desktop app

Install [Node.js](https://nodejs.org/) 22.12 or later and [Bun](https://bun.sh/) 1.4.5 or later. Run these commands from the repository root.

```sh
bun install --frozen-lockfile
bun run setup:desktop
bun run dev
```

The setup script downloads the Electron binary. The app starts before the Foina Runtime is running or any model credentials are configured.

Use **Add project** in the sidebar to open a folder. Open projects stay available until Foina closes. Select one in the sidebar to switch workspaces and return to its last selected tab. Hover over a project name or focus it with the keyboard to see its full path. Foina remembers the project list for your next launch.

Open **Settings** from the sidebar to change the theme or display language. Foina saves both preferences between launches.

## Verify the desktop app

Run the following from the repository root after setup. The offline tests launch Electron with a temporary profile and simulate folder choices to exercise the app without a model or a network connection.

```sh
bun run typecheck
bun run test
```

Run `bun run build` to build without running the tests. Run `bun run start` to open the built app and try the native folder picker.

## Architecture

The planned command-line and desktop apps share a Foina Runtime. The Runtime owns the agent loop, tool authorization and execution, and the Session and Run lifecycle. A Foina model adapter uses Pi's `pi-ai` for model access and streaming. The CLI can use `pi-tui` for its terminal interface. [Pi upstream](https://github.com/earendil-works/pi)

## Contributing

Find planned work, report bugs, or propose changes in [GitHub Issues](https://github.com/zhoux77899/foina/issues).

For the contribution workflow and commit rules, see [CONTRIBUTING.md](CONTRIBUTING.md). Development instructions for coding agents are in [AGENTS.md](AGENTS.md).

## License

Foina is released under the [MIT License](LICENSE).
