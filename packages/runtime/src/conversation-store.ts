import { randomUUID } from 'node:crypto'
import type { AgentActivity, AgentToolOutput } from './agent'
import type { AgentModelMessage } from './agent-model'
import type {
  ConversationEvent, ConversationMessage, ConversationSnapshot, ModelFailure, ModelMessage, ModelRef,
  Run, RunStatus, SubmitPrompt, SubmitResult,
} from './conversation'
import { isConversationMessage, RuntimeError, type Session } from './protocol'
import type { openSessionStore } from './sessions'

type SessionStore = ReturnType<typeof openSessionStore>
type RunRow = {
  id: string
  requestId: string
  sessionId: string
  userMessageId: string
  assistantMessageId: string
  connectionId: string
  modelId: string
  status: RunStatus
  failure: ModelFailure | null
  retryOf: string | null
  createdSession: number
}
type ConversationState = { sequence: number; connectionId: string | null; modelId: string | null }
type Accepted = Extract<SubmitResult, { status: 'accepted' }>
const agentHistoryBytes = 80 * 1024
type StartResult =
  | { result: SubmitResult }
  | { result: Accepted; events: ConversationEvent[]; assistantId: string; titlePrompt?: string }

function runFromRow(row: RunRow): Run {
  const { id, requestId, userMessageId, connectionId, modelId, status, failure } = row
  return {
    id, requestId, userMessageId, model: { connectionId, modelId }, status,
    ...(failure === null ? {} : { failure }),
  }
}

function selectedModel(state: ConversationState | undefined): ModelRef | null {
  return state?.connectionId && state.modelId ? { connectionId: state.connectionId, modelId: state.modelId } : null
}

export function openConversationStore(sessions: SessionStore) {
  const { database } = sessions
  database.exec(`
    CREATE TABLE IF NOT EXISTS conversations (
      session_id TEXT PRIMARY KEY REFERENCES sessions (id),
      sequence INTEGER NOT NULL DEFAULT 0,
      connection_id TEXT,
      model_id TEXT
    ) STRICT;
    CREATE TABLE IF NOT EXISTS runs (
      id TEXT PRIMARY KEY,
      request_id TEXT NOT NULL UNIQUE,
      session_id TEXT NOT NULL REFERENCES sessions (id),
      user_message_id TEXT NOT NULL,
      assistant_message_id TEXT NOT NULL,
      connection_id TEXT NOT NULL,
      model_id TEXT NOT NULL,
      status TEXT NOT NULL CHECK (status IN ('running', 'completed', 'failed', 'canceled', 'interrupted')),
      failure TEXT,
      retry_of TEXT REFERENCES runs (id),
      created_session INTEGER NOT NULL
    ) STRICT;
    CREATE UNIQUE INDEX IF NOT EXISTS runs_one_active_per_session ON runs (session_id) WHERE status = 'running';
    CREATE INDEX IF NOT EXISTS runs_by_session ON runs (session_id);
    CREATE TABLE IF NOT EXISTS messages (
      id TEXT PRIMARY KEY,
      session_id TEXT NOT NULL REFERENCES sessions (id),
      run_id TEXT NOT NULL REFERENCES runs (id),
      role TEXT NOT NULL CHECK (role IN ('user', 'assistant')),
      text TEXT NOT NULL
    ) STRICT;
    CREATE INDEX IF NOT EXISTS messages_by_session ON messages (session_id);
    CREATE TABLE IF NOT EXISTS message_chunks (
      message_id TEXT NOT NULL REFERENCES messages (id),
      sequence INTEGER NOT NULL,
      text TEXT NOT NULL,
      PRIMARY KEY (message_id, sequence)
    ) STRICT;
    CREATE TABLE IF NOT EXISTS agent_activities (
      id TEXT PRIMARY KEY,
      session_id TEXT NOT NULL REFERENCES sessions (id),
      run_id TEXT NOT NULL REFERENCES runs (id),
      activity TEXT NOT NULL,
      output TEXT
    ) STRICT;
    CREATE INDEX IF NOT EXISTS agent_activities_by_session ON agent_activities (session_id);
    CREATE INDEX IF NOT EXISTS agent_activities_by_run ON agent_activities (run_id);
    CREATE TABLE IF NOT EXISTS agent_transcripts (
      run_id TEXT PRIMARY KEY REFERENCES runs (id),
      messages TEXT NOT NULL
    ) STRICT;
    CREATE TABLE IF NOT EXISTS trusted_agent_projects (
      workspace_path TEXT PRIMARY KEY
    ) STRICT;
  `)

  const runColumns = `id, request_id AS requestId, session_id AS sessionId,
    user_message_id AS userMessageId, assistant_message_id AS assistantMessageId,
    connection_id AS connectionId, model_id AS modelId, status, failure,
    retry_of AS retryOf, created_session AS createdSession`
  const messageColumns = `id, run_id AS runId, role, text || IFNULL((
    SELECT group_concat(text, '' ORDER BY sequence) FROM message_chunks WHERE message_id = messages.id
  ), '') AS text`
  const listRuns = database.prepare(`SELECT ${runColumns} FROM runs WHERE session_id = ? ORDER BY rowid`)
  const listActive = database.prepare(`SELECT ${runColumns} FROM runs WHERE status = 'running'`)
  const findRun = database.prepare(`SELECT ${runColumns} FROM runs WHERE id = ?`)
  const findRequest = database.prepare(`SELECT ${runColumns} FROM runs WHERE request_id = ?`)
  const latestRun = database.prepare(`SELECT ${runColumns} FROM runs WHERE session_id = ? ORDER BY rowid DESC LIMIT 1`)
  const activeRun = database.prepare("SELECT id FROM runs WHERE session_id = ? AND status = 'running'")
  const findMessage = database.prepare(`SELECT ${messageColumns} FROM messages WHERE id = ?`)
  const listMessages = database.prepare(`SELECT ${messageColumns} FROM messages WHERE session_id = ? ORDER BY rowid`)
  const insertRun = database.prepare(`
    INSERT INTO runs (id, request_id, session_id, user_message_id, assistant_message_id,
      connection_id, model_id, status, retry_of, created_session) VALUES (?, ?, ?, ?, ?, ?, ?, 'running', ?, ?)
  `)
  const insertMessage = database.prepare('INSERT INTO messages (id, session_id, run_id, role, text) VALUES (?, ?, ?, ?, ?)')
  const insertChunk = database.prepare('INSERT INTO message_chunks (message_id, sequence, text) VALUES (?, ?, ?)')
  const removeChunks = database.prepare('DELETE FROM message_chunks WHERE message_id = ?')
  const writeText = database.prepare('UPDATE messages SET text = ? WHERE id = ?')
  const finishRun = database.prepare('UPDATE runs SET status = ?, failure = ? WHERE id = ?')
  const advanceAssistant = database.prepare('UPDATE runs SET assistant_message_id = ? WHERE id = ?')
  const listActivities = database.prepare('SELECT activity FROM agent_activities WHERE session_id = ? ORDER BY rowid')
  const runActivities = database.prepare('SELECT activity, output FROM agent_activities WHERE run_id = ? ORDER BY rowid')
  const findOutput = database.prepare('SELECT output FROM agent_activities WHERE session_id = ? AND id = ?')
  const writeActivity = database.prepare(`
    INSERT INTO agent_activities (id, session_id, run_id, activity, output) VALUES (?, ?, ?, ?, ?)
    ON CONFLICT (id) DO UPDATE SET activity = excluded.activity, output = COALESCE(excluded.output, agent_activities.output)
  `)
  const writeTranscript = database.prepare(`
    INSERT INTO agent_transcripts (run_id, messages) VALUES (?, ?)
    ON CONFLICT (run_id) DO UPDATE SET messages = excluded.messages
  `)
  const isProjectTrusted = database.prepare('SELECT 1 FROM trusted_agent_projects WHERE workspace_path = ?')
  const trustProject = database.prepare('INSERT OR IGNORE INTO trusted_agent_projects (workspace_path) VALUES (?)')
  const distrustProject = database.prepare('DELETE FROM trusted_agent_projects WHERE workspace_path = ?')
  const readState = database.prepare(`
    SELECT sequence, connection_id AS connectionId, model_id AS modelId FROM conversations WHERE session_id = ?
  `)
  const advance = database.prepare(`
    INSERT INTO conversations (session_id, sequence) VALUES (?, 1)
    ON CONFLICT (session_id) DO UPDATE SET sequence = sequence + 1 RETURNING sequence
  `)
  const storeModel = database.prepare(`
    INSERT INTO conversations (session_id, connection_id, model_id) VALUES (?, ?, ?)
    ON CONFLICT (session_id) DO UPDATE SET connection_id = excluded.connection_id, model_id = excluded.model_id
  `)
  const completedHistory = database.prepare(`
    SELECT user.text AS prompt, assistant.text AS answer
    FROM runs JOIN messages AS user ON user.id = runs.user_message_id
              JOIN messages AS assistant ON assistant.id = runs.assistant_message_id
    WHERE runs.session_id = ? AND runs.status = 'completed' ORDER BY runs.rowid
  `)
  const priorAgentRuns = database.prepare(`
    SELECT runs.id, runs.status, user.text AS prompt,
      assistant.text AS answer, agent_transcripts.messages AS transcript
    FROM runs JOIN messages AS user ON user.id = runs.user_message_id
              JOIN messages AS assistant ON assistant.id = runs.assistant_message_id
              LEFT JOIN agent_transcripts ON agent_transcripts.run_id = runs.id
    WHERE runs.session_id = ? AND runs.status != 'running' ORDER BY runs.rowid DESC
  `)

  function transaction<T>(operation: () => T): T {
    database.exec('BEGIN IMMEDIATE')
    try {
      const result = operation()
      database.exec('COMMIT')
      return result
    } catch (error) {
      database.exec('ROLLBACK')
      throw error
    }
  }

  function sessionById(id: string): Session {
    const session = sessions.openSession(id)
    if (!session) throw new RuntimeError('invalid-request')
    return session
  }

  function state(id: string): ConversationState | undefined {
    return readState.get(id) as ConversationState | undefined
  }

  function nextSequence(sessionId: string): number {
    return advance.get(sessionId)!.sequence as number
  }

  function addMessage(sessionId: string, message: ConversationMessage): void {
    insertMessage.run(message.id, sessionId, message.runId, message.role, message.text)
  }

  function messageById(id: string): ConversationMessage {
    const message = findMessage.get(id)
    if (!isConversationMessage(message)) throw new RuntimeError('storage')
    return message
  }

  function compactMessage(id: string) {
    writeText.run(messageById(id).text, id)
    removeChunks.run(id)
  }

  function saveActivity(sessionId: string, activity: AgentActivity, output?: AgentToolOutput): ConversationEvent {
    writeActivity.run(activity.id, sessionId, activity.runId, JSON.stringify(activity), output ? JSON.stringify(output) : null)
    return { sequence: nextSequence(sessionId), type: 'activity', activity }
  }

  function finalize(row: RunRow, status: Exclude<RunStatus, 'running'>, failure: ModelFailure | null): ConversationEvent[] {
    compactMessage(row.assistantMessageId)
    const events: ConversationEvent[] = []
    for (const item of runActivities.all(row.id)) {
      const activity = JSON.parse(item.activity as string) as AgentActivity
      if (activity.kind === 'tool' && activity.status === 'pending') {
        events.push(saveActivity(row.sessionId, { ...activity, status: 'expired' }))
      } else if (activity.status === 'running') {
        events.push(saveActivity(row.sessionId, { ...activity, status: 'interrupted' }))
      }
    }
    finishRun.run(status, failure, row.id)
    events.push({
      sequence: nextSequence(row.sessionId), type: 'run',
      run: runFromRow({ ...row, status, failure }), messages: [],
    })
    return events
  }

  function start(input: SubmitPrompt, fallback: ModelRef | null): StartResult {
    return transaction(() => {
      const existing = findRequest.get(input.requestId) as RunRow | undefined
      if (existing) {
        const session = sessionById(existing.sessionId)
        const matchesTarget = 'sessionId' in input
          ? !existing.createdSession && input.sessionId === existing.sessionId
          : Boolean(existing.createdSession) && input.workspacePath === session.workspacePath
        const original = messageById(existing.userMessageId)
        if (!matchesTarget || existing.retryOf !== (input.retryRunId ?? null)
          || (!existing.retryOf && input.text !== original.text)
          || (input.model && (input.model.connectionId !== existing.connectionId || input.model.modelId !== existing.modelId))) {
          throw new RuntimeError('invalid-request')
        }
        return { result: { status: 'accepted', session, run: runFromRow(existing) } }
      }

      let session = 'sessionId' in input ? sessionById(input.sessionId) : null
      if (session) {
        const active = activeRun.get(session.id)
        if (active) return { result: { status: 'busy', runId: active.id as string } }
      }
      const previous = input.retryRunId && session ? latestRun.get(session.id) as RunRow | undefined : undefined
      if (input.retryRunId && (!previous || previous.id !== input.retryRunId || previous.status === 'completed')) {
        throw new RuntimeError('invalid-request')
      }
      const currentModel = session && selectedModel(state(session.id))
      const model = input.model ?? currentModel ?? fallback
      if (!model) return { result: { status: 'failed', reason: 'model-required' } }

      const isDraft = session === null
      if ('workspacePath' in input) session = sessions.insertSession(input.workspacePath, input.text)
      if (!session) throw new RuntimeError('invalid-request')
      const id = randomUUID()
      const userMessageId = previous?.userMessageId ?? randomUUID()
      const assistantId = randomUUID()
      const run: Run = { id, requestId: input.requestId, userMessageId, model, status: 'running' }
      insertRun.run(id, input.requestId, session.id, userMessageId, assistantId,
        model.connectionId, model.modelId, previous?.id ?? null, Number(isDraft))
      storeModel.run(session.id, model.connectionId, model.modelId)

      const messages: ConversationMessage[] = []
      if (!previous) messages.push({ id: userMessageId, runId: id, role: 'user', text: input.text })
      messages.push({ id: assistantId, runId: id, role: 'assistant', text: '' })
      for (const message of messages) addMessage(session.id, message)
      const events: ConversationEvent[] = [{ sequence: nextSequence(session.id), type: 'run', run, messages }]
      if (!isDraft && (currentModel?.connectionId !== model.connectionId || currentModel.modelId !== model.modelId)) {
        events.push({ sequence: nextSequence(session.id), type: 'model', model })
      }
      return {
        result: { status: 'accepted', session, run },
        events, assistantId,
        ...(isDraft ? { titlePrompt: input.text } : {}),
      }
    })
  }

  transaction(() => {
    for (const row of listActive.all() as RunRow[]) finalize(row, 'interrupted', null)
  })

  return {
    start,
    model: (sessionId: string) => selectedModel(state(sessionId)),
    snapshot(id: string): ConversationSnapshot {
      const session = sessionById(id)
      const current = state(id)
      const messages: unknown[] = listMessages.all(id)
      if (!messages.every(isConversationMessage)) throw new RuntimeError('storage')
      return {
        session, model: selectedModel(current), sequence: current?.sequence ?? 0,
        messages, activities: listActivities.all(id).map(({ activity }) => JSON.parse(activity as string) as AgentActivity),
        runs: (listRuns.all(id) as RunRow[]).map(runFromRow),
      }
    },
    history(sessionId: string, userMessageId: string): ModelMessage[] {
      const pairs = completedHistory.all(sessionId) as { prompt: string; answer: string }[]
      const history = pairs.flatMap<ModelMessage>(({ prompt, answer }) => [
        { role: 'user', text: prompt }, { role: 'assistant', text: answer },
      ])
      const message = messageById(userMessageId)
      history.push({ role: 'user', text: message.text })
      return history
    },
    agentHistory(sessionId: string, userMessageId: string): AgentModelMessage[] {
      const groups: AgentModelMessage[][] = []
      let bytes = 0
      for (const item of priorAgentRuns.iterate(sessionId)) {
        const transcript = item.transcript ? JSON.parse(item.transcript as string) as AgentModelMessage[] : []
        if (!transcript.length && item.status === 'completed') {
          transcript.push({ role: 'assistant', text: item.answer as string, calls: [] })
        }
        if (item.status !== 'completed') {
          const recorded = new Set(transcript.filter((message) => message.role === 'tool').map((message) => message.activityId))
          for (const entry of runActivities.iterate(item.id as string)) {
            if (!entry.output) continue
            const { text } = JSON.parse(entry.output as string) as AgentToolOutput
            const activity = JSON.parse(entry.activity as string) as AgentActivity
            if (activity.kind === 'tool' && !recorded.has(activity.id)) transcript.push({
              role: 'assistant', calls: [], text: `Previously approved ${activity.tool.action} result:\n${text}`,
            })
          }
        }
        if (!transcript.length) continue
        const group: AgentModelMessage[] = [{ role: 'user', text: item.prompt as string }, ...transcript]
        const modelHistory = group.map((message) => message.role === 'assistant'
          ? { role: message.role, text: message.text, calls: message.calls } : message)
        bytes += Buffer.byteLength(JSON.stringify(modelHistory))
        if (bytes > agentHistoryBytes && groups.length) break
        groups.push(group)
      }
      return [...groups.reverse().flat(), { role: 'user', text: messageById(userMessageId).text }]
    },
    saveTranscript(sessionId: string, runId: string, messages: AgentModelMessage[]): void {
      if (activeRun.get(sessionId)?.id === runId) writeTranscript.run(runId, JSON.stringify(messages))
    },
    nextAssistant(sessionId: string, runId: string): Extract<ConversationEvent, { type: 'message' }> | undefined {
      const row = findRun.get(runId) as RunRow | undefined
      if (!row || row.sessionId !== sessionId || row.status !== 'running') return undefined
      return transaction(() => {
        compactMessage(row.assistantMessageId)
        const message: ConversationMessage = { id: randomUUID(), runId, role: 'assistant', text: '' }
        addMessage(sessionId, message)
        advanceAssistant.run(message.id, runId)
        return { sequence: nextSequence(sessionId), type: 'message', message }
      })
    },
    activity(sessionId: string, activity: AgentActivity, output?: AgentToolOutput): ConversationEvent | undefined {
      if (activeRun.get(sessionId)?.id !== activity.runId) return undefined
      return transaction(() => saveActivity(sessionId, activity, output))
    },
    output(sessionId: string, activityId: string): AgentToolOutput | null {
      sessionById(sessionId)
      const row = findOutput.get(sessionId, activityId)
      return row?.output ? JSON.parse(row.output as string) as AgentToolOutput : null
    },
    projectTrusted: (workspacePath: string) => Boolean(isProjectTrusted.get(workspacePath)),
    setProjectTrust(workspacePath: string, trusted: boolean): void {
      if (trusted) trustProject.run(workspacePath)
      else distrustProject.run(workspacePath)
    },
    append(sessionId: string, runId: string, assistantId: string, text: string): ConversationEvent | undefined {
      if (activeRun.get(sessionId)?.id !== runId) return undefined
      return transaction(() => {
        const sequence = nextSequence(sessionId)
        insertChunk.run(assistantId, sequence, text)
        return { sequence, type: 'text', messageId: assistantId, text }
      })
    },
    finish(sessionId: string, runId: string, status: Exclude<RunStatus, 'running'>, failure: ModelFailure | null = null) {
      const row = findRun.get(runId) as RunRow | undefined
      if (!row || row.sessionId !== sessionId || row.status !== 'running') return undefined
      return transaction(() => finalize(row, status, failure))
    },
    title(sessionId: string, title: string): ConversationEvent {
      return transaction(() => {
        sessions.updateTitle(sessionId, title)
        return { sequence: nextSequence(sessionId), type: 'title', title }
      })
    },
    setModel(sessionId: string, model: ModelRef): ConversationEvent | undefined {
      sessionById(sessionId)
      const current = selectedModel(state(sessionId))
      if (current?.connectionId === model.connectionId && current.modelId === model.modelId) return undefined
      return transaction(() => {
        storeModel.run(sessionId, model.connectionId, model.modelId)
        return { sequence: nextSequence(sessionId), type: 'model', model }
      })
    },
  }
}
