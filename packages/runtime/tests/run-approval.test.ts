import { expect, spyOn, test } from 'bun:test'
import { mkdir, mkdtemp, readdir, readFile, realpath, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import * as fileAccess from '../src/agent-file-access'
import * as fileTools from '../src/agent-file-tools'
import type { ApprovalDecision } from '../src/agent'
import type { AgentModelMessage, AgentTurnResult } from '../src/agent-model'
import { openConversationStore } from '../src/conversation-store'
import type { ConversationSnapshot, ModelRef, ModelService, Run } from '../src/conversation'
import { createRunService } from '../src/run-service'
import { openSessionStore } from '../src/sessions'

const externalTools = ['read_file', 'glob_files', 'search_files', 'edit_file'] as const

test.each(externalTools)('external %s accesses contents only after approval of that call', async (name) => {
  const directory = await realpath(await mkdtemp(join(tmpdir(), 'foina-run-approval-')))
  const workspace = join(directory, 'workspace')
  const outside = join(directory, 'outside')
  const file = join(outside, 'README.md')
  const rules = join(outside, '.gitignore')
  const original = 'private content marker'
  const { args, result } = {
    read_file: { args: { path: file }, result: original },
    glob_files: { args: { path: outside, pattern: '**/*.md' }, result: 'README.md' },
    search_files: {
      args: { path: outside, mode: 'regex', query: 'marker$', glob: '**/*.md' }, result: 'README.md:1: ' + original,
    },
    edit_file: {
      args: { path: file, mode: 'replace', oldText: 'marker', newText: 'updated' }, result: 'File updated.',
    },
  }[name]
  const sessions = openSessionStore(directory)
  // Observe the file operations themselves so premature access during preparation is visible.
  const reads = spyOn(fileAccess, 'readAgentText')
  const listings = spyOn(fileTools, 'listEntries')
  const edits = spyOn(fileTools, 'editAgentFile')
  const externalReads = () => reads.mock.calls.map(([target]) => target.path)
    .filter((path) => fileAccess.containsPath(outside, path))
  const externalListings = () => listings.mock.calls.filter(([target]) => target.path === outside).length
  const received: AgentModelMessage[] = []
  const request = (id: string): AgentTurnResult => ({
    role: 'assistant', text: '', stopReason: 'tool-use', calls: [{ id, name, arguments: args }],
  })
  const model: ModelRef = { connectionId: 'test-provider', modelId: 'test-model' }
  const models: ModelService = {
    configuration: () => ({ connections: [], recentModel: model }),
    execute: async () => ({ status: 'success' }),
    async resolve() {
      return {
        async *stream() { yield 'External tool' },
        async turn({ messages, tools }, _signal, emit) {
          if (!tools.length) return { role: 'assistant', calls: [], text: '{"decision":"finish"}', stopReason: 'stop' }
          const last = messages.at(-1)
          if (last?.role === 'tool') {
            received.push(last)
            if (last.callId === 'external' && !last.isError) return request('repeat')
            emit({ type: 'thinking', delta: 'Checking the approved result.' })
            emit({ type: 'text', delta: 'Received the result.' })
            return { role: 'assistant', calls: [], text: 'Received the result.', stopReason: 'stop' }
          }
          return request('external')
        },
      }
    },
    setRecentModel: async () => {},
  }
  const store = openConversationStore(sessions)
  const runs = createRunService(store, models)

  async function expectUntouched(sessionId: string, activityId: string) {
    expect(externalReads()).toEqual([])
    expect(externalListings()).toBe(0)
    expect(edits).not.toHaveBeenCalled()
    expect(runs.output(sessionId, activityId)).toBeNull()
    expect(await readFile(file, 'utf8')).toBe(original)
    expect((await readdir(outside)).sort()).toEqual(['.gitignore', 'README.md'])
  }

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
    await Promise.all([mkdir(workspace), mkdir(outside)])
    await writeFile(join(workspace, '.git'), 'gitdir: ../metadata\n', 'utf8')
    await writeFile(file, original)
    await writeFile(rules, 'ignored-file.md\n')
    const declined = await runs.submit({ workspacePath: workspace, requestId: 'denied', text: 'Use the external tool', model })
    if (declined.status !== 'accepted') throw new Error('Run not accepted')
    const sessionId = declined.session.id
    const pendingCall = () => until(sessionId, (snapshot) => snapshot.activities.find(({ status }) => status === 'pending'))
    function decideOnce(id: string, first: ApprovalDecision) {
      const other = first === 'approve' ? 'deny' : 'approve'
      expect(runs.answerApproval(sessionId, id, first)).toEqual({ status: 'accepted' })
      expect(runs.answerApproval(sessionId, id, other)).toEqual({ status: 'stale' })
      expect(runs.answerApproval(sessionId, id, first)).toEqual({ status: 'stale' })
    }

    const deniedCall = await pendingCall()
    expect(deniedCall).toMatchObject({ kind: 'tool', approval: 'user', tool: { action: name, path: args.path, external: true } })
    expect(JSON.stringify(deniedCall)).not.toContain(original)
    expect(runs.answerApproval('another-session', deniedCall.id, 'approve')).toEqual({ status: 'stale' })
    // @ts-expect-error Exercise the execution boundary without the transport's validation.
    expect(() => runs.answerApproval(sessionId, deniedCall.id, 'invalid')).toThrow('invalid-request')
    expect(store.snapshot(sessionId).activities).toContainEqual(deniedCall)
    await expectUntouched(sessionId, deniedCall.id)
    decideOnce(deniedCall.id, 'deny')
    await until(sessionId, (snapshot) => snapshot.runs.find(({ id, status }) => id === declined.run.id && status === 'completed'))
    await expectUntouched(sessionId, deniedCall.id)
    expect(received[0]).toMatchObject({ role: 'tool', name, isError: true, text: 'The user denied this tool call.' })

    const allowed = await runs.submit({ sessionId, requestId: 'allowed', text: 'Try again', model })
    if (allowed.status !== 'accepted') throw new Error('Run not accepted')
    const allowedCall = await pendingCall()
    if (allowedCall.kind !== 'tool') throw new Error('Expected a tool approval')
    expect(runs.answerApproval(sessionId, deniedCall.id, 'approve')).toEqual({ status: 'stale' })
    await expectUntouched(sessionId, allowedCall.id)
    decideOnce(allowedCall.id, 'approve')

    const repeated = await pendingCall()
    expect(repeated).toMatchObject({ kind: 'tool', runId: allowed.run.id, approval: 'user', tool: allowedCall.tool })
    expect(repeated.id).not.toBe(allowedCall.id)
    expect(runs.answerApproval(sessionId, allowedCall.id, 'approve')).toEqual({ status: 'stale' })
    expect(received[1]).toMatchObject({ role: 'tool', name, activityId: allowedCall.id, isError: false, text: result })

    function expectOnlyApprovedCallExecuted() {
      if (name === 'read_file') expect(runs.output(sessionId, allowedCall.id)?.text).toBe(original)
      expect(runs.output(sessionId, repeated.id)).toBeNull()
      expect(externalReads()).toEqual(name === 'glob_files' ? [rules] : name === 'search_files' ? [rules, file] : [file])
      expect(externalListings()).toBe(name === 'glob_files' || name === 'search_files' ? 1 : 0)
      expect(edits).toHaveBeenCalledTimes(name === 'edit_file' ? 1 : 0)
    }

    expectOnlyApprovedCallExecuted()
    decideOnce(repeated.id, 'deny')
    await until(sessionId, (snapshot) => snapshot.runs.find(({ id, status }) => id === allowed.run.id && status === 'completed'))
    expectOnlyApprovedCallExecuted()
    expect(received[2]).toMatchObject({
      role: 'tool', name, activityId: repeated.id, isError: true, text: 'The user denied this tool call.',
    })
    expect(await readFile(file, 'utf8')).toBe(name === 'edit_file' ? 'private content updated' : original)
    const restored = openConversationStore(sessions).snapshot(sessionId)
    const summary = restored.activities.find(({ kind, runId }) => kind === 'thinking' && runId === allowed.run.id)
    expect(summary).toMatchObject({ status: 'completed', summary: 'Checking the approved result.' })
    expect(restored.messages.at(-1)?.text).toBe('Received the result.')

    const canceled = await runs.submit({ sessionId, requestId: 'canceled', text: 'Try once more', model })
    if (canceled.status !== 'accepted') throw new Error('Run not accepted')
    const pending = await pendingCall()
    expect(await runs.cancel(sessionId, canceled.run.id)).toBe(true)
    expect(runs.answerApproval(sessionId, pending.id, 'approve')).toEqual({ status: 'stale' })
    expect(openConversationStore(sessions).snapshot(sessionId).activities.find(({ id }) => id === pending.id)?.status).toBe('expired')
    expectOnlyApprovedCallExecuted()
  } finally {
    edits.mockRestore()
    listings.mockRestore()
    reads.mockRestore()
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
