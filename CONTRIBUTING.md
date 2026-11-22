# Contributing to Foina

## Track work in GitHub Issues

Search open and closed issues before filing a new one. Use the bug report form for a defect or the feature request form for a proposal. For a bug, include the affected version or revision, relevant environment, steps to reproduce, and expected and actual results. For a proposal, explain the problem, intended outcome, and how to verify it. Redact credentials and private data from examples and logs. [Foina Issues](https://github.com/zhoux77899/foina/issues)

## Prepare a change

1. Start from the current `main` on a focused branch. Use a fork if you need one.
2. Keep the change focused on the issue. Update documentation when user-visible behavior changes.
3. Run the relevant checks defined in the repository and review the diff. For a documentation change, verify links, paths, and command examples.
4. Open a pull request against `main` with a title in the form `[Type] Description`, such as `[Docs] Document the contribution workflow`. Capitalize the type from the commit type table below. Use the pull request template to describe the change, link the issue, and record verification. Use `Closes #123` when the pull request completes the issue or `Refs #123` when it covers part of the work.

## Commit messages

Use this format for contributor commits.

```text
<type>(<scope>): <description>

- <why the change is needed>
- <relevant impact, if any>

Signed-off-by: Name <email>
```

- Choose a type from the table and a concise lowercase scope for the affected area, such as `runtime`, `cli`, `desktop`, or `repo`.
- Start the description with an imperative verb. Use a blank line before the body and another before the trailers.
- Write the body as a required bullet list. Start each item with `- ` and use the list to explain why the change is needed and describe any relevant impact.
- Add a `BREAKING CHANGE: <impact and migration steps>` trailer when the commit introduces a breaking change.
- Use `git commit -s` to add the sign-off with your configured Git name and email.

| Type | Use |
| --- | --- |
| `feat` | Add a feature |
| `fix` | Correct a bug |
| `docs` | Change documentation |
| `style` | Change code formatting without affecting behavior |
| `refactor` | Restructure code without changing behavior |
| `test` | Add or update tests |
| `chore` | Maintain repository tooling |
| `perf` | Improve performance |
| `build` | Change the build or packaging process |
| `revert` | Revert a previous change |
| `ci` | Change continuous integration |
| `deps` | Add, remove, or update a dependency |

```text
docs(repo): document the contribution workflow

- Give contributors a consistent way to report issues and verify changes.
- Make the commit format available directly in the Git editor.

Signed-off-by: Example Contributor <contributor@example.com>
```

To load the optional [.gitmessage](.gitmessage) template in your editor, run these commands from the repository root.

```sh
git config --local commit.template .gitmessage
git commit -s
```

## License

Contributions are made under the project's [MIT License](LICENSE).
