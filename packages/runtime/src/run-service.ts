import {
  ModelError, type ConversationEvent, type ModelFailure, type ModelRef, type ModelService,
  type Run, type RunModel, type RunStatus, type SubmitPrompt, type SubmitResult,
} from './conversation'
import type { openConversationStore } from './conversation-store'
import { canonicalWorkspace } from './sessions'

type Store = ReturnType<typeof openConversationStore>
type Listener = (event: ConversationEvent) => void

const titleTimeout = 20_000
const titlePrompt = 'Write a short title for this conversation opening. Return only the title on one line.'
const maxResponseWireBytes = 6 * 1024 * 1024
const textBatchDelay = 50

function failureCode(error: unknown, fallback: ModelFailure): ModelFailure {
  return error instanceof ModelError ? error.code : fallback
}

export function createRunService(store: Store, models: ModelService) {
  const listeners = new Map<string, Set<Listener>>()
  const active = new Map<string, AbortController>()
  const stopping = new AbortController()
  let submissionOrder = 0
  let recentSuccessfulStart = 0

  function publish(sessionId: string, event: ConversationEvent | undefined) {
    if (!event) return
    for (const listener of listeners.get(sessionId) ?? []) listener(event)
  }

  function settle(sessionId: string, runId: string, status: Exclude<RunStatus, 'running'>, failure?: ModelFailure) {
    if (stopping.signal.aborted) return false
    const event = store.finish(sessionId, runId, status, failure)
    publish(sessionId, event)
    return event !== undefined
  }

  async function reply(
    model: Promise<RunModel>, sessionId: string, run: Run, assistantId: string,
    controller: AbortController, order: number,
  ) {
    const { signal } = controller
    let buffered: string[] = []
    let timer: ReturnType<typeof setTimeout> | undefined
    let wireBytes = 0

    function flush(): boolean {
      if (timer) clearTimeout(timer)
      timer = undefined
      if (signal.aborted || !buffered.length) return !signal.aborted
      const text = buffered.join('')
      buffered = []
      const event = store.append(sessionId, run.id, assistantId, text)
      if (!event) return false
      publish(sessionId, event)
      return true
    }

    function flushSoon() {
      timer ??= setTimeout(() => {
        try {
          if (!flush()) controller.abort()
        } catch {
          controller.abort()
          try {
            settle(sessionId, run.id, 'failed', 'storage')
          } catch {
            // The Runtime will recover the unfinished Run when storage opens again.
          }
        }
      }, textBatchDelay)
    }

    try {
      const resolved = await model
      signal.throwIfAborted()
      const history = store.history(sessionId, run.userMessageId)
      for await (const text of resolved.stream(history, signal)) {
        signal.throwIfAborted()
        if (!text) continue
        const first = wireBytes === 0
        wireBytes += Buffer.byteLength(JSON.stringify(text)) - 2
        if (wireBytes > maxResponseWireBytes) throw new ModelError('provider-unavailable')
        buffered.push(text)
        if (!first) {
          flushSoon()
          continue
        }
        if (!flush()) return
        if (order > recentSuccessfulStart) {
          recentSuccessfulStart = order
          void models.setRecentModel(run.model).catch(() => undefined)
        }
      }
      signal.throwIfAborted()
      if (!wireBytes) throw new ModelError('provider-unavailable')
      if (flush()) settle(sessionId, run.id, 'completed')
    } catch (error) {
      if (!signal.aborted) {
        let failure = failureCode(error, 'storage')
        try {
          if (!flush()) return
        } catch {
          failure = 'storage'
        }
        settle(sessionId, run.id, 'failed', failure)
      }
    } finally {
      if (timer) clearTimeout(timer)
      active.delete(run.id)
    }
  }

  async function title(model: Promise<RunModel>, sessionId: string, opening: string) {
    const signal = AbortSignal.any([stopping.signal, AbortSignal.timeout(titleTimeout)])
    try {
      const resolved = await model
      signal.throwIfAborted()
      let generated = ''
      for await (const text of resolved.stream([{ role: 'user', text: `${titlePrompt}\n\n${opening}` }], signal)) {
        signal.throwIfAborted()
        generated += text
        if (generated.length > 512 || /\r?\n\S/.test(generated.trimStart())) break
      }
      const value = generated.trim().split(/\r?\n/, 1)[0].replace(/^["“]|["”]$/g, '').trim()
      if (!signal.aborted && value && value.length <= 120) publish(sessionId, store.title(sessionId, value))
    } catch {
      // Title generation is best effort and never changes the Run outcome.
    }
  }

  return {
    async submit(input: SubmitPrompt): Promise<SubmitResult> {
      const target: SubmitPrompt = 'workspacePath' in input
        ? { ...input, workspacePath: await canonicalWorkspace(input.workspacePath) }
        : input
      let fallback: ModelRef | null = null
      let configurationFailure: ModelFailure | undefined
      if (!target.model && !('sessionId' in target && store.model(target.sessionId))) {
        try {
          fallback = (await models.configuration()).recentModel
        } catch (error) {
          configurationFailure = failureCode(error, 'storage')
        }
      }
      stopping.signal.throwIfAborted()
      const started = store.start(target, fallback)
      const { result } = started
      if (result.status === 'failed' && configurationFailure) return { status: 'failed', reason: configurationFailure }
      if (!('events' in started)) return result

      const { session, run } = started.result
      const controller = new AbortController()
      active.set(run.id, controller)
      const order = ++submissionOrder
      for (const event of started.events) publish(session.id, event)
      const resolutionSignal = started.titlePrompt === undefined
        ? controller.signal : stopping.signal
      const model = Promise.resolve().then(() => models.resolve(run.model, resolutionSignal))
      void reply(model, session.id, run, started.assistantId, controller, order)
        .catch(() => undefined)
      if (started.titlePrompt !== undefined) void title(model, session.id, started.titlePrompt)
      return result
    },
    observe(sessionId: string, listener: Listener) {
      const snapshot = store.snapshot(sessionId)
      const subscribers = listeners.get(sessionId) ?? new Set<Listener>()
      listeners.set(sessionId, subscribers)
      subscribers.add(listener)
      return {
        snapshot,
        unsubscribe() {
          subscribers.delete(listener)
          if (!subscribers.size && listeners.get(sessionId) === subscribers) listeners.delete(sessionId)
        },
      }
    },
    cancel(sessionId: string, runId: string): boolean {
      const canceled = settle(sessionId, runId, 'canceled')
      if (canceled) active.get(runId)?.abort()
      return canceled
    },
    setModel(sessionId: string, model: ModelRef): void {
      publish(sessionId, store.setModel(sessionId, model))
    },
    close() {
      stopping.abort()
      for (const controller of active.values()) controller.abort()
      listeners.clear()
    },
  }
}
