import type {
  Api, AssistantMessage, AssistantMessageEvent, AssistantMessageEventStream, Message, Model,
  StreamOptions, ToolCall, TranscriptContext, Usage,
} from '@earendil-works/pi-ai'
import { stream as streamAnthropic } from '@earendil-works/pi-ai/api/anthropic-messages'
import { stream as streamGoogle } from '@earendil-works/pi-ai/api/google-generative-ai'
import { stream as streamOpenAIChat } from '@earendil-works/pi-ai/api/openai-completions'
import { stream as streamOpenAIResponses } from '@earendil-works/pi-ai/api/openai-responses'
import { ANTHROPIC_MODELS } from '@earendil-works/pi-ai/providers/anthropic.models'
import { GOOGLE_MODELS } from '@earendil-works/pi-ai/providers/google.models'
import { OPENAI_MODELS } from '@earendil-works/pi-ai/providers/openai.models'
import { OPENAI_CODEX_MODELS } from '@earendil-works/pi-ai/providers/openai-codex.models'
import { normalizeContext } from '@earendil-works/pi-ai/utils/transcript'
import type { AgentAssistantTurn, AgentModelMessage, AgentModelOutput, AgentToolCall, AgentTurnInput, AgentTurnResult } from './agent-model'
import { ModelError, type ModelFailure, type ModelMessage, type ModelOption, type ModelProtocol, type RunModel } from './conversation'

const chatGptBaseUrl = 'https://api.openai.com/v1'
const keylessPlaceholder = 'foina-no-credential'
const zeroCost = { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 }
const zeroUsage: Usage = { ...zeroCost, totalTokens: 0, cost: { ...zeroCost, total: 0 } }
const maxReplayBytes = 512 * 1024

type Target = { [Protocol in ModelProtocol]: Model<Protocol> }[ModelProtocol]

export function providerFailure(status: number | undefined, authenticationFailure: ModelFailure = 'invalid-credentials'): ModelFailure {
  switch (status) {
    case 401:
    case 403: return authenticationFailure
    case 404:
    case 410: return 'model-unavailable'
    case 429: return 'rate-limited'
    case 400:
    case 422: return 'invalid-configuration'
    default: return 'provider-unavailable'
  }
}

export function guardedProviderFetch(origin: string, keyless: boolean, onStatus?: (status: number) => void): typeof fetch {
  return async (input, options) => {
    const url = new URL(input instanceof Request ? input.url : input)
    if (url.origin !== origin || url.username || url.password) throw new ModelError('provider-unavailable')
    const headers = new Headers(options?.headers ?? (input instanceof Request ? input.headers : undefined))
    if (keyless) {
      headers.delete('authorization')
      headers.delete('x-api-key')
      headers.delete('x-goog-api-key')
      if (url.searchParams.has('key')) throw new ModelError('provider-unavailable')
    }
    // SDKs can require a nonempty key even for a keyless endpoint. Only the guarded fetch reaches the network.
    const response = await fetch(input, { ...options, headers, redirect: 'error' })
    onStatus?.(response.status)
    return response
  }
}

function startStream(target: Target, context: TranscriptContext, options: StreamOptions, agent = false): AssistantMessageEventStream {
  const reasoning = agent && target.reasoning
  switch (target.api) {
    case 'openai-completions':
      return streamOpenAIChat(target, context, reasoning ? { ...options, reasoningEffort: 'low' } : options)
    case 'openai-responses':
      return streamOpenAIResponses(target, context, reasoning ? { ...options, reasoningEffort: 'low', reasoningSummary: 'auto' } : options)
    case 'anthropic-messages':
      return streamAnthropic(target, context, reasoning ? { ...options, thinkingEnabled: true, thinkingDisplay: 'summarized' } : options)
    case 'google-generative-ai':
      return streamGoogle(target, context, reasoning ? { ...options, thinking: { enabled: true } } : options)
  }
}

function makeContext(target: Model<Api>, messages: ModelMessage[]): TranscriptContext {
  return normalizeContext({ messages: messages.map(({ role, text }) => {
    const timestamp = Date.now()
    if (role === 'user') return { role, content: text, timestamp }
    return {
      role, content: [{ type: 'text', text }], timestamp,
      api: target.api, provider: target.provider, model: target.id, usage: zeroUsage, stopReason: 'stop',
    }
  }) })
}

type ReplayContent = Pick<AssistantMessage, 'api' | 'provider' | 'model' | 'content'>

function providerReplay(turn: AgentAssistantTurn): ReplayContent | undefined {
  if (!turn.providerReplay) return undefined
  try {
    const replay = JSON.parse(turn.providerReplay.json) as Partial<ReplayContent> | null
    if (replay && typeof replay.api === 'string' && typeof replay.provider === 'string'
      && typeof replay.model === 'string' && Array.isArray(replay.content)) return replay as ReplayContent
  } catch {
    // Older or incomplete replay data can still be represented by the Foina transcript.
  }
  return undefined
}

function makeAgentContext(target: Target, key: string, { messages, tools, systemPrompt }: AgentTurnInput): TranscriptContext {
  return normalizeContext({
    systemPrompt, ...(tools.length && { tools: [...tools] }),
    messages: messages.map((message): Message => agentMessage(target, key, message)),
  })
}

function agentMessage(target: Target, key: string, message: AgentModelMessage): Message {
  const timestamp = Date.now()
  if (message.role === 'user') return { role: 'user', content: message.text, timestamp }
  if (message.role === 'tool') return {
    role: 'toolResult', toolCallId: message.callId, toolName: message.name,
    content: [{ type: 'text', text: message.text }], isError: message.isError, timestamp,
  }

  const replay = message.providerReplay?.key === key ? providerReplay(message) : undefined
  const content: AssistantMessage['content'] = message.text ? [{ type: 'text', text: message.text }] : []
  for (const call of message.calls) {
    content.push({ type: 'toolCall', id: call.id, name: call.name, arguments: call.arguments as ToolCall['arguments'] })
  }
  return {
    role: 'assistant', api: replay?.api ?? target.api,
    provider: replay?.provider ?? 'foina-transcript', model: replay?.model ?? target.id,
    content: replay?.content ?? content, timestamp, usage: zeroUsage,
    stopReason: message.calls.length ? 'toolUse' : 'stop',
  }
}

function containsCredential(json: string, credential?: string) {
  return !!credential && json.includes(JSON.stringify(credential).slice(1, -1))
}

function completedTurn(message: AssistantMessage, text: string, key: string, credential?: string): AgentTurnResult {
  if (message.stopReason === 'length') return { role: 'assistant', text, calls: [], stopReason: 'truncated' }
  if (message.stopReason !== 'stop' && message.stopReason !== 'toolUse') throw new ModelError('provider-unavailable')
  const stopReason = message.stopReason === 'toolUse' ? 'tool-use' : 'stop'
  const calls: AgentToolCall[] = []
  const ids = new Set<string>()
  for (const item of message.content) {
    if (item.type !== 'toolCall') continue
    if (stopReason !== 'tool-use' || !item.id || !item.name
      || ids.has(item.id) || containsCredential(JSON.stringify([item.id, item.name]), credential)) {
      throw new ModelError('provider-unavailable')
    }
    ids.add(item.id)
    const argumentsContainCredential = containsCredential(JSON.stringify(item.arguments), credential)
    const invalid = item.argumentsError !== undefined || argumentsContainCredential
    calls.push({ id: item.id, name: item.name, arguments: argumentsContainCredential ? {} : item.arguments, ...(invalid && { invalid }) })
  }
  if (stopReason === 'tool-use' && !calls.length) throw new ModelError('provider-unavailable')

  const { api, provider, model, content } = message
  const json = JSON.stringify({ api, provider, model, content })
  const textEcho = credential && content.filter((block) => block.type === 'text').map((block) => block.text).join('').includes(credential)
  const canReplay = Buffer.byteLength(json) <= maxReplayBytes && !textEcho && !containsCredential(json, credential)
  return { role: 'assistant', text, calls, stopReason, ...(canReplay && { providerReplay: { key, json } }) }
}

function publicThinking(target: Target, event: AssistantMessageEvent): string | undefined {
  if (target.api === 'openai-responses' && event.type === 'thinking_end') {
    const block = event.partial.content[event.contentIndex]
    if (block?.type !== 'thinking' || block.redacted || !block.thinkingSignature) return
    // Pi combines raw reasoning and the public summary in this event. Only the
    // provider's explicit summary fields can be shown or stored in the timeline.
    try {
      const item = JSON.parse(block.thinkingSignature) as { summary?: { type: string; text: string }[] }
      if (Array.isArray(item.summary)) {
        return item.summary.filter((part) => part?.type === 'summary_text' && typeof part.text === 'string')
          .map((part) => part.text).join('\n\n')
      }
    } catch {
      return undefined
    }
  }
  if (event.type === 'thinking_delta' && ((target.api === 'anthropic-messages' && target.reasoning)
    || target.api === 'google-generative-ai')) {
    const block = event.partial.content[event.contentIndex]
    if (block?.type === 'thinking' && !block.redacted) return event.delta
  }
}

function redactCredential(text: string, secret: string): { visible: string; pending: string } {
  let visible = ''
  let cursor = 0
  for (let start = text.indexOf(secret[0]); start !== -1; start = text.indexOf(secret[0], start + 1)) {
    if (text.startsWith(secret, start)) {
      visible += text.slice(cursor, start) + '[REDACTED]'
      cursor = start + secret.length
      start = cursor - 1
    } else if (text.length - start < secret.length && secret.startsWith(text.slice(start))) {
      return { visible: visible + text.slice(cursor, start), pending: text.slice(start) }
    }
  }
  return { visible: visible + text.slice(cursor), pending: '' }
}

function captureTarget(target: Target, apiKey?: string, authenticationFailure?: ModelFailure, connection = target.provider): RunModel {
  const origin = new URL(target.baseUrl).origin
  const agentTarget = reasoningTarget(target, authenticationFailure === 'sign-in-required')
  const replayKey = JSON.stringify([target.api, target.provider, target.id, target.baseUrl, connection])

  function options(signal: AbortSignal, onStatus: (status: number) => void): StreamOptions {
    return {
      apiKey: apiKey ?? keylessPlaceholder,
      cacheRetention: 'none',
      env: {},
      fetch: guardedProviderFetch(origin, apiKey === undefined, onStatus),
      maxRetries: 0,
      signal,
      transport: 'sse',
    }
  }

  return {
    async *stream(messages, signal) {
      let status: number | undefined
      let pending = ''
      try {
        signal.throwIfAborted()
        const events = startStream(target, makeContext(target, messages), options(signal, (receivedStatus) => { status = receivedStatus }))
        for await (const event of events) {
          signal.throwIfAborted()
          if (event.type === 'text_delta') {
            const next = apiKey ? redactCredential(pending + event.delta, apiKey) : { visible: event.delta, pending: '' }
            pending = next.pending
            if (next.visible) yield next.visible
          }
          if (event.type === 'done' && (event.reason === 'stop' || event.reason === 'length')) {
            if (pending) yield pending
            return
          }
          if (event.type === 'error') throw new ModelError(providerFailure(status, authenticationFailure))
        }
        throw new ModelError('provider-unavailable')
      } catch (error) {
        signal.throwIfAborted()
        if (error instanceof ModelError) throw error
        throw new ModelError(providerFailure(status, authenticationFailure))
      }
    },
    async turn(input: AgentTurnInput, signal: AbortSignal, emit: (event: AgentModelOutput) => void) {
      let status: number | undefined
      let text = ''
      const pending = { text: '', thinking: '' }

      function push(type: AgentModelOutput['type'], delta: string) {
        const combined = pending[type] + delta
        const next = apiKey ? redactCredential(combined, apiKey) : { visible: combined, pending: '' }
        pending[type] = next.pending
        output(type, next.visible)
      }

      function output(type: AgentModelOutput['type'], delta: string) {
        if (!delta) return
        if (type === 'text') text += delta
        emit({ type, delta })
      }

      try {
        signal.throwIfAborted()
        const events = startStream(agentTarget, makeAgentContext(agentTarget, replayKey, input),
          options(signal, (receivedStatus) => { status = receivedStatus }), true)
        for await (const event of events) {
          signal.throwIfAborted()
          if (event.type === 'text_delta') push('text', event.delta)
          const summary = publicThinking(agentTarget, event)
          if (summary) push('thinking', summary)
          if (event.type === 'done') {
            if (!text && !pending.text) {
              for (const block of event.message.content) if (block.type === 'text') push('text', block.text)
            }
            output('thinking', pending.thinking)
            output('text', pending.text)
            return completedTurn(event.message, text, replayKey, apiKey)
          }
          if (event.type === 'error') throw new ModelError(providerFailure(status, authenticationFailure))
        }
        throw new ModelError('provider-unavailable')
      } catch (error) {
        signal.throwIfAborted()
        if (error instanceof ModelError) throw error
        throw new ModelError(providerFailure(status, authenticationFailure))
      }
    },
  }
}

function reasoningTarget(target: Target, chatGpt: boolean): Target {
  const hostname = new URL(target.baseUrl).hostname
  switch (target.api) {
    case 'openai-completions':
    case 'openai-responses': {
      if (hostname !== 'api.openai.com') return target
      const known = Object.values(OPENAI_MODELS).find((model) => model.id === target.id)
        ?? (chatGpt ? Object.values(OPENAI_CODEX_MODELS).find((model) => model.id === target.id) : undefined)
      return known?.reasoning ? { ...target, reasoning: true, thinkingLevelMap: known.thinkingLevelMap } : target
    }
    case 'anthropic-messages': {
      if (hostname !== 'api.anthropic.com') return target
      const known = Object.values(ANTHROPIC_MODELS).find((model) => model.id === target.id)
      return known?.reasoning ? { ...target, reasoning: true, compat: { forceAdaptiveThinking: known.compat?.forceAdaptiveThinking } } : target
    }
    case 'google-generative-ai':
      return hostname === 'generativelanguage.googleapis.com' && Object.values(GOOGLE_MODELS).some((model) => model.id === target.id && model.reasoning)
        ? { ...target, reasoning: true } : target
  }
}

function modelTarget(protocol: ModelProtocol, baseUrl: string, providerId: string, option: ModelOption): Target {
  return {
    api: protocol, baseUrl, provider: providerId, id: option.id, name: option.label,
    input: ['text'], reasoning: false, contextWindow: 32_768, maxTokens: 4_096, cost: zeroCost,
  }
}

export function customRunModel(protocol: ModelProtocol, baseUrl: string, providerId: string, option: ModelOption, apiKey?: string, credentialId?: string): RunModel {
  return captureTarget(modelTarget(protocol, baseUrl, providerId, option), apiKey, undefined, credentialId)
}

export function chatGptRunModel(option: ModelOption, accessToken: string, connection?: string): RunModel {
  // Pi enables the subscription-specific Responses request shape for this provider and URL.
  return captureTarget(modelTarget('openai-responses', chatGptBaseUrl, 'openai', option), accessToken, 'sign-in-required', connection)
}
