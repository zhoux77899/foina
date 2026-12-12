# Local coding agent comparison

Reviewed on 2026-12-11 against Codex CLI `rust-v0.175.0`, Claude Code `2.1.345`, OpenCode `v2.5.1`, and Pi CLI `v1.9.0`. The comparison covers local interactive coding using source and documentation. The Foina column reflects the updated Runtime, with `a0276b2` used where a baseline is called out. Availability can vary by platform, model, client, and configuration. Foina uses `@earendil-works/pi-ai` 1.8.0 for model access and owns its Run lifecycle and tool dispatch. Pi CLI capabilities come from separate packages. [Foina dependencies][foina-deps] · [Foina tool execution ADR][foina-adr] · [Codex CLI release][codex-version] · [Claude Code changelog][claude-version] · [OpenCode release][opencode-version] · [Pi release][pi-version] · [Pi packages][pi-packages]

## Capability matrix

| Capability | Foina | Codex CLI | Claude Code | OpenCode V2 | Pi CLI |
| --- | --- | --- | --- | --- | --- |
| System prompt | Stable Runtime instructions, with workspace and Skills in the user task context, and separate tool declarations. [Prompt builder][foina-prompt] · [Adapter][foina-model] | Model instructions, permission and environment context, optional developer instructions, and skills. [Prompt assembly][codex-loop] | Default tool and behavior instructions. CLI flags can append text or replace the base prompt. [Prompt flags][claude-prompt] | Agent-specific `system` text or provider defaults, combined with instructions, tools, skills, and environment context. [Agents][opencode-agents] · [Instructions][opencode-instructions] | Default instructions reflect active tools and include working-directory context. `SYSTEM.md` replaces the default preamble and `APPEND_SYSTEM.md` adds instructions. [Configuration][pi-config] · [Prompt builder][pi-prompt] |
| Project instructions | Loads one of `AGENTS.override.md`, `AGENTS.md`, and `CLAUDE.md` per directory from the Git root through the opened folder, with closer rules taking priority. [Project scope][foina-project] | Loads global and project `AGENTS.md` or `AGENTS.override.md` along the path from project root to the working directory. [Project instructions][codex-instructions] | Loads `CLAUDE.md` by scope. In supported sessions on 2.1.277 and later, the default project setting can fall back to `AGENTS.md` and a setting can load both. [Project instructions][claude-memory] | Combines global and project `AGENTS.md` with configured instructions. Discovers nested files while exploring and can fall back to `CLAUDE.md`. [Instructions][opencode-instructions] | Loads user, working-directory, and ancestor instruction files. Supports `AGENTS.override.md`, `AGENTS.md`, and `CLAUDE.md`. [Context files][pi-config] |
| Content search | `search_files` returns relative paths, line numbers, and matching lines. Literal and RE2 regex modes support a glob filter and optional case-insensitive matching. [Tools][foina-tools] · [Search][foina-search] | Uses shell commands such as `rg` in the standard local workflow. [Default instructions][codex-prompt] · [Tool registry][codex-handlers] | Native `Grep` defaults on native Windows. On macOS, Linux, and WSL the default is Bash search. Tool selection can expose native `Grep` there. [Search tools][claude-search] | Native `grep` supports regular expressions, literal search, and file filters. [Tools][opencode-tools] | Built-in `grep` supports regex, literal search, and path globs. Enable it explicitly in the default configuration. [Settings][pi-settings] · [Grep source][pi-grep] |
| Path search and directory listing | `list_directory` lists one directory. `glob_files` finds files recursively, includes dotfiles, and respects `.gitignore` by default. [Tools][foina-tools] · [Search][foina-search] | Uses shell commands such as `rg --files` for path discovery. [Default instructions][codex-prompt] | Native `Glob` defaults on native Windows. Bash search is the default on macOS, Linux, and WSL. Native `Glob` can be enabled there. [Search tools][claude-search] | Native `glob` matches path patterns. `read` can list a directory. [Tools][opencode-tools] | Built-in `find` matches path globs. Built-in `ls` lists one directory. Both are available to enable explicitly. [Settings][pi-settings] · [Find source][pi-find] |
| Read | `read_file` reads UTF-8 text with an optional line range. Range reads scan up to a bounded file prefix. [Tools][foina-tools] · [File tools][foina-files] | Reads workspace files through the shell in the standard local workflow. [Default instructions][codex-prompt] · [Tool registry][codex-handlers] | Native `Read` supports text ranges and supported image and document formats. [Tools reference][claude-tools] | Native `read` supports paginated text, directory listings, and supported image and PDF formats. [Tools][opencode-tools] | Default `read` supports text ranges and supported image formats. [CLI tools][pi-cli] · [Read source][pi-read] |
| Write and edit | `edit_file` creates files with `oldText: null`, updates whole files, or replaces one unique fragment with `mode: "replace"`. Approval shows the proposed change. The Runtime revalidates the target before writing. [Tools][foina-tools] · [File tools][foina-files] | Model-supported `apply_patch` adds, updates, or deletes files. [Tool registration][codex-registration] · [Patch implementation][codex-handlers] | Native `Write` creates or replaces files. `Edit` applies targeted text replacements. [Tools reference][claude-tools] | Supported GPT models get native `patch`. Other models receive `write` for complete contents and `edit` for targeted changes. [Tools][opencode-tools] | Default `write` creates or overwrites a file. Default `edit` applies targeted replacements. [CLI tools][pi-cli] · [Edit source][pi-edit] |
| Shell and permissions | `run_command` launches a noninteractive PowerShell or `sh` process and captures a bounded result. Native project file tools and selected personal reads can run automatically. Other external access, Runtime private data access, and shell commands require Approval. Shell access follows the OS account. [Shell][foina-shell] · [Project policy][foina-adr] | Shell execution and, where enabled, interactive stdin. Sandbox and approval policies govern execution. [Tool registration][codex-registration] · [Agent loop][codex-loop] | `Bash` supports foreground and background processes. `PowerShell` is available in selected sessions. Permission modes and per-tool rules govern when it asks, and OS-level shell sandboxing is configurable. [Tools reference][claude-tools] · [Permissions][claude-permissions] | `shell` in V2 (`bash` in V1). Per-action and resource rules select allow, ask, or deny. Build's base policy allows most operations and asks for certain `.env` reads. [Permissions][opencode-permissions] · [V1 migration][opencode-migration] | Default `bash` uses the user's process permissions. `powershell` can be enabled on native Windows. Pi does not request approval for every call. [Settings][pi-settings] · [Windows][pi-windows] · [Security][pi-security] |
| Ask a question during execution | `ask_question` pauses a Run for one to four questions. The user can select choices, write an answer, or skip each question. The shared client submits the answers together. [Questions][foina-questions] · [Runtime client][foina-client] · [Desktop][foina-chat] | Native `request_user_input` in Plan mode. Default mode can expose it via a feature flag. [Mode gate and tests][codex-ask] · [Client protocol][codex-server] | Native `AskUserQuestion` requests a choice or free-text answer when available in the session. [Question tool][claude-ask] | Native `question` pauses execution for a supporting client to collect a choice or free-text answer. [Tools][opencode-tools] | Extension tools can ask for input using `ctx.ui`. The standard tool list has no question tool. [Settings][pi-settings] · [Extensions][pi-extensions] |
| Planning and task state | Plans can be written as chat text. Runtime has no separate plan mode or model-visible task list. [Runtime][foina-loop] · [Tools][foina-tools] | `/plan` collaboration mode, `update_plan` when registered, and `/goal` for a persistent objective. [Developer commands][codex-commands] · [Tool registration][codex-registration] | Plan mode. Task tools and `TodoWrite` depend on the model or configuration. [Permissions][claude-permissions] · [Task-tool availability][claude-tasks] | Build and Plan agents, with Plan restricting ordinary edits. V2 Todo is opt-in. [Agents][opencode-agents] · [V1 migration][opencode-migration] | Core tool selection has no planner or todo tool. Extensions can add task lists and workflow modes. [Settings][pi-settings] · [Extension examples][pi-extensions] |
| Tool dispatch and stopping | The Runtime runs calls in sequence and correlates results by ID. It rejects a turn that mixes `ask_question` with other calls. A normal nonempty no-call turn triggers a private completion review. Truncated tool calls are discarded and empty or truncated working turns share a single recovery attempt. [Model adapter][foina-model] · [Runtime][foina-loop] | Model receives tool definitions and results between turns, usually ending on an assistant response without tool calls. Eligible tools can run in parallel. [Agent loop][codex-loop] · [Parallel tool tests][codex-parallel] | The model moves between gathering context, taking action, and checking results. A configured `Stop` hook can ask it to continue. [Agent loop][claude-loop] · [Stop hook][claude-stop] | The agent chooses tools and receives results. Independent calls can run concurrently. An optional step limit disables tool calls on the last step and requests a text summary. [Session runner][opencode-runner] · [Agent steps][opencode-steps] | The core agent loop returns tool results to the model. The CLI supports queued steering and follow-up input during execution. [Agent loop][pi-loop] · [Terminal interaction][pi-usage] |
| Long context | SQLite stores conversation history and completed tool results. The Runtime selects prior Runs using an 80 KiB soft limit. It does not compact the active Run. [Conversation store][foina-store] · [Runtime][foina-loop] | Automatic context compaction at a configured threshold. [Agent loop][codex-loop] | Automatic context management and compaction. [Agent loop][claude-loop] | Automatic or manual compaction combines a summary with recent messages. [Compaction][opencode-compaction] | Automatic or manual compaction replaces older model context with a summary and keeps recent context. [Compaction][pi-compaction] |

## System prompt and model inputs

The model receives several kinds of input. Base instructions set the agent's behavior, project files supply local conventions, and structured tool definitions describe callable actions. Each harness decides where those pieces go in the request. The comparison below describes the client-side assembly.

| Agent | How the request is assembled |
| --- | --- |
| Foina | Runtime sets stable `systemPrompt` instructions for request intent, investigation, edits, verification, and handoffs. It attaches the workspace, Git root, platform, shell, project rules, and skills once near the original user request. Tool declarations are sent separately. Each Run loads its own context and the stored user message remains unchanged. [Prompt builder][foina-prompt] · [Runtime][foina-loop] · [Model adapter][foina-model] |
| Codex CLI | The selected model supplies the base prompt, and `model_instructions_file` can replace it. The pinned client prepends the base as a `developer` input item. Permissions and optional developer guidance also use developer messages, while repository guidance uses user messages. Tool definitions have a separate field on the standard Responses request. [Pinned request assembly][codex-request] · [Base instruction role][codex-base-role] · [Repository instruction role][codex-project-role] · [Configuration][codex-config] |
| Claude Code | The CLI ships with tool and coding guidance. CLI text and file flags can append to or replace its base prompt. `CLAUDE.md` enters the conversation as project context. In sessions that record the prompt, the CLI normally reuses the first version until compaction. `--system-prompt-snapshot off` rebuilds it on every request. The Agent SDK has a smaller tool-calling default and offers the CLI prompt as the `claude_code` preset. [CLI prompt flags][claude-prompt] · [Prompt and conversation context][claude-sdk-prompt] |
| OpenCode V2 | A nonempty agent `system` value or Markdown agent body replaces the provider's default base prompt. The model request adds another system part for collected instructions, including project rules, skills, references, and environment details. The call sends tool definitions separately. [Agent system setting][opencode-agent-system] · [Model request assembly][opencode-request] · [Context assembly][opencode-context] |
| Pi CLI | The default base describes active tools and their usage rules. A configured `SYSTEM.md` replaces the base, and `APPEND_SYSTEM.md` extends it. The builder includes tagged project rules, discoverable skills when usable, and the working directory. The request carries structured tool declarations. Trusted project `.pi` files take precedence over corresponding user files. [Prompt builder][pi-prompt] · [Configuration][pi-config] · [Request inputs][pi-loop] |

## Tool calls and stopping budgets

A tool call is one requested action. One model step can request several actions. A user request can lead to several model steps and may also trigger retries, context compaction, or a completion review. Each counter below applies to its own unit.

| Agent | Count and behavior at the limit |
| --- | --- |
| Foina | The `a0276b2` baseline allowed 24 tool-bearing replies and 48 tool calls per Run. The current Runtime leaves tool rounds, tool calls, and review continuations uncapped. It stops on completion, a confirmed blocker, cancellation, or a failure it cannot recover from. Each review has a 30-second timeout. [Baseline loop][foina-baseline-loop] · [Current Runtime][foina-loop] |
| Codex CLI | The inspected main-thread loop in `rust-v0.175.0` and `rust-v0.177.1` has no fixed aggregate call or step counter. It requests another model response when work remains and compacts when it reaches the configured context threshold. The `tool_output_token_limit` setting controls how much of an individual tool result goes in history. [Pinned loop][codex-turn] · [0.177.1 loop][codex-turn-177] · [Configuration][codex-config] |
| Claude Code | `claude -p --max-turns N` optionally caps model responses, including the final text-only response. The documented default in print mode leaves the limit unset. For example, `--max-turns 3` can fit two tool-bearing responses and a final text response. The Agent SDK's equivalent ends with `error_max_turns` if the budget runs out before a final reply. Multiple calls can share a response. The separate `--max-budget-usd` flag limits estimated API spend. [CLI flags][claude-cli-flags] · [SDK turns and budget][claude-sdk-turns] |
| OpenCode V2 | The built-in Build agent leaves `steps` unset. When configured, `steps: N` counts logical model steps and reserves step `N` for a text summary. For `steps: 8`, up to seven steps can call tools. The runner sends `toolChoice: none` on the final step and retains declarations for caching. New user input resets the allowance. One logical step can include several tool calls or several physical provider attempts. [Build defaults][opencode-build-defaults] · [Steps setting][opencode-steps] · [Limit enforcement][opencode-step-limit] · [Session contract][opencode-runner] |
| Pi CLI | The inspected core loop has no fixed aggregate call or turn counter. Calls, queued input, and the `finishTurn` continuation decision can keep the loop going. The loop skips executing every call from a response truncated by the output limit. [Core loop][pi-loop-source] · [Agent loop][pi-loop] |

## Completion review

The comparison covers ordinary local requests and the features that can extend them. Checking whether a task is done, recovering a truncated answer, and approving a tool call happen at different points in a Run.

| Agent | Default completion and ways to continue |
| --- | --- |
| Foina | Runtime reviews every nonempty candidate from a normal stop, including an ordinary answer or a plan, in a private request to the same model without tools. The reviewer considers the request, relevant history, user answers, and other tool results. It can accept the answer, request another pass in the same Run, or accept a handoff that identifies the blocker and the input needed from the user. Each review has a 30-second timeout. The Run can keep working after any number of accepted continuations. [Current Runtime][foina-loop] · [Reviewer][foina-review] |
| Codex CLI | In the ordinary loop, a final reply ends the turn when there is no pending continuation. A configured `Stop` command or MCP handler can check a condition and feed its reason back as a user-style prompt in the same turn. The inspected loop tracks whether the hook already continued and applies no fixed continuation count there. Explicit `/goal` persists an objective across turns, can carry a token budget, and asks the working agent to verify its work and update the goal status. [Agent loop][codex-loop] · [Stop hook][codex-stop] · [Stop handling][codex-stop-loop] · [Goal state][codex-goal] · [Goal audit instructions][codex-goal-template] |
| Claude Code | An ordinary answer can end the tool loop. A configured prompt-based `Stop` hook uses one model request and defaults to the background model, with a 30-second default timeout. The model is configurable. The default cap is eight consecutive continuations, reset by each tool call. An experimental agent-based hook can use tools to gather evidence. Explicit `/goal` uses a small model with the condition and conversation to judge whether the goal is met, pending, or impossible. It can pause after several tool-free turns and keep the goal active for the next user message. [Normal turn][claude-sdk-turns] · [Stop hook and counter][claude-stop-limit] · [Prompt hook][claude-prompt-hook] · [Timeouts][claude-hook-timeouts] · [Agent-based hooks][claude-agent-hook] · [Goal evaluation][claude-goal] |
| OpenCode V2 | The inspected native runner follows the step's continuation decision and queued input. The default step decision uses tool activity. Configured `steps` reserves a final text summary with tool calls disabled, and output truncation has its own two-continuation recovery path. Plugins can observe an idle session and submit follow-up input. The ordinary path has no separate verdict on whether the answer satisfies the user's request. [Step decision][opencode-stop-step] · [Session contract][opencode-runner] · [Final step behavior][opencode-step-limit] · [Truncation recovery][opencode-output-recovery] · [Plugin events][opencode-plugin-events] · [Plugin session operations][opencode-plugin-sessions] |
| Pi CLI | The ordinary loop ends when it has no tool work, queued input, or explicit continuation. The SDK exposes `finishTurn`. CLI extensions can use `turn_end` or `agent_before_settle` to add feedback and request another turn. The documented example adds a hidden review reminder once. The extension supplies the evaluation and any continuation policy. [Core loop][pi-loop-source] · [CLI hook handling][pi-cli-settle] · [Extension example][pi-settle-hook] |

Claude's `/goal` is the closest built-in example of a separate model judging completion. It evaluates an explicitly set objective. Foina evaluates each candidate from the ordinary Run and asks the working model to act on the verdict. Its tool-free reviewer can assess available evidence and request a missing check. The working model executes that check under Runtime permissions. Codex's approval auto-review applies to individual actions at the permission boundary. [Claude goal evaluation][claude-goal] · [Codex approval auto-review][codex-approval-review]

Codex's pinned `/goal` instructions also mention three consecutive goal turns. This is the minimum repeat count for declaring the same blocker. [Codex goal audit instructions][codex-goal-template]

## Foina workflow changes and remaining gaps

1. **Discovery and edits.** A Run can use `glob_files`, narrow `search_files` with a path filter, read the relevant lines, and replace a unique fragment. Explicit search modes follow `.gitignore` and scan files up to 1 MiB. Older literal calls retain their 64 KiB limit and include ignored files. [File tool decision][foina-native] · [Search][foina-search] · [File tools][foina-files]
2. **Clarification and Approval.** A user can answer a pending question after reconnecting to the same Runtime. Answers clarify the task and grant no tool permissions. Cancellation or restart expires pending questions. A Run can still end with a handoff when progress requires more input. [Question lifecycle][foina-native] · [Foina client][foina-client] · [Codex client protocol][codex-server] · [Claude Code question tool][claude-ask] · [OpenCode tools][opencode-tools]
3. **Long Runs need context management.** Foina keeps the most recent Run with usable history in full, even if it exceeds 80 KiB. It adds older Runs while they fit. The byte count excludes private provider replay data. Compaction would let an active Run preserve pending work, recent tool results, and an account of earlier work near the model's context limit. Planning UI and task tools are separate options with different defaults across products. [Foina conversation store][foina-store] · [Codex agent loop][codex-loop] · [OpenCode compaction][opencode-compaction] · [Pi compaction][pi-compaction]

[foina-deps]: ../../packages/runtime/package.json
[foina-adr]: ../adr/0004-review-run-completion-and-use-project-scope.md
[foina-native]: ../adr/0005-extend-file-tools-and-ask-questions-during-a-run.md
[foina-prompt]: ../../packages/runtime/src/agent-prompt.ts
[foina-project]: ../../packages/runtime/src/project-context.ts
[foina-review]: ../../packages/runtime/src/completion-review.ts
[foina-loop]: ../../packages/runtime/src/run-service.ts
[foina-baseline-loop]: https://github.com/zhoux77899/foina/blob/a0276b255ec9dbf0582244f49e4a895523419d15/packages/runtime/src/run-service.ts#L243-L267
[foina-tools]: ../../packages/runtime/src/agent-tools.ts
[foina-files]: ../../packages/runtime/src/agent-file-tools.ts
[foina-search]: ../../packages/runtime/src/agent-search.ts
[foina-questions]: ../../packages/runtime/src/agent-questions.ts
[foina-shell]: ../../packages/runtime/src/agent-command.ts
[foina-client]: ../../packages/runtime/src/client.ts
[foina-chat]: ../../apps/desktop/src/renderer/chat-questions.tsx
[foina-model]: ../../packages/runtime/src/model-adapter.ts
[foina-store]: ../../packages/runtime/src/conversation-store.ts
[codex-version]: https://github.com/openai/codex/releases/tag/rust-v0.175.0
[codex-loop]: https://openai.com/index/unrolling-the-codex-agent-loop/
[codex-config]: https://learn.chatgpt.com/docs/config-file/config-reference
[codex-request]: https://github.com/openai/codex/blob/rust-v0.175.0/codex-rs/core/src/client.rs#L1229-L1252
[codex-base-role]: https://github.com/openai/codex/blob/rust-v0.175.0/codex-rs/core/src/context/base_instructions.rs#L26-L50
[codex-project-role]: https://github.com/openai/codex/blob/rust-v0.175.0/codex-rs/core/src/context/user_instructions.rs#L14-L25
[codex-turn]: https://github.com/openai/codex/blob/rust-v0.175.0/codex-rs/core/src/session/turn.rs#L553-L918
[codex-turn-177]: https://github.com/openai/codex/blob/rust-v0.177.1/codex-rs/core/src/session/turn.rs#L556-L932
[codex-instructions]: https://learn.chatgpt.com/docs/agent-configuration/agents-md
[codex-prompt]: https://github.com/openai/codex/blob/rust-v0.175.0/codex-rs/protocol/src/prompts/base_instructions/default.md
[codex-handlers]: https://github.com/openai/codex/tree/rust-v0.175.0/codex-rs/core/src/tools/handlers
[codex-registration]: https://github.com/openai/codex/blob/rust-v0.175.0/codex-rs/core/src/tools/spec_plan.rs
[codex-ask]: https://github.com/openai/codex/blob/rust-v0.175.0/codex-rs/core/tests/suite/request_user_input.rs#L414-L430
[codex-server]: https://learn.chatgpt.com/docs/app-server#api-overview
[codex-commands]: https://learn.chatgpt.com/docs/developer-commands?surface=cli
[codex-parallel]: https://github.com/openai/codex/blob/rust-v0.175.0/codex-rs/core/tests/suite/tool_parallelism.rs#L117-L213
[codex-stop]: https://learn.chatgpt.com/docs/hooks#stop
[codex-stop-loop]: https://github.com/openai/codex/blob/rust-v0.177.1/codex-rs/core/src/session/turn.rs#L879-L932
[codex-goal]: https://learn.chatgpt.com/docs/app-server#manage-a-thread-goal
[codex-goal-template]: https://github.com/openai/codex/blob/rust-v0.177.1/codex-rs/ext/goal/templates/goals/continuation.md#L36-L52
[codex-approval-review]: https://learn.chatgpt.com/docs/sandboxing/auto-review#how-auto-review-works
[claude-version]: https://code.claude.com/docs/en/changelog
[claude-prompt]: https://code.claude.com/docs/en/cli-reference#system-prompt-flags
[claude-cli-flags]: https://code.claude.com/docs/en/cli-reference#cli-flags
[claude-sdk-prompt]: https://code.claude.com/docs/en/agent-sdk/modifying-system-prompts#context-claude-code-adds-outside-the-system-prompt
[claude-sdk-turns]: https://code.claude.com/docs/en/agent-sdk/agent-loop#turns-and-messages
[claude-memory]: https://code.claude.com/docs/en/memory#agentsmd
[claude-tools]: https://code.claude.com/docs/en/tools-reference
[claude-search]: https://code.claude.com/docs/en/tools-reference#glob-tool-behavior
[claude-permissions]: https://code.claude.com/docs/en/permissions
[claude-ask]: https://code.claude.com/docs/en/tools-reference#askuserquestion-tool-behavior
[claude-tasks]: https://code.claude.com/docs/en/tools-reference#task-tool-availability
[claude-loop]: https://code.claude.com/docs/en/how-claude-code-works
[claude-stop]: https://code.claude.com/docs/en/hooks#stop-decision-control
[claude-stop-limit]: https://code.claude.com/docs/en/hooks#stop
[claude-prompt-hook]: https://code.claude.com/docs/en/hooks#prompt-based-hooks
[claude-agent-hook]: https://code.claude.com/docs/en/hooks#agent-based-hooks
[claude-hook-timeouts]: https://code.claude.com/docs/en/hooks#timeouts
[claude-goal]: https://code.claude.com/docs/en/goal#how-evaluation-works
[opencode-version]: https://github.com/anomalyco/opencode/releases/tag/v2.5.1
[opencode-agents]: https://opencode.ai/docs/agents/
[opencode-agent-system]: https://opencode.ai/docs/agents/#system
[opencode-build-defaults]: https://github.com/anomalyco/opencode/blob/v2.5.1/packages/core/src/plugin/agent.ts#L43-L52
[opencode-steps]: https://opencode.ai/docs/agents/#steps
[opencode-request]: https://github.com/anomalyco/opencode/blob/v2.5.1/packages/core/src/session/model-request.ts#L105-L134
[opencode-context]: https://github.com/anomalyco/opencode/blob/v2.5.1/packages/core/src/session/context.ts#L219-L239
[opencode-step-limit]: https://github.com/anomalyco/opencode/blob/v2.5.1/packages/core/src/session/runner/llm.ts#L295-L318
[opencode-stop-step]: https://github.com/anomalyco/opencode/blob/v2.5.1/packages/core/src/session/runner/step.ts#L403-L424
[opencode-output-recovery]: https://github.com/anomalyco/opencode/blob/v2.5.1/packages/core/src/session/runner/llm.ts#L417-L446
[opencode-plugin-events]: https://opencode.ai/docs/build/plugins/migrate-v1/#migrate-events-and-cleanup
[opencode-plugin-sessions]: https://opencode.ai/docs/build/plugins/server/#sessions-1
[opencode-instructions]: https://opencode.ai/docs/instructions/
[opencode-tools]: https://opencode.ai/docs/tools/
[opencode-permissions]: https://opencode.ai/docs/permissions/
[opencode-migration]: https://opencode.ai/docs/migrate-v1/
[opencode-compaction]: https://opencode.ai/docs/compaction/
[opencode-runner]: https://github.com/anomalyco/opencode/blob/v2.5.1/specs/v2/session.md#one-step-may-have-several-physical-attempts
[pi-version]: https://github.com/earendil-works/pi/releases/tag/v1.9.0
[pi-packages]: https://github.com/earendil-works/pi#packages
[pi-config]: https://docs.pi.dev/latest/configuration#context-files
[pi-prompt]: https://github.com/earendil-works/pi/blob/v1.9.0/packages/coding-agent/src/core/system-prompt.ts
[pi-settings]: https://docs.pi.dev/latest/settings
[pi-cli]: https://docs.pi.dev/latest/cli#tools
[pi-grep]: https://github.com/earendil-works/pi/blob/v1.9.0/packages/coding-agent/src/core/tools/grep.ts#L20-L36
[pi-find]: https://github.com/earendil-works/pi/blob/v1.9.0/packages/coding-agent/src/core/tools/find.ts#L26-L37
[pi-read]: https://github.com/earendil-works/pi/blob/v1.9.0/packages/coding-agent/src/core/tools/read.ts
[pi-edit]: https://github.com/earendil-works/pi/blob/v1.9.0/packages/coding-agent/src/core/tools/edit.ts
[pi-windows]: https://docs.pi.dev/latest/windows
[pi-security]: https://docs.pi.dev/latest/security
[pi-extensions]: https://docs.pi.dev/latest/extensions#examples-reference
[pi-loop]: https://docs.pi.dev/latest/how-pi-works#agent-loop
[pi-loop-source]: https://github.com/earendil-works/pi/blob/v1.9.0/packages/agent/src/agent-loop.ts#L213-L328
[pi-cli-settle]: https://github.com/earendil-works/pi/blob/v1.9.0/packages/coding-agent/src/core/agent-session.ts#L879-L927
[pi-settle-hook]: https://docs.pi.dev/latest/extensions#agent_start--agent_end--agent_before_settle--agent_settled
[pi-usage]: https://docs.pi.dev/latest/usage#change-direction
[pi-compaction]: https://docs.pi.dev/latest/compaction
