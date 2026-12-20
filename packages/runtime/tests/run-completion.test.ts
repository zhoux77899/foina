import { expect, test } from 'bun:test'
import { mkdir, mkdtemp, realpath, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { AgentModelOutput, AgentToolCall, AgentTurnResult } from '../src/agent-model'
import { openConversationStore } from '../src/conversation-store'
import type { ModelRef, ModelService, Run, RunModel } from '../src/conversation'
import { createRunService } from '../src/run-service'
import { openSessionStore } from '../src/sessions'

const model: ModelRef = { connectionId: 'fixture-provider', modelId: 'fixture-model' }

function answer(
  emit: (event: AgentModelOutput) => void, text: string,
  stopReason: AgentTurnResult['stopReason'] = 'stop', calls: AgentToolCall[] = [],
): AgentTurnResult {
  if (text) emit({ type: 'text', delta: text })
  return { role: 'assistant', text, calls, stopReason }
}

async function until<T>(current: () => T | undefined): Promise<T> {
  const signal = AbortSignal.timeout(4_000)
  for (;;) {
    signal.throwIfAborted()
    const value = current()
    if (value !== undefined) return value
    await Bun.sleep(5)
  }
}

async function fixture(turn: RunModel['turn'], options?: Parameters<typeof createRunService>[2]) {
  const directory = await realpath(await mkdtemp(join(tmpdir(), 'foina-completion-')))
  const workspace = join(directory, 'workspace')
  await mkdir(workspace)
  const sessions = openSessionStore(directory)
  const store = openConversationStore(sessions)
  const { id: sessionId } = await sessions.createSession(workspace, 'Completion fixtures')
  const models: ModelService = {
    configuration: () => ({ connections: [], recentModel: model }),
    execute: async () => ({ status: 'success' }),
    resolve: async () => ({ turn, async *stream() { yield 'Title' } }),
    setRecentModel: async () => {},
  }
  const service = createRunService(store, models, options)
  const terminal: Run[] = []
  service.observe(sessionId, (event) => {
    if (event.type === 'run' && event.run.status !== 'running') terminal.push(event.run)
  })
  return {
    workspace, terminal,
    async submit(text: string) {
      const result = await service.submit({ sessionId, model, requestId: crypto.randomUUID(), text })
      if (result.status !== 'accepted') throw new Error('Run not accepted')
      return result.run.id
    },
    waitForEnd: (id: string) => until(() => terminal.find((run) => run.id === id)),
    snapshot: () => store.snapshot(sessionId),
    history: (userMessageId: string) => store.agentHistory(sessionId, userMessageId),
    cancel: (id: string) => service.cancel(sessionId, id),
    async close() {
      service.close()
      sessions.close()
      await rm(directory, { recursive: true, force: true })
    },
  }
}

test('the Run can continue after four reviews and reloads project context only for the next Run', async () => {
  const firstPrompt = 'Investigate the marker with $fixture-skill'
  const followUp = 'Explain what changed'
  const originalRule = 'project instruction before edit'
  const changedRule = 'project instruction after edit'
  const privateFeedback = 'unfinished verification feedback'
  let workingTurns = 0
  let reviews = 0
  const requests: string[] = []
  const reviewRequests: string[] = []
  const systemPrompts: (string | undefined)[] = []
  const run = await fixture(async ({ messages, tools, systemPrompt }, _signal, emit) => {
    if (!tools.length) {
      reviews += 1
      reviewRequests.push(messages[0].text)
      expect(systemPrompt).toStartWith('Review whether this Foina Run is ready to end.')
      return answer(emit, reviews <= 4
        ? JSON.stringify({ decision: 'continue', feedback: privateFeedback })
        : '{"decision":"finish"}')
    }
    const request = messages.filter((message) => message.role === 'user' && message.text.startsWith('Foina Run context'))
    requests.push(request.map(({ text }) => text).join('\n'))
    systemPrompts.push(systemPrompt)
    workingTurns += 1
    if (workingTurns === 1) {
      await writeFile(join(run.workspace, 'AGENTS.md'), changedRule)
      return answer(emit, 'Reading the marker.', 'tool-use', [{ id: 'review-read', name: 'read_file', arguments: { path: 'marker.txt' } }])
    }
    if (workingTurns <= 5) return answer(emit, 'I still need to check a detail.')
    return answer(emit, 'The marker has been checked.')
  })

  try {
    await writeFile(join(run.workspace, 'AGENTS.md'), originalRule)
    await writeFile(join(run.workspace, 'marker.txt'), 'verified marker')
    const skill = join(run.workspace, '.agents', 'skills', 'fixture-skill')
    await mkdir(skill, { recursive: true })
    await writeFile(join(skill, 'SKILL.md'), '---\nname: fixture-skill\ndescription: Inspect a fixture.\n---\nCheck the marker text.')

    const firstId = await run.submit(firstPrompt)
    const first = await run.waitForEnd(firstId)
    expect(first).toMatchObject({ status: 'completed' })
    expect(reviews).toBe(5)
    expect(workingTurns).toBe(6)
    expect(requests.every((request) => request.split(originalRule).length === 2 && !request.includes(changedRule))).toBe(true)
    expect(requests[0]).toContain('Check the marker text.')
    expect(requests[0]).toEndWith(firstPrompt)
    expect(new Set(systemPrompts).size).toBe(1)
    expect(systemPrompts[0]).toContain('inspect the relevant files before editing')
    expect(systemPrompts[0]).not.toContain(originalRule)
    expect(reviewRequests[0]).toContain('verified marker')
    expect(reviewRequests[0]).not.toContain('Foina Run context')
    expect(JSON.stringify(run.snapshot().messages)).not.toContain(privateFeedback)
    expect(run.snapshot().messages.find((message) => message.id === first.userMessageId)?.text).toBe(firstPrompt)

    const nextId = await run.submit(followUp)
    const next = await run.waitForEnd(nextId)
    expect(next).toMatchObject({ status: 'completed' })
    expect(requests.at(-1)).toContain(changedRule)
    expect(requests.at(-1)).not.toContain(originalRule)
    const storedHistory = JSON.stringify(run.history(next.userMessageId))
    expect(storedHistory).not.toContain(privateFeedback)
    expect(storedHistory).not.toContain('Foina Run context')
    expect(run.terminal.map(({ id }) => id)).toEqual([firstId, nextId])
  } finally {
    await run.close()
  }
})

test.each(['Explain the result', 'Only give me a plan'])('reviews a direct response to %s', async (prompt) => {
  let reviews = 0
  const run = await fixture(async ({ tools }, _signal, emit) => {
    if (tools.length) return answer(emit, 'Here is the requested response.')
    reviews += 1
    return answer(emit, '{"decision":"finish"}')
  })
  try {
    expect(await run.waitForEnd(await run.submit(prompt))).toMatchObject({ status: 'completed' })
    expect(reviews).toBe(1)
    expect(run.snapshot().activities).toHaveLength(0)
  } finally {
    await run.close()
  }
})

test('bounds serialized review evidence and preserves the original user request', async () => {
  const prompt = 'Assess the full results.'
  const largeText = 'Output with a quote " and a multibyte character 🧪\n'.repeat(2_000)
  const invocations = ['first', 'second', 'third'].map((id) => ({
    id, name: 'read_file', arguments: { path: 'large.txt', startLine: 1 },
  }))
  let payload: { request: string; evidence: { candidate: string; recentTools: { text: string }[] } } | undefined
  const run = await fixture(async ({ messages, tools }, _signal, emit) => {
    if (!tools.length) {
      payload = JSON.parse(messages[0].text)
      return answer(emit, '{"decision":"finish"}')
    }
    if (messages.at(-1)?.role !== 'tool') return answer(emit, '', 'tool-use', invocations)
    return answer(emit, largeText)
  })
  try {
    await writeFile(join(run.workspace, 'large.txt'), largeText)
    expect(await run.waitForEnd(await run.submit(prompt))).toMatchObject({ status: 'completed' })
    expect(payload?.request).toBe(prompt)
    expect(Buffer.byteLength(JSON.stringify(payload?.evidence))).toBeLessThanOrEqual(80 * 1024)
    expect(Buffer.byteLength(JSON.stringify(payload?.evidence.candidate))).toBeLessThanOrEqual(24 * 1024)
    expect(payload?.evidence.candidate).toEndWith('[Text truncated]')
    expect(payload?.evidence.recentTools.at(-1)?.text).toContain('multibyte character 🧪')
  } finally {
    await run.close()
  }
})

test('a truncated reply and an empty retry share one recovery and cannot execute a partial call', async () => {
  let turns = 0
  let reviews = 0
  const run = await fixture(async ({ tools, messages }, _signal, emit) => {
    if (!tools.length) reviews += 1
    turns += 1
    if (turns === 1) {
      return answer(emit, 'Partial progress', 'truncated', [{ id: 'partial', name: 'read_file', arguments: { path: 'marker.txt' } }])
    }
    expect(messages.at(-1)?.text).toStartWith('Foina could not use the previous reply.')
    return answer(emit, '')
  })
  try {
    await writeFile(join(run.workspace, 'marker.txt'), 'must not read')
    expect(await run.waitForEnd(await run.submit('Read the marker'))).toMatchObject({ status: 'failed', endReason: 'incomplete-response' })
    expect(turns).toBe(2)
    expect(reviews).toBe(0)
    expect(run.snapshot().activities).toHaveLength(0)
    expect(run.snapshot().messages.some(({ text }) => text === 'Partial progress')).toBe(true)
  } finally {
    await run.close()
  }
})

test.each(['timeout', 'malformed', 'truncated', 'tool-use'])('reports an unverified completion after a %s review', async (scenario) => {
  const run = await fixture(async ({ tools }, _signal, emit) => {
    if (tools.length) return answer(emit, 'Candidate answer.')
    if (scenario === 'timeout') return new Promise<AgentTurnResult>(() => {})
    if (scenario === 'malformed') return answer(emit, '{"decision":"continue"}')
    return answer(emit, '{"decision":"finish"}', scenario as 'truncated' | 'tool-use')
  }, { reviewTimeout: 25 })
  try {
    expect(await run.waitForEnd(await run.submit('Do the task'))).toMatchObject({ status: 'failed', endReason: 'completion-unverified' })
    expect(run.snapshot().messages.at(-1)?.text).toBe('Candidate answer.')
    expect(run.snapshot().activities).toHaveLength(0)
  } finally {
    await run.close()
  }
})

test('a reviewed blocker preserves the handoff in the same Session', async () => {
  const handoff = 'I inspected the local file. To verify the deployment, I need the staging URL. What URL should I use?'
  const run = await fixture(async ({ messages, tools }, _signal, emit) => {
    if (!tools.length) return answer(emit, messages[0].text.includes(handoff) ? '{"decision":"blocked"}' : '{"decision":"finish"}')
    if (messages.length === 1) return answer(emit, handoff)
    expect(messages.some(({ text }) => text === handoff)).toBe(true)
    return answer(emit, 'The staging URL is available.')
  })
  try {
    expect(await run.waitForEnd(await run.submit('Verify the deployment'))).toMatchObject({ status: 'completed', endReason: 'blocked' })
    expect(await run.waitForEnd(await run.submit('https://staging.example.test'))).toMatchObject({ status: 'completed' })
  } finally {
    await run.close()
  }
})

test('canceling during review wins over a late continuation', async () => {
  let reviewSignal: AbortSignal | undefined
  let turns = 0
  const lateReview = Promise.withResolvers<AgentTurnResult>()
  const run = await fixture(async ({ tools }, signal, emit) => {
    if (tools.length) {
      turns += 1
      return answer(emit, 'Candidate while waiting.')
    }
    reviewSignal = signal
    return lateReview.promise
  })
  try {
    const id = await run.submit('Wait for a review')
    const signal = await until(() => reviewSignal)
    expect(await run.cancel(id)).toBe(true)
    expect(await run.waitForEnd(id)).toMatchObject({ status: 'canceled' })
    expect(signal.aborted).toBe(true)
    lateReview.resolve(answer(() => {}, '{"decision":"continue","feedback":"continue late"}'))
    await Bun.sleep(5)
    expect(turns).toBe(1)
    expect(run.terminal).toHaveLength(1)
  } finally {
    await run.close()
  }
})

test('late output and repeated cancellation of an old Run leave the next Run untouched', async () => {
  const releaseOld = Promise.withResolvers<void>()
  const releaseNext = Promise.withResolvers<void>()
  let attemptedLateOutput = false
  const run = await fixture(async ({ messages, tools }, _signal, emit) => {
    if (!tools.length) return answer(emit, '{"decision":"finish"}')
    const old = messages.at(-1)?.text.endsWith('First request')
    const prefix = old ? 'Partial reply' : 'New'
    const suffix = old ? ' late text' : ' reply'
    emit({ type: 'text', delta: prefix })
    // Simulate a provider that keeps streaming after its abort signal fires.
    await (old ? releaseOld : releaseNext).promise
    if (old) attemptedLateOutput = true
    emit({ type: 'text', delta: suffix })
    return { role: 'assistant', text: prefix + suffix, calls: [], stopReason: 'stop' }
  })
  const waitForText = (text: string) => until(() => run.snapshot().messages.find((message) => message.text === text))
  try {
    const oldId = await run.submit('First request')
    await waitForText('Partial reply')
    expect(await run.cancel(oldId)).toBe(true)
    const canceled = await run.waitForEnd(oldId)
    expect(canceled.status).toBe('canceled')

    const nextId = await run.submit('Next request')
    await waitForText('New')
    const streaming = run.snapshot()
    expect(await run.cancel(oldId)).toBe(false)
    releaseOld.resolve()
    await until(() => attemptedLateOutput || undefined)
    expect(run.snapshot()).toEqual(streaming)

    releaseNext.resolve()
    const completed = await run.waitForEnd(nextId)
    expect(completed.status).toBe('completed')
    expect(run.terminal).toEqual([canceled, completed])
    const final = run.snapshot()
    expect(final.runs).toEqual([canceled, completed])
    expect(final.messages.map(({ text }) => text)).toEqual(['First request', 'Partial reply', 'Next request', 'New reply'])
  } finally {
    await run.close()
  }
})
