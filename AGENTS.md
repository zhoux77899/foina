# Foina development instructions

- Have the CLI and desktop clients use Foina's shared application interface. Put common execution behavior in the runtime and keep Pi integrations behind Foina-owned interfaces.
- Preserve existing caller behavior and stored data compatibility unless the issue explicitly changes them. For changes to tool execution, verify permission checks at the execution boundary.
- Review the full diff and run the repository checks that cover the change. For documentation, verify links, paths, and examples against the repository. Report which checks ran and any gaps.
- Read [CONTRIBUTING.md](CONTRIBUTING.md) before preparing a commit or pull request.

## Frontend

- Avoid unnecessary secondary labels and descriptions. Let the layout do the explaining.
- Use message catalogs for all app-authored UI text, including accessible names and error messages.
- Replace app-authored `aria-label` with localized tooltips on actions, using visible or visually hidden text for the accessible name. Use `aria-labelledby` for named groups and landmarks.

## Agent skills

### Issue tracker

Track work in GitHub Issues for `zhoux77899/foina`. Read [docs/agents/issue-tracker.md](docs/agents/issue-tracker.md) when working with issues.

### Triage labels

Read [docs/agents/triage-labels.md](docs/agents/triage-labels.md) when classifying an issue or changing its triage state.

### Domain docs

Foina uses a single domain context. Read [docs/agents/domain.md](docs/agents/domain.md) before working on domain terminology, behavior, or architecture.
