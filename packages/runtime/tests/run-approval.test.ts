import { expect, test } from 'bun:test'
import { mkdir, mkdtemp, realpath, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { AgentModelMessage } from '../src/agent-model'
import { prepareAgentTool } from '../src/agent-tools'
import { openConversationStore } from '../src/conversation-store'
import type { ConversationSnapshot, ModelRef, ModelService, Run } from '../src/conversation'
import { createRunService } from '../src/run-service'
import { openSessionStore } from '../src/sessions'

test('the Run reads once only after its exact approval and returns each outcome to the model', async () => {
  const directory = await realpath(await mkdtemp(join(tmpdir(), 'foina-run-approval-')))
  const workspace = join(directory, 'workspace')
  const outside = join(directory, 'README.md')
  const sessions = openSessionStore(directory)
  let reads = 0
  const received: AgentModelMessage[] = []
  const model: ModelRef = { connectionId: 'test-provider', modelId: 'test-model' }
  const models: ModelService = {
    configuration: () => ({ connections: [], recentModel: model }),
    execute: async () => ({ status: 'success' }),
    async resolve() {
      return {
        async *stream() { yield 'Read once' },
        async turn({ messages, tools }, _signal, emit) {
          if (!tools.length) return { role: 'assistant', calls: [], text: '{"decision":"finish"}', stopReason: 'stop' }
          const last = messages.at(-1)
          if (last?.role === 'tool') {
            received.push(last)
            emit({ type: 'thinking', delta: 'Checking the approved result.' })
            emit({ type: 'text', delta: 'Received the result.' })
            return { role: 'assistant', calls: [], text: 'Received the result.', stopReason: 'stop' }
          }
          return { role: 'assistant', text: '', stopReason: 'tool-use', calls: [{ id: 'one-read', name: 'read_file', arguments: { path: outside } }] }
        },
      }
    },
    setRecentModel: async () => {},
  }
  const runs = createRunService(openConversationStore(sessions), models, {
    async prepareTool(...input) {
      const prepared = await prepareAgentTool(...input)
      return {
        ...prepared,
        execute(signal) {
          reads += 1
          return prepared.execute(signal)
        },
      }
    },
  })

  async function until<T>(sessionId: string, select: (snapshot: ConversationSnapshot) => T | undefined): Promise<T> {
    const signal = AbortSignal.timeout(2000)
    for (;;) {
      signal.throwIfAborted()
      const observation = runs.observe(sessionId, () => {})
      observation.unsubscribe()
      const match = select(observation.snapshot)
      if (match !== undefined) return match
      await Bun.sleep(5)
    }
  }

  try {
    await mkdir(workspace)
    await writeFile(join(workspace, '.git'), 'gitdir: ../metadata\n', 'utf8')
    await writeFile(outside, 'read-count marker', 'utf8')
    const declined = await runs.submit({ workspacePath: workspace, requestId: 'denied', text: 'Read it', model })
    if (declined.status !== 'accepted') throw new Error('Run not accepted')
    const sessionId = declined.session.id
    const deniedCall = await until(sessionId, (snapshot) => snapshot.activities.find(({ status }) => status === 'pending'))
    expect(reads).toBe(0)
    expect(runs.answerApproval(sessionId, deniedCall.id, 'deny')).toEqual({ status: 'accepted' })
    await until(sessionId, (snapshot) => snapshot.runs.find(({ id, status }) => id === declined.run.id && status === 'completed'))
    expect(reads).toBe(0)
    expect(received[0]).toMatchObject({ role: 'tool', isError: true, text: 'The user denied this tool call.' })

    const allowed = await runs.submit({ sessionId, requestId: 'allowed', text: 'Read it now', model })
    if (allowed.status !== 'accepted') throw new Error('Run not accepted')
    const allowedCall = await until(sessionId, (snapshot) => snapshot.activities.find(({ status }) => status === 'pending'))
    expect(reads).toBe(0)
    expect(runs.answerApproval(sessionId, deniedCall.id, 'approve')).toEqual({ status: 'stale' })
    expect(runs.answerApproval(sessionId, allowedCall.id, 'approve')).toEqual({ status: 'accepted' })
    expect(runs.answerApproval(sessionId, allowedCall.id, 'approve')).toEqual({ status: 'stale' })
    await until(sessionId, (snapshot) => snapshot.runs.find(({ id, status }) => id === allowed.run.id && status === 'completed'))
    expect(reads).toBe(1)
    expect(received[1]).toMatchObject({ role: 'tool', isError: false, text: 'read-count marker' })
    const restored = openConversationStore(sessions).snapshot(sessionId)
    const summary = restored.activities.find(({ kind, runId }) => kind === 'thinking' && runId === allowed.run.id)
    expect(summary).toMatchObject({ status: 'completed', summary: 'Checking the approved result.' })
    expect(restored.messages.at(-1)?.text).toBe('Received the result.')

    const canceled = await runs.submit({ sessionId, requestId: 'canceled', text: 'Read it again', model })
    if (canceled.status !== 'accepted') throw new Error('Run not accepted')
    const pending = await until(sessionId, (snapshot) => snapshot.activities.find(({ status }) => status === 'pending'))
    expect(await runs.cancel(sessionId, canceled.run.id)).toBe(true)
    expect(runs.answerApproval(sessionId, pending.id, 'approve')).toEqual({ status: 'stale' })
    expect(openConversationStore(sessions).snapshot(sessionId).activities.find(({ id }) => id === pending.id)?.status).toBe('expired')
    expect(reads).toBe(1)
  } finally {
    runs.close()
    sessions.close()
    await rm(directory, { recursive: true, force: true })
  }
})

test.each([
  ['25 tool rounds', 25, 1],
  ['50 tool calls in two rounds', 2, 25],
])('the Run completes after %s', async (_scenario, rounds, callsPerRound) => {
  const directory = await realpath(await mkdtemp(join(tmpdir(), 'foina-run-tools-')))
  const sessions = openSessionStore(directory)
  const store = openConversationStore(sessions)
  const model: ModelRef = { connectionId: 'test-provider', modelId: 'test-model' }
  let received: Extract<AgentModelMessage, { role: 'tool' }>[] = []
  let modelTurns = 0
  const models: ModelService = {
    configuration: () => ({ connections: [], recentModel: model }),
    execute: async () => ({ status: 'success' }),
    async resolve() {
      return {
        async *stream() { yield 'Read many times' },
        async turn({ messages, tools }, _signal, emit) {
          if (!tools.length) return { role: 'assistant', calls: [], text: '{"decision":"finish"}', stopReason: 'stop' }
          const round = modelTurns++
          if (round === rounds) {
            received = messages.filter((message) => message.role === 'tool')
            emit({ type: 'text', delta: 'All reads completed.' })
            return { role: 'assistant', calls: [], text: 'All reads completed.', stopReason: 'stop' }
          }
          const calls = Array.from({ length: callsPerRound }, (_, index) => ({
            id: `read-${round}-${index}`, name: 'read_file', arguments: { path: 'README.md' },
          }))
          return { role: 'assistant', calls, text: '', stopReason: 'tool-use' }
        },
      }
    },
    setRecentModel: async () => {},
  }
  const runs = createRunService(store, models)
  const terminal = Promise.withResolvers<Run>()
  let timeout: ReturnType<typeof setTimeout> | undefined

  try {
    await writeFile(join(directory, 'README.md'), 'read marker', 'utf8')
    const { id: sessionId } = await sessions.createSession(directory, 'Read many times')
    let terminalEvents = 0
    const observation = runs.observe(sessionId, (event) => {
      if (event.type === 'run' && event.run.status !== 'running') {
        terminalEvents += 1
        terminal.resolve(event.run)
      }
    })
    const submitted = await runs.submit({ sessionId, requestId: 'read-many', text: 'Read it repeatedly', model })
    if (submitted.status !== 'accepted') throw new Error('Run not accepted')
    timeout = setTimeout(() => terminal.reject(new Error('Run did not settle')), 4_000)
    expect(await terminal.promise).toMatchObject({ id: submitted.run.id, status: 'completed' })
    observation.unsubscribe()
    const snapshot = store.snapshot(sessionId)
    expect(terminalEvents).toBe(1)
    expect(snapshot.activities).toHaveLength(rounds * callsPerRound)
    expect(snapshot.activities.every((activity) => activity.kind === 'tool'
      && activity.approval === 'automatic' && activity.status === 'succeeded')).toBe(true)
    expect(received).toHaveLength(rounds * callsPerRound)
    expect(received.every(({ isError, text }) => !isError && text === 'read marker')).toBe(true)
    expect(snapshot.messages.at(-1)?.text).toBe('All reads completed.')
  } finally {
    clearTimeout(timeout)
    runs.close()
    sessions.close()
    await rm(directory, { recursive: true, force: true })
  }
})
