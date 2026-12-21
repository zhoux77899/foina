import { expect, test } from 'bun:test'
import { EventEmitter, once } from 'node:events'
import type { AgentToolActivity } from '../../../packages/runtime/src/agent'
import { RuntimeError, type RuntimeClient } from '../../../packages/runtime/src/client'
import type { ConversationSnapshot, Run, SubmitPrompt } from '../../../packages/runtime/src/conversation'
import { createPlainView } from '../src/plain'
import { createSessionClient } from '../src/session'

const session = { id: 'chat', workspacePath: '/project', title: 'Test', createdAt: '' }
const model = { connectionId: 'local', modelId: 'test' }
const run: Run = { id: 'run', userMessageId: 'prompt', requestId: 'request', model, status: 'running' }
const completed: Run = { ...run, status: 'completed' }
const snapshot: ConversationSnapshot = {
  session, model, sequence: 1, runs: [run], activities: [],
  messages: [
    { id: 'prompt', role: 'user', text: 'Read the note', runId: run.id },
    { id: 'reply', role: 'assistant', text: '', runId: run.id },
  ],
}
const approval: AgentToolActivity = {
  id: 'read', runId: run.id, afterMessageId: 'reply', kind: 'tool', status: 'pending', approval: 'user',
  tool: { action: 'read_file', path: '/outside/note.txt', external: true },
}

function pipe(overrides: Partial<RuntimeClient>) {
  const client = {
    async openSession(id: string) { return { ...session, id } },
    async modelCommand() { return { status: 'configuration', configuration: { connections: [], recentModel: model } } },
    ...overrides,
  } as RuntimeClient
  let output = ''
  const view = createPlainView(text => { output += text })
  return { ...createSessionClient(client, session.workspacePath, view), output: () => output }
}

test('EOF after an accepted Approval waits for the separate observation stream to catch up', async () => {
  const events = new EventEmitter()
  const cli = pipe({
    async answerAgentApproval() { return { status: 'accepted' } },
    async *observeConversation() {
      yield { type: 'snapshot', snapshot: { ...snapshot, activities: [approval] } }
      await once(events, 'release')
      yield { type: 'activity', sequence: 2, activity: { ...approval, status: 'succeeded' } }
      yield { type: 'message', sequence: 3, message: { ...snapshot.messages[1], id: 'follow-up' } }
      yield { type: 'text', sequence: 4, messageId: 'follow-up', text: 'Note received.' }
      yield { type: 'run', sequence: 5, run: completed, messages: [] }
    },
  })
  await cli.start(session.id)
  expect(cli.output()).toContain('Approval read read_file pending · Read-only\nWorkspace /project\n' +
    'path: "/outside/note.txt"\nexternal: true\n/approve read or /deny read')
  expect(await cli.submit('/approve read')).toBe(true)
  cli.finishInput()
  events.emit('release')
  expect(await cli.exit).toBe(0)
  expect(cli.output()).toContain('Tool read read_file succeeded · Approved once\n/outside/note.txt')
  expect(cli.output()).toContain('Foina: Note received.\nRun run completed')
})

test('rejoining distinguishes Approval decisions from execution results and only loads output on request', async () => {
  const activities: AgentToolActivity[] = [
    { ...approval, id: 'skip', status: 'denied' },
    { ...approval, id: 'gone', status: 'expired' },
    { ...approval, id: 'missing', status: 'failed', failure: 'not-found' },
    { ...approval, id: 'legacy', status: 'succeeded', approval: undefined },
    { ...approval, id: 'invalid', status: 'failed', approval: undefined,
      tool: { action: 'invalid', name: 'unknown' }, failure: 'unknown-tool' },
    { ...approval, id: 'skill', status: 'succeeded', approval: undefined,
      tool: { action: 'use_skill', name: 'review', path: '/project/SKILL.md', source: 'project' } },
    { ...approval, id: 'local', status: 'succeeded', approval: 'automatic', hasOutput: true,
      tool: { action: 'read_file', path: '/project/README.md', external: false } },
  ]
  const calls: string[] = []
  const cli = pipe({
    async *observeConversation(_id, signal) {
      yield { type: 'snapshot', snapshot: { ...snapshot, activities } }
      await once(signal!, 'abort')
    },
    async agentOutput(_sessionId, id) {
      calls.push(id)
      return { text: 'Saved README' }
    },
  })
  await cli.start(session.id)
  expect(cli.output().match(/^Tool .*$/gm)).toEqual([
    'Tool skip read_file denied',
    'Tool gone read_file expired',
    'Tool missing read_file failed not-found · Approved once',
    'Tool legacy read_file succeeded · Approved once',
    'Tool invalid invalid failed unknown-tool',
    'Tool skill use_skill succeeded',
    'Tool local read_file succeeded · Automatic',
  ])
  expect(calls).toEqual([])
  expect(await cli.submit('/output local')).toBe(true)
  expect(calls).toEqual(['local'])
  expect(cli.output()).toContain('Saved README')
  cli.close()
})

test('a new search Approval keeps its workspace and exact filters together in plain text', () => {
  const search: AgentToolActivity = {
    ...approval, id: 'find',
    tool: {
      action: 'search_files', path: '/outside', external: true, query: '^draft$', mode: 'regex',
      glob: '**/*.md', caseSensitive: false, includeIgnored: true,
    },
  }
  let output = ''
  const view = createPlainView(text => { output += text })
  view.render({ workspace: session.workspacePath, model, snapshot: { ...snapshot, activities: [search] } },
    { type: 'activity', sequence: 2, activity: search })
  expect(output).toContain('Approval find search_files pending\nWorkspace /project\npath: "/outside"\nexternal: true\n' +
    'query: "^draft$"\nmode: "regex"\nglob: "**/*.md"\ncaseSensitive: false\nincludeIgnored: true\n/approve find or /deny find')
})

test('retrying an unacknowledged draft finds the same Run even when it finished before subscription', async () => {
  const submissions: SubmitPrompt[] = []
  const cli = pipe({
    async submitPrompt(input) {
      submissions.push(input)
      if (submissions.length === 1) throw new RuntimeError('unavailable')
      return { status: 'accepted', session, run: completed }
    },
    async *observeConversation(_id, signal) {
      yield { type: 'snapshot', snapshot: {
        ...snapshot, runs: [completed], messages: [snapshot.messages[0], { ...snapshot.messages[1], text: 'Done.' }],
      } }
      await once(signal!, 'abort')
    },
  })
  await cli.start()
  expect(await cli.submit('Read the note')).toBe(false)
  expect(await cli.submit('Read the note')).toBe(true)
  cli.finishInput()
  expect(await cli.exit).toBe(0)
  expect(submissions[1].requestId).toBe(submissions[0].requestId)
  expect(cli.output().match(/^(User|Foina): .*$/gm)).toEqual(['User: Read the note', 'Foina: Done.'])
  expect(cli.output()).toContain('Run run completed')
})

test('switching Sessions detaches the old stream and ignores its in-flight text', async () => {
  const events = new EventEmitter()
  let previous: AbortSignal | undefined
  const cli = pipe({
    async *observeConversation(id, signal) {
      if (id === 'first') previous = signal
      yield { type: 'snapshot', snapshot: { ...snapshot, session: { ...session, id } } }
      await once(events, 'release')
      yield { type: 'text', sequence: 2, messageId: 'reply', text: id + ' response' }
      yield { type: 'run', sequence: 3, run: completed, messages: [] }
    },
  })
  await cli.start('first')
  expect(await cli.submit('/join second')).toBe(true)
  expect(previous?.aborted).toBe(true)
  cli.finishInput()
  events.emit('release')
  expect(await cli.exit).toBe(0)
  expect(cli.output()).toContain('second response')
  expect(cli.output()).not.toContain('first response')
})

test('a disconnected pipe finishes the last line and reports how to rejoin in plain text', async () => {
  const cli = pipe({
    async *observeConversation() {
      yield { type: 'snapshot', snapshot }
      yield { type: 'text', sequence: 2, messageId: 'reply', text: 'Partial reply' }
      throw new RuntimeError('unavailable')
    },
  })
  await cli.start(session.id)
  expect(await cli.exit).toBe(1)
  expect(cli.output()).toContain('Partial reply\nCannot reach the Foina Runtime. Try connecting again.\n' +
    'Connection lost. Reopen with foina join chat in this workspace.\n')
  expect(cli.output()).not.toContain('\x1b')
})

test('failed switches and stale decisions report failure without targeting another Session or call', async () => {
  const calls: string[] = []
  const cli = pipe({
    async openSession(id) { return id === session.id ? session : { ...session, id, workspacePath: '/outside' } },
    async *observeConversation(id, signal) {
      calls.push(id)
      yield { type: 'snapshot', snapshot: { ...snapshot, activities: [approval] } }
      await once(signal!, 'abort')
    },
    async answerAgentApproval(_sessionId, id) {
      calls.push(id)
      return { status: 'stale' }
    },
  })
  await cli.start(session.id)
  expect(await cli.submit('/join other')).toBe(false)
  expect(await cli.submit('/model 99')).toBe(false)
  expect(await cli.submit('/approve wrong')).toBe(false)
  expect(await cli.submit('/deny read')).toBe(false)
  expect(calls).toEqual([session.id, approval.id])
  expect(cli.output()).toContain('already been handled')
  cli.close()
})
