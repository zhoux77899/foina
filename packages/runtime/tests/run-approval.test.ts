import { expect, test } from 'bun:test'
import { mkdtemp, realpath, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { AgentModelMessage } from '../src/agent-model'
import { prepareAgentTool } from '../src/agent-tools'
import { openConversationStore } from '../src/conversation-store'
import type { ConversationSnapshot, ModelRef, ModelService } from '../src/conversation'
import { createRunService } from '../src/run-service'
import { openSessionStore } from '../src/sessions'

test('the Run reads once only after its exact approval and returns each outcome to the model', async () => {
  const directory = await realpath(await mkdtemp(join(tmpdir(), 'foina-run-approval-')))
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
        async turn({ messages }, _signal, emit) {
          const last = messages.at(-1)
          if (last?.role === 'tool') {
            received.push(last)
            emit({ type: 'thinking', delta: 'Checking the approved result.' })
            emit({ type: 'text', delta: 'Received the result.' })
            return { role: 'assistant', calls: [], text: 'Received the result.' }
          }
          return { role: 'assistant', text: '', calls: [{ id: 'one-read', name: 'read_file', arguments: { path: 'README.md' } }] }
        },
      }
    },
    setRecentModel: async () => {},
  }
  const runs = createRunService(openConversationStore(sessions), models, async (...input) => {
    const prepared = await prepareAgentTool(...input)
    return {
      details: prepared.details,
      execute(signal) {
        reads += 1
        return prepared.execute(signal)
      },
    }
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
    await writeFile(join(directory, 'README.md'), 'read-count marker', 'utf8')
    const declined = await runs.submit({ workspacePath: directory, requestId: 'denied', text: 'Read it', model })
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
  } finally {
    runs.close()
    sessions.close()
    await rm(directory, { recursive: true, force: true })
  }
})
