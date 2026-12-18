# Share Session execution and observation across clients

A terminal can join a desktop Run after the first reply fragment. Either client can start the next Run, respond to an Approval or Question, or leave while work continues. The first client to launch must not determine how the agent behaves.

Both builds use [the same worker](../../packages/runtime/src/worker.ts). The CLI launches it with Node.js and the desktop with Electron in Node mode. The [Runtime client](../../packages/runtime/src/client.ts) finds the existing process first. This keeps the CLI independent of the Electron build while preserving [one Runtime per user](0001-local-runtime-and-session-storage.md). Changes to execution, tools and completion review belong in the [Run service](../../packages/runtime/src/run-service.ts) and its dependencies. A running worker keeps its loaded code until it exits.

A draft stays local until the first accepted submission. The CLI checks a requested Session against the canonical workspace directory before subscribing. Both clients take their history from the initial snapshot, then apply ordered events through [the same conversation update function](../../packages/runtime/src/conversation.ts). A submission acknowledgement identifies the Run. The observation provides the messages, including any text already committed before the client subscribed.

The terminal uses Pi for editing and rendering. It sends cancellation with the displayed Run ID and decisions with the displayed activity ID. The Runtime accepts the first valid decision and enforces the [tool policy](0004-review-run-completion-and-use-project-scope.md) at execution. Closing a client ends its subscription. The other client can still complete the same Run.

The [offline exchange tests](../../apps/desktop/tests/desktop.test.mjs) start each client first in turn and compare the histories, IDs and outcomes in real CLI and Electron processes.

[RFC #1](https://github.com/zhoux77899/foina/issues/1) · [Issue #8](https://github.com/zhoux77899/foina/issues/8)
