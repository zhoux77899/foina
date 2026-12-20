import { randomUUID } from 'node:crypto'
import { answersMatchQuestions, isAgentAnswers } from '../../../packages/runtime/src/agent-questions'
import { RuntimeError, type RuntimeClient } from '../../../packages/runtime/src/client'
import { applyConversationUpdate, type ConversationUpdate, type ModelRef } from '../../../packages/runtime/src/conversation'
import { commands, messages, runtimeFailures } from './messages'
import type { Screen, View } from './view'

class CommandError extends Error {}

export function errorMessage(error: unknown): string {
  if (error instanceof CommandError) return error.message
  return error instanceof RuntimeError ? runtimeFailures[error.code] : messages.unexpected
}

export function createSessionClient(client: RuntimeClient, workspace: string, view: View) {
  let screen: Screen = { workspace, snapshot: null, model: null }
  let observation: AbortController | undefined
  let models: { label: string; ref: ModelRef }[] = []
  let closed = false
  let eof = false
  let awaiting: ((state: Screen) => boolean) | undefined
  let unconfirmed: { id: string; text: string; model: ModelRef | null } | undefined
  let resolveExit: (code: number) => void
  const exit = new Promise<number>(resolve => { resolveExit = resolve })

  function close(code = 0, error?: string) {
    if (closed) return
    closed = true
    observation?.abort()
    view.close(error)
    resolveExit(code)
  }

  // Commands and observations travel on separate sockets. An acknowledgement
  // can reach a pipe before the matching Run or decision appears in the stream.
  function finishInput() {
    eof = true
    const snapshot = screen.snapshot
    const run = snapshot?.runs.at(-1)
    if (awaiting?.(screen)) return
    if (run?.status === 'running' && !snapshot?.activities.some(item => item.status === 'pending')) return
    close(run?.status === 'failed' ? 1 : 0)
  }

  function render(update: Partial<Screen>, event?: ConversationUpdate) {
    if (closed) return
    screen = { ...screen, ...update }
    view.render(screen, event)
  }

  function update(event: ConversationUpdate) {
    const snapshot = applyConversationUpdate(screen.snapshot, event)
    if (!snapshot) return
    render({ snapshot, model: snapshot.model, menu: event.type === 'snapshot' ? undefined : screen.menu }, event)
    if (eof) finishInput()
  }

  async function observe(id: string) {
    // Switch only after a complete snapshot, so a failed join leaves the previous chat usable.
    const next = new AbortController()
    const stream = client.observeConversation(id, next.signal)[Symbol.asyncIterator]()
    const first = await stream.next()
    if (first.done || first.value.type !== 'snapshot') throw new RuntimeError('incompatible')
    if (closed) {
      next.abort()
      return
    }
    observation?.abort()
    observation = next
    awaiting = undefined
    unconfirmed = undefined
    update(first.value)
    async function follow() {
      let reason = ''
      try {
        while (!next.signal.aborted) {
          const event = await stream.next()
          if (event.done || next.signal.aborted) break
          update(event.value)
        }
      } catch (error) {
        reason = errorMessage(error) + '\n'
      }
      if (!next.signal.aborted) close(1, reason + messages.disconnected(id))
    }
    void follow()
  }

  async function join(id: string) {
    const session = await client.openSession(id)
    if (!session || session.workspacePath !== workspace) throw new CommandError(messages.notFound)
    await observe(session.id)
  }

  async function chooseSession() {
    const sessions = await client.listSessions(workspace)
    if (!sessions.length) return view.notice(messages.empty)
    render({ menu: { kind: 'join', options: sessions.map(session => ({
      label: session.title, detail: session.id, command: '/join ' + session.id,
    })) } })
  }

  async function configuration() {
    const result = await client.modelCommand({ action: 'configuration' })
    if (result.status !== 'configuration') {
      view.notice(result.status === 'failed' ? result.reason : messages.noModels)
      return
    }
    return result.configuration
  }

  async function draft(picker = false) {
    const config = await configuration()
    observation?.abort()
    observation = undefined
    awaiting = undefined
    unconfirmed = undefined
    render({ menu: undefined, snapshot: null, model: config?.recentModel ?? null })
    if (picker) await chooseSession()
    else if (config && !config.recentModel) view.notice(config.connections.length ? messages.chooseModel : messages.noModels)
  }

  async function chooseModel(number: string) {
    if (!number || screen.menu?.kind !== 'model') {
      const config = await configuration()
      if (!config) throw new CommandError(messages.modelUnavailable)
      models = config.connections.flatMap(connection => connection.models.map(model => ({
        label: model.label + ' · ' + connection.label, ref: { connectionId: connection.id, modelId: model.id },
      })))
    }
    if (!models.length) throw new CommandError(messages.noModels)
    if (!number) {
      render({ menu: { kind: 'model', options: models.map(({ label }, index) => ({
        label, command: '/model ' + (index + 1),
      })) } })
      return
    }
    const model = models[Number(number) - 1]?.ref
    if (!model) throw new CommandError(messages.modelUnavailable)
    if (screen.snapshot) await client.setSessionModel(screen.snapshot.session.id, model)
    render({ menu: undefined, model })
  }

  async function answer(command: string, args: string) {
    const [id] = args.split(/\s+/, 1)
    const snapshot = screen.snapshot
    const pending = snapshot?.activities.find(item => item.id === id && item.status === 'pending')
    if (!snapshot || !pending) throw new CommandError(messages.stale)
    const sessionId = snapshot.session.id
    if (command === '/answer' && pending.kind === 'question') {
      let answers: unknown
      try {
        answers = JSON.parse(args.slice(id.length))
      } catch {
        throw new CommandError(messages.invalidAnswers)
      }
      if (!isAgentAnswers(answers) || !answersMatchQuestions(pending.questions, answers)) {
        throw new CommandError(messages.invalidAnswers)
      }
      const result = await client.answerAgentQuestion(sessionId, id, answers)
      if (result.status === 'stale') throw new CommandError(messages.stale)
    } else if (command !== '/answer' && pending.kind === 'tool' && id === args) {
      const result = await client.answerAgentApproval(sessionId, id, command === '/approve' ? 'approve' : 'deny')
      if (result.status === 'stale') throw new CommandError(messages.stale)
    } else throw new CommandError(messages.stale)
    awaiting = ({ snapshot }) => !!snapshot?.activities.some(item => item.id === id && item.status === 'pending')
  }

  async function command(name: string, args: string) {
    const sessionId = screen.snapshot?.session.id
    switch (name) {
      case '/help': return view.notice(commands)
      case '/close': return render({ menu: undefined })
      case '/new': return draft()
      case '/join': return args ? join(args) : chooseSession()
      case '/model': return chooseModel(args)
      case '/cancel': {
        const run = screen.snapshot?.runs.at(-1)
        if (!sessionId || run?.status !== 'running' || (args && args !== run.id)
          || !await client.cancelRun(sessionId, run.id)) throw new CommandError(messages.noRun)
        awaiting = ({ snapshot }) => !!snapshot?.runs.some(item => item.id === run.id && item.status === 'running')
        return
      }
      case '/approve':
      case '/deny':
      case '/answer': return answer(name, args)
      case '/output': {
        const output = sessionId && args ? await client.agentOutput(sessionId, args) : null
        return view.notice(output?.text ?? messages.noOutput)
      }
      default: throw new CommandError(messages.unknown)
    }
  }

  async function submit(line: string) {
    if (closed || !line.trim()) return true
    try {
      if (line.trim() === '/exit') {
        close()
        return true
      }
      if (line.startsWith('/') && !line.startsWith('//')) {
        const [name] = line.split(/\s+/, 1)
        await command(name, line.slice(name.length).trim())
        return true
      }
      const text = line.startsWith('//') ? line.slice(1) : line
      const target = screen.snapshot ? { sessionId: screen.snapshot.session.id }
        : { workspacePath: workspace, model: screen.model ?? undefined }
      // The same input after a lost acknowledgement must resolve to the original Run.
      if (unconfirmed?.text !== text || unconfirmed.model?.connectionId !== screen.model?.connectionId
        || unconfirmed.model?.modelId !== screen.model?.modelId) {
        unconfirmed = { id: randomUUID(), text, model: screen.model }
      }
      const result = await client.submitPrompt({ ...target, requestId: unconfirmed.id, text })
      unconfirmed = undefined
      if (result.status !== 'accepted') {
        if (result.status === 'busy') view.busy(result.runId)
        else view.notice(result.reason === 'model-required' ? messages.chooseModel : result.reason)
        return false
      }
      if (!screen.snapshot && !closed) {
        try {
          await observe(result.session.id)
        } catch {
          close(1, messages.disconnected(result.session.id))
        }
      }
      awaiting = ({ snapshot }) => !snapshot?.runs.some(item => item.id === result.run.id)
      return true
    } catch (error) {
      view.notice(errorMessage(error))
      return false
    }
  }

  return {
    async start(id?: string) {
      try {
        if (id) return await join(id)
        await draft(id === '')
      } catch (error) {
        close(1, errorMessage(error))
      }
    },
    submit, finishInput, close, exit,
  }
}
