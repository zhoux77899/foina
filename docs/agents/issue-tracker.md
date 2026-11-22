# Issue tracker

Issues, proposals, and work tickets live in GitHub Issues for `zhoux77899/foina`. Use the GitHub integration when available or run the `gh` commands below. When using a fork or another checkout, pass `--repo zhoux77899/foina` to target the upstream repository. [Foina Issues](https://github.com/zhoux77899/foina/issues)

| Task | GitHub CLI |
| --- | --- |
| Search work before filing | `gh issue list --state all --search "<query>"` |
| Read a ticket and its comments | `gh issue view <number> --comments` |
| List open work with labels | `gh issue list --state open --json number,title,body,labels` |
| Publish a ticket | `gh issue create --title "<title>" --body-file <file>` |
| Comment on a ticket | `gh issue comment <number> --body-file <file>` |
| Change a triage label | `gh issue edit <number> --add-label "<label>" --remove-label "<previous-label>"` |
| Close a ticket with its outcome | `gh issue close <number> --comment "<outcome>"` |

When a skill asks to fetch the relevant ticket, read the issue body, labels, and comments. When it asks to publish to the tracker, create a GitHub issue.

## Pull requests as a triage surface

**PRs as a request surface: no.** Pull requests link back to the issues they address. For an ambiguous GitHub number, check whether `gh pr view <number>` resolves it before treating it as an issue.

## Wayfinding operations

- Store the map in an issue labeled `wayfinder:map`. Give each decision ticket a GitHub sub-issue link to the map and a `wayfinder:<type>` label using `research`, `prototype`, `grilling`, or `task`. If sub-issues are unavailable, link each ticket from a task list in the map and add `Part of #<map>` to its body.
- Record blockers with GitHub issue dependencies. Use `Blocked by: #<number>` in the ticket body if dependencies are unavailable. When choosing the next ticket, take the first open ticket in map order with neither open blockers nor an assignee.
- Claim a ticket by assigning the driving developer before work begins. On resolution, post the decision on the ticket, close it, and add a short summary and a link under the map's `Decisions so far` section.
