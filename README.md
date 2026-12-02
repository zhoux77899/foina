# Foina

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="apps/desktop/resources/foina-dark.svg">
  <img src="apps/desktop/resources/foina.png" width="64" height="64" alt="Foina leaping stone marten">
</picture>

Foina is an independent agent harness for developers, named after the stone marten (*Martes foina*). Its desktop app opens local workspaces and lets you switch between them.

## Run the desktop app

Install [Node.js](https://nodejs.org/) 22.12 or later and [Bun](https://bun.sh/) 1.4.5 or later, then run these commands from the repository root.

```sh
bun install --frozen-lockfile
bun run setup:desktop
bun run dev
```

`bun run setup:desktop` downloads the Electron binary. You can launch the app without starting the Foina Runtime or configuring model credentials.

Choose **Add project** in the sidebar and pick a folder. To switch workspaces, select an open project in the sidebar. Foina returns you to the tab you last used in that project. Hover over a project name or focus it with the keyboard to see its full path.

Projects stay open until you quit. On your next launch, Foina shows the saved project list. Open **Settings** from the sidebar to set the theme and display language. Both preferences carry over when you restart.

## Verify the desktop app

After setup, run these checks from the repository root. The tests launch Electron with a temporary profile and simulate folder choices. They run offline and need no model.

```sh
bun run typecheck
bun run test
```

For just the build step, run `bun run build`. To try the native folder picker, launch the built app with `bun run start`.

## Architecture

The desktop app and planned CLI will share a Foina Runtime. The Runtime will run the agent loop, authorize and execute tools, and manage the Session and Run lifecycle. A Foina adapter will use Pi's `pi-ai` for model access and streaming. The CLI can use `pi-tui` for its terminal interface. [Pi upstream](https://github.com/earendil-works/pi)

## Contributing

Use [GitHub Issues](https://github.com/zhoux77899/foina/issues) to see what's planned, report a bug, or propose a change.

Read [CONTRIBUTING.md](CONTRIBUTING.md) for the contribution workflow and commit rules. See [AGENTS.md](AGENTS.md) for instructions for coding agents.

## License

Foina uses the [MIT License](LICENSE).
