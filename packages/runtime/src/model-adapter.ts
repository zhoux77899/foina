import type {
  Api, AssistantMessageEventStream, Model, StreamOptions, TranscriptContext, Usage,
} from '@earendil-works/pi-ai'
import { stream as streamAnthropic } from '@earendil-works/pi-ai/api/anthropic-messages'
import { stream as streamGoogle } from '@earendil-works/pi-ai/api/google-generative-ai'
import { stream as streamOpenAIChat } from '@earendil-works/pi-ai/api/openai-completions'
import { stream as streamOpenAIResponses } from '@earendil-works/pi-ai/api/openai-responses'
import { normalizeContext } from '@earendil-works/pi-ai/utils/transcript'
import { ModelError, type ModelFailure, type ModelMessage, type ModelOption, type ModelProtocol, type RunModel } from './conversation'

const chatGptBaseUrl = 'https://api.openai.com/v1'
const keylessPlaceholder = 'foina-no-credential'
const zeroCost = { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 }
const zeroUsage: Usage = { ...zeroCost, totalTokens: 0, cost: { ...zeroCost, total: 0 } }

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

function startStream(target: Target, context: TranscriptContext, options: StreamOptions): AssistantMessageEventStream {
  switch (target.api) {
    case 'openai-completions': return streamOpenAIChat(target, context, options)
    case 'openai-responses': return streamOpenAIResponses(target, context, options)
    case 'anthropic-messages': return streamAnthropic(target, context, options)
    case 'google-generative-ai': return streamGoogle(target, context, options)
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

function captureTarget(target: Target, apiKey?: string, authenticationFailure?: ModelFailure): RunModel {
  const origin = new URL(target.baseUrl).origin
  return {
    async *stream(messages, signal) {
      let status: number | undefined
      let pending = ''
      try {
        signal.throwIfAborted()
        const events = startStream(target, makeContext(target, messages), {
          apiKey: apiKey ?? keylessPlaceholder,
          cacheRetention: 'none',
          env: {},
          fetch: guardedProviderFetch(origin, apiKey === undefined, (receivedStatus) => { status = receivedStatus }),
          maxRetries: 0,
          signal,
          transport: 'sse',
        })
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
  }
}

function modelTarget(protocol: ModelProtocol, baseUrl: string, providerId: string, option: ModelOption): Target {
  return {
    api: protocol, baseUrl, provider: providerId, id: option.id, name: option.label,
    input: ['text'], reasoning: false, contextWindow: 32_768, maxTokens: 4_096, cost: zeroCost,
  }
}

export function customRunModel(protocol: ModelProtocol, baseUrl: string, providerId: string, option: ModelOption, apiKey?: string): RunModel {
  return captureTarget(modelTarget(protocol, baseUrl, providerId, option), apiKey)
}

export function chatGptRunModel(option: ModelOption, accessToken: string): RunModel {
  // Pi enables the subscription-specific Responses request shape for this provider and URL.
  return captureTarget(modelTarget('openai-responses', chatGptBaseUrl, 'openai', option), accessToken, 'sign-in-required')
}
