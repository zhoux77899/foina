import { afterEach, expect, test } from 'bun:test'
import { stripVTControlCharacters } from 'node:util'
import type { Terminal } from '@earendil-works/pi-tui'
import type { AgentActivity } from '../../../packages/runtime/src/agent'
import type { RuntimeClient } from '../../../packages/runtime/src/client'
import type { ConversationUpdate, SubmitResult } from '../../../packages/runtime/src/conversation'
import { createSessionClient } from '../src/session'
import { createTerminal } from '../src/terminal'
import type { Screen, Submit, View } from '../src/view'

const up = '\x1b[A'
const down = '\x1b[B'
const enter = '\r'
const escape = '\x1b'
const interrupt = '\x03'
const pageUp = '\x1b[5~'
const pageDown = '\x1b[6~'
const top = '\x1b[1;5H'
const bottom = '\x1b[1;5F'
const enterScreen = '\x1b[?1049h'
const leaveScreen = '\x1b[?1049l'
const model = { connectionId: 'test', modelId: 'model' }
const draft = { workspace: '/project', model, snapshot: null }
const activity = { id: 'activity', runId: 'run', afterMessageId: 'assistant', status: 'pending' } as const
const approval = {
  ...activity, kind: 'tool',
  tool: { action: 'run_command', command: 'echo foina', shell: 'sh', path: '/project', external: false },
} satisfies AgentActivity

function running(pending?: AgentActivity, text = 'Working'): Screen {
  return {
    ...draft,
    snapshot: {
      session: { id: 'session', workspacePath: draft.workspace, title: 'Test', createdAt: '' },
      model, sequence: 1, activities: pending ? [pending] : [],
      messages: [
        { id: 'user', role: 'user', runId: 'run', text: 'Start' },
        { id: 'assistant', role: 'assistant', runId: 'run', text },
      ],
      runs: [{ id: 'run', userMessageId: 'user', requestId: 'request', model, status: 'running' }],
    },
  }
}

const views = new Set<View>()
afterEach(() => {
  for (const view of views) view.close()
  views.clear()
})

function fixture(columns = 80, rows = 24, submit?: Submit) {
  let input: (key: string) => void
  let output = ''
  const screen = Array<string>(rows).fill('')
  let painted = false
  const calls: string[] = []
  const terminal: Terminal = {
    columns, rows, kittyProtocolActive: false,
    start(onInput) { input = onInput },
    write(data) {
      output += data
      // The fullscreen renderer positions the cursor and replaces only the rows that changed.
      for (const [, row, line] of data.matchAll(/\x1b\[(\d+);1H\x1b\[2K(.*?)(?=\x1b\[\d+;\d+H|\x1b\[\?25[hl]|$)/gs)) {
        screen[Number(row) - 1] = stripVTControlCharacters(line).trimEnd()
        painted = true
      }
    },
    stop() { views.delete(view) }, async drainInput() {}, hideCursor() {}, showCursor() {}, moveBy() {}, clearLine() {},
    clearFromCursor() {}, clearScreen() {}, setTitle() {}, setProgress() {}, setProgramStatus() {},
  }
  const view = createTerminal(async line => { calls.push(line); return submit ? submit(line) : true }, terminal)
  views.add(view)
  return {
    calls, view, raw: () => output,
    render(state: Screen) {
      painted = false
      view.render(state)
    },
    type(...keys: string[]) {
      painted = false
      for (const key of keys) input(key)
    },
    async frame(text = '') {
      const timeout = AbortSignal.timeout(2_000)
      while (!painted || !screen.join('\n').includes(text)) {
        timeout.throwIfAborted()
        await Bun.sleep(10)
      }
      return screen.join('\n')
    },
  }
}

async function contestedSession() {
  const { session, runs: [run], messages } = running().snapshot!
  const submission = Promise.withResolvers<SubmitResult>()
  let events!: ReadableStreamDefaultController<ConversationUpdate>
  const stream = new ReadableStream<ConversationUpdate>({
    start(controller) {
      events = controller
      events.enqueue({ type: 'snapshot', snapshot: { session, model, sequence: 0, runs: [], messages: [], activities: [] } })
    },
  })
  let firstSubmission = true
  const client: Partial<RuntimeClient> = {
    async openSession() { return session },
    observeConversation() { return stream },
    async submitPrompt() {
      if (!firstSubmission) return { status: 'accepted', session, run: { ...run, id: 'next' } }
      firstSubmission = false
      return submission.promise
    },
    async cancelRun(sessionId, runId) {
      if (sessionId !== session.id || runId !== run.id) return false
      events.enqueue({ type: 'activity', sequence: 3, activity: { ...approval, status: 'expired' } })
      events.enqueue({ type: 'run', sequence: 4, run: { ...run, status: 'canceled' }, messages: [] })
      return true
    },
  }
  const terminal = fixture(80, 24, line => cli.submit(line))
  const cli = createSessionClient(client as RuntimeClient, draft.workspace, terminal.view)
  await cli.start(session.id)
  terminal.type('My draft', enter)
  return {
    ...terminal,
    busy() { submission.resolve({ status: 'busy', runId: run.id }) },
    start() { events.enqueue({ type: 'run', sequence: 1, run, messages }) },
    requestApproval() { events.enqueue({ type: 'activity', sequence: 2, activity: approval }) },
    complete() { events.enqueue({ type: 'run', sequence: 2, run: { ...run, status: 'completed' }, messages: [] }) },
    nextRun() { events.enqueue({ type: 'run', sequence: 3, run: { ...run, id: 'next' }, messages: [] }) },
  }
}

test('owns a separate screen while running and never copies the conversation back to the shell', async () => {
  const terminal = fixture()
  terminal.render(running(undefined, 'Private reply'))
  await terminal.frame('Private reply')
  const active = terminal.raw()
  expect(active).toContain(enterScreen)
  expect(active.indexOf(enterScreen)).toBeLessThan(active.indexOf('Foina'))
  expect(active).not.toContain(leaveScreen)
  terminal.view.close()
  const [before, after] = terminal.raw().split(leaveScreen)
  expect(before).toContain('Private reply')
  expect(after).toBeDefined()
  expect(stripVTControlCharacters(after)).toBe('')
})

test('a failed join reports its error on the restored shell without leaving the interface behind', async () => {
  const terminal = fixture()
  const client = { async openSession() { return null } } as RuntimeClient
  const cli = createSessionClient(client, draft.workspace, terminal.view)
  await cli.start('missing')
  expect(await cli.exit).toBe(1)
  const after = terminal.raw().split(leaveScreen)[1]
  expect(after).toContain('Session not found')
  expect(after).not.toContain('Foina')
})

test('supports multiline input, bracketed paste, history, and clearing before leaving', async () => {
  const terminal = fixture()
  terminal.type(enter)
  terminal.render(draft)
  terminal.type('a', '\n', '\x1b[200~b\nc\x1b[201~', enter)
  await Promise.resolve()
  terminal.type(up, enter)
  await Promise.resolve()
  terminal.type('x', interrupt, enter, interrupt)
  expect(terminal.calls).toEqual(['a\nb\nc', 'a\nb\nc', '/exit'])
})

test('retains the draft while streaming, then sends it after the Run completes', () => {
  const terminal = fixture()
  terminal.render(running())
  terminal.type('a', enter)
  const screen = running(undefined, 'Working on it')
  terminal.render(screen)
  terminal.type('b', enter)
  expect(terminal.calls).toEqual([])
  const complete = running(undefined, 'Working on it')
  complete.snapshot!.runs[0].status = 'completed'
  terminal.render(complete)
  terminal.type(enter)
  expect(terminal.calls).toEqual(['ab'])
})

test('a busy reply before the Run event keeps the draft and offers a manual retry once idle', async () => {
  const terminal = await contestedSession()
  terminal.busy()
  const busy = await terminal.frame('›My draft')
  expect(busy).toContain('Message not sent.')
  expect(busy).toContain('Run run')
  expect(busy).not.toContain('Enter send')
  expect(busy).not.toContain('You can send it now.')
  terminal.type(enter)
  expect(terminal.calls).toEqual(['My draft'])
  terminal.start()
  expect(await terminal.frame('Run run running')).toContain('Working')
  terminal.complete()
  const idle = await terminal.frame('Run run completed')
  expect(idle).toContain('Message not sent. You can send it now.')
  expect(idle).toContain('›My draft')
  expect(terminal.calls).toEqual(['My draft'])
  terminal.type(enter)
  expect(terminal.calls).toEqual(['My draft', 'My draft'])
  terminal.nextRun()
  expect(await terminal.frame('Run next running')).not.toContain('Message not sent.')
})

test('an Approval arriving before the busy reply leaves the restored draft editable', async () => {
  const terminal = await contestedSession()
  terminal.start()
  terminal.requestApproval()
  await terminal.frame('Approval activity')
  terminal.busy()
  const pending = await terminal.frame('Message not sent.')
  expect(pending).toContain('›My draft')
  expect(pending).toContain('Tab respond')
  terminal.type('!', '\t')
  await terminal.frame('Approve once')
  terminal.type(escape)
  expect(await terminal.frame('›My draft!')).toContain('Message not sent.')
  terminal.type(escape)
  const canceled = await terminal.frame('Run run canceled')
  expect(canceled).toContain('Message not sent. You can send it now.')
  expect(canceled).toContain('›My draft!')
  expect(terminal.calls).toEqual(['My draft', '/cancel run'])
})

test('an accepted draft still focuses an Approval that arrived before acknowledgement', async () => {
  const submitted = Promise.withResolvers<boolean>()
  const terminal = fixture(80, 24, () => submitted.promise)
  terminal.render(draft)
  terminal.type('Start', enter)
  terminal.render(running(approval))
  submitted.resolve(true)
  expect(await terminal.frame('Approve once')).toContain('Approval activity')
})

test('a late busy reply preserves newer input and only offers retry in the same idle Session', async () => {
  const terminal = await contestedSession()
  terminal.type('New text')
  terminal.start()
  terminal.complete()
  await terminal.frame('Run run completed')
  terminal.busy()
  const idle = await terminal.frame('Message not sent.')
  expect(idle).toContain('You can send it now.')
  expect(idle).toContain('›New text')
  terminal.type('!')
  expect(await terminal.frame('›New text!')).toContain('Message not sent.')
  terminal.type(interrupt)
  expect(await terminal.frame()).not.toContain('You can send it now.')
  terminal.nextRun()
  const active = await terminal.frame('Run next running')
  expect(active).toContain('Message not sent.')
  expect(active).not.toContain('You can send it now.')
  expect(active).not.toContain('Active Run run.')
  expect(terminal.calls).toEqual(['My draft'])
  const other = running()
  other.snapshot!.session.id = 'other'
  terminal.render(other)
  expect(await terminal.frame('Session other')).not.toContain('Message not sent.')
})

test('completes slash commands and chooses a model without sending a prompt', async () => {
  const terminal = fixture()
  terminal.render(draft)
  terminal.type('/', 'm')
  await terminal.frame('/model')
  terminal.type(enter)
  await Promise.resolve()
  terminal.render({ ...draft, menu: { kind: 'model', options: [
    { label: 'First', command: '/model 1' }, { label: 'Second', command: '/model 2' },
  ] } })
  terminal.type(down, enter)
  expect(terminal.calls).toEqual(['/model', '/model 2'])
})

test('a long reply streams only the visible rows and scrolls independently of the editor', async () => {
  const terminal = fixture()
  const body = 'line of text\n'.repeat(100)
  terminal.render(running(undefined, body + 'First'))
  const first = await terminal.frame('First')
  const visible = first.match(/line of text/g)!.length
  expect(visible).toBeLessThan(24)
  terminal.render(running(undefined, body + 'First chunk'))
  await terminal.frame('First chunk')
  const complete = running(undefined, body + 'First chunk')
  complete.snapshot!.runs[0].status = 'completed'
  terminal.render(complete)
  await terminal.frame('Run run completed')
  expect(terminal.raw().match(/line of text/g)).toHaveLength(visible)
  terminal.type('x', pageUp)
  const previous = await terminal.frame('›x')
  expect(previous).not.toContain('First chunk')
  expect(previous.split('\n').at(-1)).toContain('Enter send')
  terminal.type(pageDown)
  expect(await terminal.frame('First chunk')).toContain('›x')
})

test('does not approve on Enter or retain a choice through menu changes', async () => {
  const terminal = fixture()
  const screen = running(approval)
  terminal.render(screen)
  terminal.type(enter, down)
  terminal.render({ ...screen, menu: { kind: 'model', options: [{ label: 'Model', command: '/model 1' }] } })
  terminal.type(escape)
  await Promise.resolve()
  terminal.render(screen)
  terminal.type(enter)
  expect(terminal.calls).toEqual(['/close'])
  terminal.type(down, enter)
  expect(terminal.calls).toEqual(['/close', '/approve activity'])
  const text = await terminal.frame()
  expect(text).toContain('echo foina')
  expect(text).toContain('Approval activity')
  expect(text).toContain('Workspace /project')
})

test('shows the full read request beside the choices after the workspace header scrolls away', async () => {
  const terminal = fixture(44, 18)
  const id = '35a2b171-a215-44b7-85f4-c151e87b7577'
  const read = {
    ...activity, id, kind: 'tool', approval: 'user',
    tool: { action: 'read_file', path: '/outside/README.md', external: true, startLine: 3, endLine: 7 },
  } satisfies AgentActivity
  terminal.render(running(read, 'Checking the request.\n'.repeat(40)))
  const pending = await terminal.frame()
  expect(pending).toContain(id)
  expect(pending).toContain('read_file pending · Read-only')
  expect(pending).toContain('Workspace /project')
  expect(pending).toContain('/outside/README.md')
  expect(pending).toContain('external: true')
  expect(pending).toContain('startLine: 3')
  expect(pending).toContain('endLine: 7')
  expect(pending).toContain('Approve once')
  expect(pending).toContain('Deny')
  terminal.render(running({ ...read, status: 'failed', failure: 'not-found' }))
  const result = await terminal.frame()
  expect(result).toContain('Approved once')
  expect(result).toContain('failed not-found')
  expect(result).not.toContain('Approve once')
  expect(result).not.toContain('Deny')
})

test('keeps the Approval visible below a long diff and lets users scroll back before deciding', async () => {
  const terminal = fixture(44, 23)
  const id = 'd36a508c-3ce0-40ac-8d99-076c9fd798ab'
  const path = '/outside/' + 'nested-folder/'.repeat(8) + 'status.txt'
  const diff = '-Stage: draft\n' + '+New line\n'.repeat(32) + '+Stage: ready'
  terminal.render(running({
    ...activity, id, kind: 'tool', tool: { action: 'edit_file', path, external: true, mode: 'update', diff },
  }))
  terminal.type(enter)
  expect(terminal.calls).toEqual([])
  const viewport = await terminal.frame()
  expect(viewport).toContain('edit_file')
  expect(viewport).toContain(id)
  expect(viewport).toContain('Workspace /project')
  expect(viewport).toContain('status.txt')
  expect(viewport).toContain('+Stage: ready')
  expect(viewport).toContain('Approve once')
  expect(viewport).toContain('Deny')
  terminal.type(down)
  await terminal.frame('› Approve once')
  terminal.type(top)
  expect(await terminal.frame('-Stage: draft')).not.toContain('Approve once')
  terminal.type(enter)
  expect(await terminal.frame('Approve once')).toContain(id)
  expect(terminal.calls).toEqual([])
})

test('keeps the full request ID beside the choices in a five-row external read', async () => {
  const terminal = fixture(40, 5)
  const id = '5788bf26-adf3-4bda-9192-47cbe03a4b69'
  terminal.render(running({
    ...activity, id, kind: 'tool', tool: { action: 'read_file', path: '/tmp/README.md', external: true },
  }))
  const viewport = await terminal.frame()
  expect(viewport).toContain(id)
  expect(viewport).toContain('read_file · Read-only · External')
  expect(viewport).toContain('/tmp/README.md')
  expect(viewport).toContain('Workspace /project')
  expect(viewport).toContain('Approve once')
  expect(viewport).toContain('Deny')
})

test('keeps the workspace beside a read decision when the target is taller than the terminal', async () => {
  const terminal = fixture(44, 10)
  const id = '5788bf26-adf3-4bda-9192-47cbe03a4b69'
  const path = '/outside/' + 'long-folder/'.repeat(50) + 'README.md'
  terminal.render(running({
    ...activity, id, kind: 'tool', tool: { action: 'read_file', path, external: true },
  }))
  const viewport = await terminal.frame()
  expect(viewport).toContain('read_file · Read-only')
  expect(viewport).toContain('Workspace /project')
  expect(viewport).toContain('README.md')
  expect(viewport).toContain(id)
  expect(viewport).toContain('Approve once')
  expect(viewport).toContain('Deny')
})

test('distinguishes line breaks from spaces in the Approval summary', async () => {
  const terminal = fixture(44, 10)
  terminal.render(running({
    ...activity, kind: 'tool', tool: {
      action: 'run_command', shell: 'sh', external: true,
      command: 'echo Hello\npwd', path: '/outside/one\r\ntwo\x1b[2J',
    },
  }))
  const viewport = await terminal.frame()
  expect(viewport).toContain('"echo Hello\\npwd"')
  expect(viewport).toContain('one\\r\\ntwo\\u001b[2J')
  expect(viewport).not.toContain('echo Hello pwd')
})

test('prioritizes Approval details over the footer when the terminal is very short', async () => {
  const terminal = fixture(44, 5)
  const id = '998934fc-ea82-40e4-8298-ad2771f4d481'
  terminal.render(running({
    ...activity, id, kind: 'tool', tool: {
      action: 'edit_file', path: 'C:\\notes\\status.txt', external: true, mode: 'update', diff: '-one\n+two',
    },
  }))
  const viewport = await terminal.frame()
  expect(viewport).toContain('edit_file')
  expect(viewport).toContain('C:\\notes\\status.txt')
  expect(viewport).toContain('Workspace /project')
  expect(viewport).toContain(id)
  expect(viewport).toContain('Approve once')
  expect(viewport).toContain('Deny')
})

test('requires an explicit denial, closes stale prompts and targets the displayed Run on Escape', async () => {
  const terminal = fixture()
  terminal.render(running(approval))
  terminal.type(escape, '\t', up, enter)
  await Promise.resolve()
  terminal.render(running({ ...approval, id: 'new' }))
  terminal.type(down)
  terminal.render(running())
  terminal.type(enter, escape)
  expect(terminal.calls).toEqual(['/deny activity', '/cancel run'])
})

test('an approval arriving while typing keeps the draft and does not take focus', async () => {
  const terminal = fixture()
  terminal.render(running())
  terminal.type('a')
  terminal.render(running(approval))
  terminal.type('b', down, enter)
  expect(terminal.calls).toEqual([])
  terminal.type('\t', down, enter)
  await Promise.resolve()
  const complete = running()
  complete.snapshot!.runs[0].status = 'completed'
  terminal.render(complete)
  terminal.type(enter)
  expect(terminal.calls).toEqual(['/approve activity', 'ab'])
})

test('submits answers together after selecting, combining choices and text, and skipping', () => {
  const terminal = fixture()
  terminal.render(running({
    ...activity, kind: 'question',
    questions: [
      { question: 'Format?', options: [{ label: 'Text', recommended: true }, { label: 'JSON' }] },
      { question: 'Check?', multiple: true, options: [{ label: 'Types' }, { label: 'Build' }] },
      { question: 'Title?' },
      { question: 'Reviewer?' },
    ],
  }))
  terminal.type(down, enter)
  terminal.type(' ', down, ' ', down, enter, 'x', enter, down, down, enter)
  terminal.type(enter, 'y', enter)
  terminal.type(down, enter)
  expect(terminal.calls).toEqual([])
  terminal.type(up, enter)
  expect(terminal.calls).toEqual(['/answer activity ' + JSON.stringify([
    { selected: [1] }, { selected: [0, 1], text: 'x' }, { selected: [], text: 'y' }, { skipped: true },
  ])])
})

test('shows complete answers when Submit answers is selected in a narrow terminal', async () => {
  const terminal = fixture(44, 23)
  terminal.render(running({
    ...activity, kind: 'question',
    questions: [
      { question: 'Which format should I use for the release notes?', options: [{ label: 'Markdown' }, { label: 'Text' }] },
      { question: 'What should the summary include?', multiple: true, options: [{ label: 'New features' }, { label: 'Fixes' }] },
    ],
  }))
  terminal.type(enter, ' ', down, ' ', up, up, enter)
  terminal.type(enter, down, enter, up)
  const review = (await terminal.frame()).replace(/\s+/g, ' ')
  expect(review).toContain('Which format should I use for the release notes? → Text')
  expect(review).toContain('What should the summary include? → New features, Fixes')
  expect(review).toContain('› Submit answers')
})

test('preserves written answer lines and escapes control characters in the review', async () => {
  const terminal = fixture(44, 23)
  terminal.render(running({
    ...activity, kind: 'question', questions: [{ question: 'Notes\x1b[2J?' }],
  }))
  terminal.type(enter, '\x1b[200~First line\nSecond line\u202e\x1b[201~', enter, up)
  const review = await terminal.frame()
  expect(review).toContain('Notes\\u001b[2J?')
  expect(review).toMatch(/First line\r?\n +Second line\\u202e/)
})

test('a long later answer does not push the selected answer out of view', async () => {
  const terminal = fixture(44, 23)
  terminal.render(running({
    ...activity, kind: 'question',
    questions: [
      { question: 'Format?', options: [{ label: 'Markdown' }, { label: 'Text' }] },
      { question: 'Notes?' },
    ],
  }))
  terminal.type(enter, enter, '\x1b[200~' + 'Release details. '.repeat(80) + '\x1b[201~', enter)
  const viewport = await terminal.frame()
  expect(viewport).toContain('› Format?')
})

test('keeps the selected Question in view and includes the entire long answer at submission', async () => {
  const lines = Array.from({ length: 60 }, (_, i) => 'Release detail ' + i)
  const terminal = fixture(44, 23)
  terminal.render(running({
    ...activity, kind: 'question', questions: [{ question: 'Notes?' }],
  }))
  terminal.type(enter, '\x1b[200~' + lines.join('\n') + '\x1b[201~', enter)
  expect(await terminal.frame()).toContain('› Notes?')
  terminal.type(up)
  const submit = await terminal.frame()
  expect(submit).toContain('› Submit answers')
  const pages = [submit]
  while (!pages.at(-1)!.includes('Review answers')) {
    terminal.type(pageUp)
    pages.push(await terminal.frame())
  }
  const seen = new Set(pages.reverse().flatMap(page => page.match(/Release detail \d+/g) ?? []))
  expect([...seen]).toEqual(lines)
  terminal.type(bottom)
  expect(await terminal.frame()).toContain('› Submit answers')
})

test('keeps the model and multiple-choice shortcuts readable at 44 columns', async () => {
  const terminal = fixture(44, 23)
  terminal.render(running({
    ...activity, kind: 'question',
    questions: [{ question: 'Check?', multiple: true, options: [{ label: 'Types' }, { label: 'Build' }] }],
  }))
  const frame = await terminal.frame()
  expect(frame).toContain('Space toggle')
  expect(frame).toContain('Esc back')
  expect(frame).toContain('model')
})

test('chooses a Session by keyboard and escapes control characters at narrow widths', async () => {
  const terminal = fixture(22)
  terminal.render({ ...draft, menu: { kind: 'join', options: [
    { label: 'One', command: '/join one' }, { label: 'Two', command: '/join two' },
  ] } })
  terminal.type(down, enter)
  await Promise.resolve()
  expect(terminal.calls).toEqual(['/join two'])
  terminal.render(running(undefined, '你好\x1b[2J'))
  const text = await terminal.frame()
  expect(text).toContain('你好\\u001b[2J')
  expect(text).toMatch(/Session\s+session/)
})
