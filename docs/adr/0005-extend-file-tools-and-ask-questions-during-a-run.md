# Extend file tools and ask questions during a Run

A coding Run can now find files, narrow a search, and edit one fragment without a shell command. It can also wait for information that only the user can provide. The Runtime owns these operations under the [existing project and Approval policy](0004-review-run-completion-and-use-project-scope.md).

## Find files and search text

`glob_files` matches its `pattern` against file paths relative to the requested directory. `search_files` accepts the same syntax in `glob` to filter files before reading them. Both default to the opened folder. Use `/` in patterns on every platform, for example `**/*.{ts,tsx}`. Content matching defaults to case-sensitive literal text. With `mode: "regex"`, the Runtime applies a bounded RE2 pattern to each line without its line ending.

For compatibility, calls to `search_files` that omit `mode`, `glob`, and `includeIgnored` retain literal matching, traversal order, ignored files, and the 64 KiB per-file limit.

`glob_files` and searches using any of those three arguments include dotfiles, skip `.git` and links, and apply nested `.gitignore` rules. Automatic project searches inherit rules from the project root. Other searches start collecting rules at the requested directory. Setting `includeIgnored: true` bypasses ignore rules only. Access checks still apply to the target and private Runtime data.

These calls sort results by relative path and limit each scan to 2,000 visited entries, 200 matches, and 64 KiB of output. The Runtime reads up to 1 MiB per text file and 16 MiB across the scan, including ignore rules. Truncation signals that the agent should narrow its search.

## Replace one fragment

Without a mode, `edit_file` still requires the entire previous text for an update or `oldText: null` for creation. In `mode: "replace"`, the Runtime prepares the preview from the supplied fragments without reading file contents. Each fragment can contain up to 64 KiB of UTF-8 text. The original and resulting files must each fit in 1 MiB.

At execution the Runtime rejects links and compares file identity, size, and timestamps with the prepared state. It reads the whole file and requires exactly one literal match for the nonempty `oldText`, counting overlaps. Empty `newText` removes the fragment. The Runtime preserves the surrounding text, checks the file again before the atomic rename, and rejects a stale edit. A missing or ambiguous match requires a revised edit.

## Ask before continuing

`ask_question` must be the only tool call in a model turn. The Runtime rejects every call in a mixed turn because the proposed actions cannot account for the user's answers. A valid call pauses the Run for one to four questions. Each accepts a written answer of up to 4 KiB or an explicit skip. A question can offer up to eight options. The user can select one or, when `multiple` is true, combine several choices with a written answer. Recommended options start unselected.

The shared client submits the entire batch through `answerAgentQuestion` with the Session and activity IDs. The first valid response wins. The Runtime returns the questions, selected labels, written answers and skips to the same Run as a tool result. An answer grants no permissions. Later calls still undergo their own checks. The agent should finish independent work and leave skipped choices open. The tool-free review considers answers and can still confirm a handoff if work remains blocked.

## Reconnect and recover

[Conversation protocol v4](../../packages/runtime/src/protocol.ts) adds question activities and the new file tool details. A reconnecting client can answer a pending question while the Runtime is alive. The [conversation store](../../packages/runtime/src/conversation-store.ts) commits the answered activity and model transcript together in the existing Session database. Cancellation or Runtime restart expires pending questions and Approvals. Accepted answers survive interruption. Recovery never replays the calls.

The [JSON Lines export](../../apps/desktop/src/main/session-export.ts) stays at version 1. It contains the Session, Runs and messages. Question and tool activities remain in Session storage.
