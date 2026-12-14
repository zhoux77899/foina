# Foina domain context

The Foina context covers running and interacting with agents through Foina's command-line and desktop applications.

## Language

### Agent harness

The environment that connects an agent loop and model access to Foina's tools, permissions, sessions, and user interfaces.

### Runtime

The shared execution layer through which both Foina applications start and interact with agent runs.

### Chat

A user's exchange with an agent in the desktop app. Sending the first message in a draft chat starts a **Session**.

### Session

A unit of continuity that holds the interaction history across one or more agent runs.

### Run

An execution of the agent in response to a request within a session.

### Tool call

A model request for the Runtime to perform one action and return its outcome to the same Run.

### Approval

A user's decision to allow or decline one tool call with the displayed target and arguments.

### Question

A request for information or a decision that pauses a **Run**. The user can answer or skip each question before the same Run continues. An answer grants no tool permissions.

### Skill

A named set of instructions that the user or model can load for a task. A skill directs the agent and grants no tool permissions.
