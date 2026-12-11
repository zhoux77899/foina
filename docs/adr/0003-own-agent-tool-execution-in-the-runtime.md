# Own agent tool execution in the Runtime

The project scope and Approval policy are updated by the [Run review and project scope decision](0004-review-run-completion-and-use-project-scope.md).

Foina's first desktop Agent release expands the original README approval to local text reads, directory listing, content search, file edits, and shell commands. A model proposes calls through the Pi model adapter. The Foina Runtime owns their order, approval, execution, and results. A client can respond to a pending call through the shared application interface.

Each approval applies to one displayed call. The Runtime prepares its arguments before approval and verifies the target again at execution. Explicit absolute paths can target files and directories outside the workspace. Links must not escape an approved scope. An approved edit applies the displayed replacement only if the expected previous content still matches. Shell commands run with the operating system permissions of the signed-in user. The command and working directory form the approval request, since a shell can access resources beyond its working directory.

The Runtime stores timeline metadata and bounded tool results in SQLite. An App client loads a recorded result by Session and activity ID, without opening the original file or rerunning the command. Model transcript data has its own records, allowing subsequent Runs to use approved results. Provider-specific continuation belongs to the matching model connection and is never part of the public timeline. Recovery records pending approvals as expired and leaves completed outcomes available.

Discover personal Agent Skills and project skills from explicitly trusted workspaces. Trust allows discovery and activation of skill instructions. Tool requests made under those instructions still require the same approval as requests made directly by the model.

[RFC #1](https://github.com/zhoux77899/foina/issues/1) · [Issue #6](https://github.com/zhoux77899/foina/issues/6) · [Conversation and Run persistence](0002-persist-conversations-in-sqlite.md)
