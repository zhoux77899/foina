import { randomUUID } from 'node:crypto'
import type {
  AgentAnswer, AgentQuestionActivity, AgentSkills, AgentThinkingActivity, AgentToolActivity,
  ApprovalDecision, ApprovalResult, QuestionResult,
} from './agent'
import type { AgentModelMessage, AgentModelOutput, AgentToolCall } from './agent-model'
import { agentInstructions, agentRequest } from './agent-prompt'
import { answersMatchQuestions, isAgentAnswers, questionBatch, questionResultText, questionToolDefinition } from './agent-questions'
import { AgentToolError, agentToolDefinitions, discoverAgentSkills, prepareAgentTool, type AgentSkill } from './agent-tools'
import { reviewCompletion } from './completion-review'
import {
  ModelError, type ConversationEvent, type ModelFailure, type ModelRef, type ModelService,
  type Run, type RunEndReason, type RunModel, type RunStatus, type SubmitPrompt, type SubmitResult,
} from './conversation'
import type { openConversationStore } from './conversation-store'
import { loadProjectRules, resolveProjectContext, type ProjectContext } from './project-context'
import { isApprovalDecision, RuntimeError } from './protocol'
import { canonicalWorkspace } from './sessions'

type Store = ReturnType<typeof openConversationStore>
type Listener = (event: ConversationEvent) => void
type PendingInput<T> = (sessionId: string, value: T) => boolean

const titleTimeout = 20_000
const titlePrompt = 'Write a short title for this conversation opening. Return only the title on one line.'
const maxResponseWireBytes = 6 * 1024 * 1024
const textBatchDelay = 50
const maxSummaryLength = 24_000
const recoveryPrompt = 'Foina could not use the previous reply. It was empty or cut off. Continue from the recorded tool results and provide a complete next reply. Avoid repeating actions that have already run.'

interface RunServiceOptions {
  prepareTool?: typeof prepareAgentTool
  privateDirectories?: readonly string[]
  reviewTimeout?: number
}

function failureCode(error: unknown, fallback: ModelFailure): ModelFailure {
  return error instanceof ModelError ? error.code : fallback
}

export function createRunService(store: Store, models: ModelService, {
  prepareTool = prepareAgentTool, privateDirectories = [], reviewTimeout = 30_000,
}: RunServiceOptions = {}) {
  const listeners = new Map<string, Set<Listener>>()
  const active = new Map<string, AbortController>()
  const executions = new Map<string, { sessionId: string; finished: Promise<unknown> }>()
  const approvals = new Map<string, PendingInput<ApprovalDecision>>()
  const questions = new Map<string, PendingInput<AgentAnswer[]>>()
  const stopping = new AbortController()
  let submissionOrder = 0
  let recentSuccessfulStart = 0

  function publish(sessionId: string, event: ConversationEvent | undefined) {
    if (!event) return
    for (const listener of listeners.get(sessionId) ?? []) listener(event)
  }

  function settle(
    sessionId: string, runId: string, status: Exclude<RunStatus, 'running'>,
    reason?: ModelFailure | RunEndReason, transcript?: readonly AgentModelMessage[],
  ) {
    if (stopping.signal.aborted) return false
    const events = store.finish(sessionId, runId, status, reason, transcript)
    for (const event of events ?? []) publish(sessionId, event)
    return events !== undefined
  }

  function waitForInput<T, R>(
    sessionId: string, activity: AgentToolActivity | AgentQuestionActivity, signal: AbortSignal,
    pending: Map<string, PendingInput<T>>, record: (value: T) => { event: ConversationEvent | undefined; result: R },
  ): Promise<R> {
    signal.throwIfAborted()
    return new Promise((resolve, reject) => {
      function stop() {
        pending.delete(activity.id)
        reject(signal.reason)
      }
      signal.addEventListener('abort', stop, { once: true })
      pending.set(activity.id, (targetSession, value) => {
        if (targetSession !== sessionId) return false
        const { event, result } = record(value)
        if (!event) return false
        pending.delete(activity.id)
        signal.removeEventListener('abort', stop)
        resolve(result)
        publish(sessionId, event)
        return true
      })
      try {
        const event = store.activity(sessionId, activity)
        if (!event) throw new Error('Run ended before requesting input')
        publish(sessionId, event)
      } catch (error) {
        pending.delete(activity.id)
        signal.removeEventListener('abort', stop)
        reject(error)
      }
    })
  }

  async function runTool(
    sessionId: string, project: ProjectContext, run: Run, afterMessageId: string,
    call: AgentToolCall, skills: AgentSkill[], signal: AbortSignal,
  ): Promise<Extract<AgentModelMessage, { role: 'tool' }>> {
    const activityId = randomUUID()
    const result = (text: string, isError: boolean) => ({
      role: 'tool' as const, callId: call.id, name: call.name, text, isError, activityId,
    })
    let activity: AgentToolActivity = {
      id: activityId, runId: run.id, afterMessageId, kind: 'tool',
      tool: { action: 'invalid', name: call.name.slice(0, 100) }, status: 'failed',
    }
    try {
      signal.throwIfAborted()
      if (call.invalid) throw new AgentToolError('invalid-arguments')
      const prepared = await prepareTool(call.name, call.arguments, project.workspacePath, skills, project)
      signal.throwIfAborted()
      activity = { ...activity, tool: prepared.details, status: 'pending', approval: prepared.approvalRequired ? 'user' : 'automatic' }
      if (!prepared.approvalRequired) {
        publish(sessionId, store.activity(sessionId, { ...activity, status: 'running' }))
      } else {
        const decision = await waitForInput(sessionId, activity, signal, approvals, (value) => ({
          event: store.activity(sessionId, { ...activity, status: value === 'approve' ? 'running' : 'denied' }),
          result: value,
        }))
        if (decision !== 'approve') return result('The user denied this tool call.', true)
      }
      signal.throwIfAborted()
      const finished = prepared.execute(signal)
      executions.set(run.id, { sessionId, finished })
      const output = await finished.finally(() => executions.delete(run.id))
      signal.throwIfAborted()
      const failed = output.exitCode !== undefined && output.exitCode !== 0
      publish(sessionId, store.activity(sessionId, {
        ...activity, status: failed ? 'failed' : 'succeeded', hasOutput: activity.tool.action !== 'edit_file',
        exitCode: output.exitCode, truncated: output.truncated,
      }, output))
      const text = output.exitCode === undefined ? output.text : `Exit code: ${output.exitCode}\n${output.text}`
      return result(output.truncated ? `${text}\n[Output truncated]` : text, failed)
    } catch (error) {
      signal.throwIfAborted()
      if (!(error instanceof AgentToolError)) throw error
      publish(sessionId, store.activity(sessionId, { ...activity, status: 'failed', failure: error.code }))
      return result(`Foina tool error: ${error.code}.`, true)
    }
  }

  async function reply(
    model: Promise<RunModel>, sessionId: string, workspacePath: string, run: Run, assistantId: string,
    controller: AbortController, order: number,
  ) {
    const { signal } = controller
    let buffered: string[] = []
    let timer: ReturnType<typeof setTimeout> | undefined
    let wireBytes = 0
    let thinking: AgentThinkingActivity | undefined
    let summaryDirty = false
    let sectionHasText = false

    function flush(): boolean {
      if (timer) clearTimeout(timer)
      timer = undefined
      if (signal.aborted) return false
      if (thinking && summaryDirty) {
        summaryDirty = false
        publish(sessionId, store.activity(sessionId, thinking))
      }
      if (!buffered.length) return true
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

    function nextAssistant() {
      const event = store.nextAssistant(sessionId, run.id)
      if (!event) throw new Error('Run ended before the next response')
      assistantId = event.message.id
      sectionHasText = false
      publish(sessionId, event)
    }

    function completeThinking() {
      if (!thinking) return
      publish(sessionId, store.activity(sessionId, { ...thinking, status: 'completed' }))
      thinking = undefined
      summaryDirty = false
    }

    function onOutput({ type, delta }: AgentModelOutput) {
      signal.throwIfAborted()
      if (!delta) return
      if (type === 'thinking') {
        if (!thinking) {
          flush()
          thinking = {
            id: randomUUID(), runId: run.id, afterMessageId: assistantId, kind: 'thinking',
            summary: delta.slice(0, maxSummaryLength), status: 'running',
          }
          publish(sessionId, store.activity(sessionId, thinking))
        } else if (thinking.summary.length < maxSummaryLength) {
          thinking = { ...thinking, summary: (thinking.summary + delta).slice(0, maxSummaryLength) }
          summaryDirty = true
          flushSoon()
        }
        return
      }
      if (thinking) {
        completeThinking()
        nextAssistant()
      }
      const first = !sectionHasText
      sectionHasText = true
      wireBytes += Buffer.byteLength(JSON.stringify(delta)) - 2
      if (wireBytes > maxResponseWireBytes) throw new ModelError('provider-unavailable')
      buffered.push(delta)
      if (!first) {
        flushSoon()
        return
      }
      flush()
      if (order > recentSuccessfulStart) {
        recentSuccessfulStart = order
        void models.setRecentModel(run.model).catch(() => undefined)
      }
    }

    try {
      const resolved = await model
      signal.throwIfAborted()
      const priorHistory = store.agentHistory(sessionId, run.userMessageId)
      const prompt = priorHistory.pop()?.text ?? ''
      const project = await resolveProjectContext(workspacePath, privateDirectories, signal)
      const [skills, rules] = await Promise.all([discoverAgentSkills(project, signal), loadProjectRules(project, signal)])
      signal.throwIfAborted()
      const transcript: AgentModelMessage[] = []
      const activations: { name: string; text: string }[] = []
      const explicitSkills = new Set(Array.from(prompt.matchAll(/(?<![\w$])\$([a-z0-9]+(?:-[a-z0-9]+)*)\b/g), (match) => match[1]))
      const selected = skills.filter((skill) => explicitSkills.has(skill.name))
      for (const skill of selected) {
        const result = await runTool(sessionId, project, run, assistantId, {
          id: randomUUID(), name: 'use_skill', arguments: { name: skill.name },
        }, skills, signal)
        if (!result.isError) activations.push({ name: skill.name, text: result.text })
      }
      if (selected.length) nextAssistant()
      const messages: AgentModelMessage[] = [...priorHistory, { role: 'user', text: agentRequest(prompt, project, rules, skills, activations) }]
      let recovered = false

      for (;;) {
        signal.throwIfAborted()
        const { stopReason, ...turn } = await resolved.turn({ messages, tools: agentToolDefinitions, systemPrompt: agentInstructions }, signal, onOutput)
        signal.throwIfAborted()
        if (!flush()) return
        completeThinking()

        if (stopReason === 'tool-use' && turn.calls.length) {
          const results: AgentModelMessage[] = []
          const batch = questionBatch(turn.calls)
          if (batch) {
            const [call] = turn.calls
            const activity: AgentQuestionActivity = {
              id: randomUUID(), runId: run.id, afterMessageId: assistantId, kind: 'question', questions: batch, status: 'pending',
            }
            const response = await waitForInput(sessionId, activity, signal, questions, (answers) => {
              if (!isAgentAnswers(answers) || !answersMatchQuestions(batch, answers)) throw new RuntimeError('invalid-request')
              const result: AgentModelMessage = {
                role: 'tool', callId: call.id, name: call.name, activityId: activity.id,
                text: questionResultText(batch, answers), isError: false,
              }
              const event = store.answerQuestion(sessionId, { ...activity, status: 'answered', answers }, [...transcript, turn, result])
              return { event, result }
            })
            signal.throwIfAborted()
            results.push(response)
          } else {
            // A mixed turn was planned without the user's answers. Reject every call before preparing any of them.
            const invalidBatch = turn.calls.some((call) => call.name === questionToolDefinition.name)
            for (const call of turn.calls) {
              const input = invalidBatch ? { ...call, invalid: true } : call
              const result = await runTool(sessionId, project, run, assistantId, input, skills, signal)
              if (invalidBatch) result.text += ' Send ask_question alone with one to four valid questions.'
              results.push(result)
            }
          }
          transcript.push(turn, ...results)
          if (!batch) store.saveTranscript(sessionId, run.id, transcript)
          messages.push(turn, ...results)
        } else if (stopReason !== 'stop' || !turn.text.trim() || turn.calls.length) {
          if (recovered) {
            settle(sessionId, run.id, 'failed', 'incomplete-response')
            return
          }
          recovered = true
          messages.push({ role: 'user', text: recoveryPrompt })
        } else {
          const verdict = await reviewCompletion(resolved, prompt, turn.text, priorHistory, transcript, signal, reviewTimeout)
          signal.throwIfAborted()
          if (!verdict) {
            settle(sessionId, run.id, 'failed', 'completion-unverified')
            return
          }
          if (verdict.decision !== 'continue') {
            settle(sessionId, run.id, 'completed', verdict.decision === 'blocked' ? 'blocked' : undefined, [...transcript, turn])
            return
          }
          messages.push(turn, { role: 'user', text: `Foina completion review requested another pass:\n${verdict.feedback}` })
        }
        if (sectionHasText || stopReason === 'tool-use') {
          nextAssistant()
        }
      }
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
      void reply(model, session.id, session.workspacePath, run, started.assistantId, controller, order)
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
    async cancel(sessionId: string, runId: string): Promise<boolean> {
      const execution = executions.get(runId)
      if (execution?.sessionId === sessionId) {
        active.get(runId)?.abort()
        await execution.finished.catch(() => undefined)
      }
      const canceled = settle(sessionId, runId, 'canceled')
      if (canceled) active.get(runId)?.abort()
      return canceled
    },
    answerApproval(sessionId: string, activityId: string, decision: ApprovalDecision): ApprovalResult {
      if (!isApprovalDecision(decision)) throw new RuntimeError('invalid-request')
      return { status: approvals.get(activityId)?.(sessionId, decision) ? 'accepted' : 'stale' }
    },
    answerQuestion(sessionId: string, activityId: string, answers: AgentAnswer[]): QuestionResult {
      return { status: questions.get(activityId)?.(sessionId, answers) ? 'accepted' : 'stale' }
    },
    output: store.output,
    async skills(workspacePath: string): Promise<AgentSkills> {
      const project = await resolveProjectContext(await canonicalWorkspace(workspacePath), privateDirectories, stopping.signal)
      return { skills: await discoverAgentSkills(project, stopping.signal) }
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
