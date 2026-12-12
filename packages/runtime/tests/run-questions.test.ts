import { expect, test } from 'bun:test'
import { mkdir, mkdtemp, readFile, realpath, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { AgentAnswer, AgentQuestion } from '../src/agent'
import type { AgentToolCall, AgentTurnInput } from '../src/agent-model'
import { answersMatchQuestions, isAgentAnswers, isAgentQuestions } from '../src/agent-questions'
import { openConversationStore } from '../src/conversation-store'
import type { ConversationSnapshot, ModelService } from '../src/conversation'
import { createRunService } from '../src/run-service'
import { openSessionStore } from '../src/sessions'

const questions: AgentQuestion[] = [
  { question: 'Which target?', options: [{ label: 'Preview', recommended: true }, { label: 'Local' }] },
  { question: 'Which checks?', multiple: true, options: [{ label: 'Lint' }, { label: 'Tests', description: 'Unit tests' }] },
  { question: 'What name?' },
  { question: 'What color?', options: [{ label: 'Green', recommended: true }] },
]
const answers: AgentAnswer[] = [
  { selected: [1] }, { selected: [1, 0], text: 'Build' }, { selected: [], text: 'Local fixture' }, { skipped: true },
]
const ask = { id: 'clarify', name: 'ask_question', arguments: { questions } }

async function fixture(...rounds: AgentToolCall[][]) {
  const directory = await realpath(await mkdtemp(join(tmpdir(), 'foina-questions-')))
  const workspace = join(directory, 'workspace')
  await mkdir(workspace)
  await writeFile(join(workspace, '.git'), 'gitdir: ../metadata\n')
  const sessions = openSessionStore(directory)
  const store = openConversationStore(sessions)
  const { id: sessionId } = await sessions.createSession(workspace, 'Questions')
  const work: AgentTurnInput[] = []
  const reviews: AgentTurnInput[] = []
  const model = { connectionId: 'questions', modelId: 'fixture' }
  const models: ModelService = {
    configuration: () => ({ connections: [], recentModel: model }),
    execute: async () => ({ status: 'success' }),
    setRecentModel: async () => {},
    resolve: async () => ({
      async *stream() { yield 'Title' },
      async turn(input, _signal, emit) {
        if (!input.tools.length) {
          reviews.push(input)
          return { role: 'assistant', stopReason: 'stop', text: '{"decision":"finish"}', calls: [] }
        }
        work.push(structuredClone(input))
        const calls = rounds.shift()
        if (calls) return { role: 'assistant', stopReason: 'tool-use', text: '', calls }
        emit({ type: 'text', delta: 'Done' })
        return { role: 'assistant', stopReason: 'stop', text: 'Done', calls: [] }
      },
    }),
  }
  const runs = createRunService(store, models)
  const submit = () => runs.submit({ sessionId, model, requestId: crypto.randomUUID(), text: 'Clarify and verify' })
  async function until<T>(find: (snapshot: ConversationSnapshot) => T | undefined): Promise<T> {
    const signal = AbortSignal.timeout(4_000)
    for (;;) {
      signal.throwIfAborted()
      const result = find(store.snapshot(sessionId))
      if (result !== undefined) return result
      await Bun.sleep(5)
    }
  }
  return {
    directory, workspace, sessionId, runs, work, reviews, submit, sessions,
    snapshot: () => store.snapshot(sessionId),
    async start() {
      const response = await submit()
      if (response.status !== 'accepted') throw new Error('Expected the Run to start')
      return response.run
    },
    restart() {
      runs.close()
      return openConversationStore(sessions)
    },
    pending: () => until(({ activities }) => activities.find(({ status }) => status === 'pending')),
    terminal: () => until(({ runs }) => runs.find(({ status }) => status !== 'running')),
    async close() {
      runs.close()
      sessions.close()
      await rm(directory, { recursive: true, force: true })
    },
  }
}

test('validates question and answer shapes, bounds, and choices without choosing a default', () => {
  expect(isAgentQuestions(questions)).toBe(true)
  expect(isAgentAnswers(answers)).toBe(true)
  expect(answersMatchQuestions(questions, answers)).toBe(true)
  expect(answersMatchQuestions([questions[0]], [{ selected: [], text: 'Other' }])).toBe(true)
  for (const invalid of [
    [], [...questions, questions[0]], [{ question: ' ' }], [{ question: '🧪'.repeat(513) }],
    [{ question: 'Q', options: [] }], [{ question: 'Q', options: [{ label: 'A' }, { label: ' A ' }] }],
    [{ question: 'Q', options: [{ label: 'A', recommended: 'yes' }] }],
    [{ question: 'Q', options: [{ label: 'A', description: 'a'.repeat(1025) }] }],
    [{ question: 'Q', multiple: 1 }], [{ question: 'Q', default: 0 }],
  ]) expect(isAgentQuestions(invalid)).toBe(false)
  for (const invalid of [
    [], [...answers, answers[0]], [{ skipped: false }], [{ skipped: true, selected: [0] }],
    [{ selected: [] }], [{ selected: [], text: ' ' }], [{ selected: [], text: '🧪'.repeat(1025) }],
    [{ selected: [0, 0] }], [{ selected: [-1] }], [{ selected: [1.5] }], [{ selected: ['1'] }],
  ]) expect(isAgentAnswers(invalid)).toBe(false)
})

test('one answer resumes the same Run and reaches review even after a large tool result', async () => {
  const f = await fixture([ask], [{ id: 'read', name: 'read_file', arguments: { path: 'large.txt' } }])
  const { sessionId, runs } = f
  try {
    await writeFile(join(f.workspace, 'large.txt'), 'x'.repeat(64 * 1024))
    const run = await f.start()
    const pending = await f.pending()
    expect(pending).toMatchObject({ kind: 'question', questions, status: 'pending', runId: run.id })
    expect(f.work[0].tools.some(({ name }) => name === 'ask_question')).toBe(true)
    expect(await f.submit()).toEqual({ status: 'busy', runId: run.id })
    expect(runs.answerApproval(sessionId, pending.id, 'approve')).toEqual({ status: 'stale' })
    expect(runs.answerQuestion('another-session', pending.id, answers)).toEqual({ status: 'stale' })
    for (const invalid of [
      answers.slice(1), [{ selected: [2] }, ...answers.slice(1)], [{ selected: [0, 1] }, ...answers.slice(1)],
      [{ selected: [0], text: 'Other' }, ...answers.slice(1)], [...answers.slice(0, 2), { selected: [0] }, answers[3]],
    ]) expect(() => runs.answerQuestion(sessionId, pending.id, invalid)).toThrow('invalid-request')
    const reconnected = runs.observe(sessionId, () => {})
    expect(reconnected.snapshot.activities).toEqual([pending])
    reconnected.unsubscribe()
    expect(f.work).toHaveLength(1)
    expect(f.reviews).toHaveLength(0)
    expect(runs.answerQuestion(sessionId, pending.id, answers)).toEqual({ status: 'accepted' })
    expect(runs.answerQuestion(sessionId, pending.id, answers)).toEqual({ status: 'stale' })
    expect(await f.terminal()).toMatchObject({ id: run.id, status: 'completed' })
    expect(f.snapshot().activities[0]).toMatchObject({ id: pending.id, status: 'answered', answers })
    expect(f.snapshot().messages.filter(({ role }) => role === 'user')).toHaveLength(1)
    const result = f.work[1].messages.at(-1)!
    expect(result).toMatchObject({ role: 'tool', name: 'ask_question', callId: 'clarify', activityId: pending.id, isError: false })
    expect(JSON.parse(result.text)).toEqual([
      { question: 'Which target?', selected: ['Local'] },
      { question: 'Which checks?', selected: ['Tests', 'Lint'], text: 'Build' },
      { question: 'What name?', selected: [], text: 'Local fixture' },
      { question: 'What color?', skipped: true },
    ])
    const review = f.reviews[0]
    const { evidence } = JSON.parse(review.messages[0].text)
    expect(evidence.answers[0].text).toBe(result.text)
    expect(evidence.recentTools[0].tool).toBe('read_file')
    expect(Buffer.byteLength(JSON.stringify(evidence))).toBeLessThanOrEqual(80 * 1024)
    expect(review.systemPrompt).toContain('skipped question')
  } finally {
    await f.close()
  }
})

test('review preserves each answer and skip when escaping a question batch exceeds the evidence budget', async () => {
  const escaped = '\u0001"\\'.repeat(670)
  const options = Array.from({ length: 8 }, (_, i) => ({ label: `Choice ${i} ${escaped.slice(0, 240)}` }))
  const batch = questions.map((_, i) => ({ question: `Question ${i} ${escaped}`, options, multiple: true }))
  const responses: AgentAnswer[] = batch.map((_, i) => i === 3
    ? { skipped: true } : { selected: options.map((_, j) => j), text: `Answer ${i} ${escaped.repeat(2)}` })
  const f = await fixture([{ ...ask, arguments: { questions: batch } }])
  try {
    await f.start()
    const pending = await f.pending()
    expect(f.runs.answerQuestion(f.sessionId, pending.id, responses)).toEqual({ status: 'accepted' })
    expect(await f.terminal()).toMatchObject({ status: 'completed' })
    const original = f.work[1].messages.at(-1)!.text
    expect(Buffer.byteLength(JSON.stringify(original))).toBeGreaterThan(80 * 1024)
    expect(JSON.parse(original)[2].text).toBe(`Answer 2 ${escaped.repeat(2)}`)
    const { evidence } = JSON.parse(f.reviews[0].messages[0].text)
    expect(Buffer.byteLength(JSON.stringify(evidence))).toBeLessThanOrEqual(80 * 1024)
    const reviewed = JSON.parse(evidence.answers[0].text)
    expect(reviewed).toHaveLength(batch.length)
    for (const [index, item] of reviewed.entries()) {
      expect(item.question).toStartWith(`Question ${index} `)
      expect(item.question).toEndWith('[Text truncated]')
      if (index === 3) expect(item.skipped).toBe(true)
      else {
        expect(item.text).toStartWith(`Answer ${index} `)
        expect(item.text).toEndWith('[Text truncated]')
        expect(item.selected).toEqual(options.map(({ label }) => label))
      }
    }
  } finally {
    await f.close()
  }
})

test('rejects a mixed turn before the first write and returns errors for every call ID', async () => {
  const edit = { id: 'write', name: 'edit_file', arguments: { path: 'note.txt', oldText: null, newText: 'unconfirmed' } }
  const malformed = { ...ask, id: 'invalid', arguments: { questions: [] } }
  const f = await fixture([edit, ask], [malformed])
  try {
    await f.start()
    expect(await f.terminal()).toMatchObject({ status: 'completed' })
    await expect(readFile(join(f.workspace, 'note.txt'))).rejects.toMatchObject({ code: 'ENOENT' })
    const results = f.work.at(-1)!.messages.filter((message) => message.role === 'tool')
    expect(results.map(({ callId }) => callId)).toEqual(['write', 'clarify', 'invalid'])
    expect(results.every(({ isError, text }) => isError && text.includes('ask_question alone'))).toBe(true)
    expect(f.snapshot().activities.every((item) => item.kind === 'tool' && item.failure === 'invalid-arguments')).toBe(true)
  } finally {
    await f.close()
  }
})

test('an answer grants no permission to a subsequent external read', async () => {
  const read: AgentToolCall = { id: 'outside', name: 'read_file', arguments: {} }
  const f = await fixture([ask], [read])
  const { sessionId, runs } = f
  try {
    const path = join(f.directory, 'outside.txt')
    await writeFile(path, 'external content')
    read.arguments = { path }
    await f.start()
    const question = await f.pending()
    expect(runs.answerQuestion(sessionId, question.id, answers)).toEqual({ status: 'accepted' })
    const approval = await f.pending()
    expect(approval).toMatchObject({ kind: 'tool', approval: 'user', tool: { action: 'read_file', path } })
    expect(runs.answerQuestion(sessionId, approval.id, answers)).toEqual({ status: 'stale' })
    expect(runs.answerApproval(sessionId, approval.id, 'deny')).toEqual({ status: 'accepted' })
    expect(await f.terminal()).toMatchObject({ status: 'completed' })
    expect(f.work.at(-1)!.messages.at(-1)).toMatchObject({ callId: 'outside', isError: true })
    expect(JSON.stringify(f.work)).not.toContain('external content')
  } finally {
    await f.close()
  }
})

test.each(['cancel', 'restart'])('pending questions expire on %s and cannot be answered later', async (action) => {
  const f = await fixture([ask])
  try {
    const run = await f.start()
    const question = await f.pending()
    if (action === 'cancel') expect(await f.runs.cancel(f.sessionId, run.id)).toBe(true)
    const snapshot = f.restart().snapshot(f.sessionId)
    expect(snapshot.activities).toEqual([{ ...question, status: 'expired' }])
    expect(snapshot.runs[0].status).toBe(action === 'cancel' ? 'canceled' : 'interrupted')
    expect(f.runs.answerQuestion(f.sessionId, question.id, answers)).toEqual({ status: 'stale' })
    expect(f.work).toHaveLength(1)
    expect(f.reviews).toHaveLength(0)
  } finally {
    await f.close()
  }
})

test('an acknowledged answer survives a restart before the next model turn', async () => {
  const f = await fixture([ask])
  try {
    const run = await f.start()
    const question = await f.pending()
    expect(f.runs.answerQuestion(f.sessionId, question.id, answers)).toEqual({ status: 'accepted' })
    const reopened = f.restart()
    const snapshot = reopened.snapshot(f.sessionId)
    expect(snapshot.runs[0].status).toBe('interrupted')
    expect(snapshot.activities).toEqual([{ ...question, status: 'answered', answers }])
    const history = reopened.agentHistory(f.sessionId, run.userMessageId)
    const recorded = history.filter((message) => message.role === 'tool')
    expect(recorded).toHaveLength(1)
    expect(recorded[0]).toMatchObject({ callId: 'clarify', activityId: question.id, name: 'ask_question' })
    expect(recorded[0].text).toContain('Local fixture')
    expect(f.work).toHaveLength(1)
  } finally {
    await f.close()
  }
})

test('a failed activity write rolls back the answer transcript and leaves the question open', async () => {
  const f = await fixture([ask])
  try {
    const run = await f.start()
    const question = await f.pending()
    const { database } = f.sessions
    database.exec(`
      CREATE TEMP TRIGGER fail_answer BEFORE UPDATE ON agent_activities
      BEGIN SELECT RAISE(ABORT, 'fixture write failed'); END
    `)
    expect(() => f.runs.answerQuestion(f.sessionId, question.id, answers)).toThrow('fixture write failed')
    expect(f.snapshot().activities).toEqual([question])
    expect(database.prepare('SELECT run_id FROM agent_transcripts WHERE run_id = ?').all(run.id)).toHaveLength(0)
    expect(f.work).toHaveLength(1)
    database.exec('DROP TRIGGER fail_answer')
    expect(f.runs.answerQuestion(f.sessionId, question.id, answers)).toEqual({ status: 'accepted' })
    expect(await f.terminal()).toMatchObject({ id: run.id, status: 'completed' })
  } finally {
    await f.close()
  }
})
