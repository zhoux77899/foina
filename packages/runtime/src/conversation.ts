import type { Session } from './protocol'
import type { AgentActivity } from './agent'
import type { AgentModelOutput, AgentTurnInput, AgentTurnResult } from './agent-model'

export type ModelProtocol = 'openai-completions' | 'openai-responses' | 'anthropic-messages' | 'google-generative-ai'

export interface ModelRef {
  connectionId: string
  modelId: string
}

export interface ModelOption {
  id: string
  label: string
}

export type ModelFailure = 'model-required' | 'model-unavailable' | 'missing-credentials'
  | 'invalid-credentials' | 'provider-unavailable' | 'rate-limited' | 'invalid-configuration'
  | 'storage' | 'sign-in-required' | 'authorization-declined' | 'authorization-expired'

export class ModelError extends Error {
  constructor(readonly code: ModelFailure) {
    super(`Foina model: ${code}`)
    this.name = 'ModelError'
  }
}

export interface CustomConnection {
  kind: 'custom'
  id: string
  label: string
  protocol: ModelProtocol
  baseUrl: string
  auth: 'api-key' | 'none'
  credential: 'configured' | 'missing' | 'none'
  models: ModelOption[]
}

export interface ChatGptConnection {
  kind: 'chatgpt'
  id: string
  label: string
  email?: string
  readonly accountId?: string
  credential: 'configured' | 'missing'
  models: ModelOption[]
}

export interface ModelConfiguration {
  connections: Array<CustomConnection | ChatGptConnection>
  recentModel: ModelRef | null
}

export interface CustomProviderInput {
  id?: string
  label: string
  protocol: ModelProtocol
  baseUrl: string
  auth: 'api-key' | 'none'
  apiKey?: string
  models: ModelOption[]
}

export type ModelCommand =
  | { action: 'configuration' }
  | { action: 'save-provider'; provider: CustomProviderInput }
  | { action: 'remove-provider'; connectionId: string }
  | { action: 'discover-models'; connectionId: string }
  | { action: 'discover-provider-draft'; provider: CustomProviderInput }
  | { action: 'check-connection'; model: ModelRef }
  | { action: 'start-sign-in'; connectionId?: string }
  | { action: 'sign-in-status' | 'cancel-sign-in'; attemptId: string }
  | { action: 'sign-out'; connectionId: string }

export type ModelCommandResult =
  | { status: 'configuration'; configuration: ModelConfiguration }
  | { status: 'models'; models: ModelOption[] }
  | { status: 'sign-in-started'; attemptId: string; authorizationUrl: string }
  | { status: 'pending' | 'connected' | 'canceled' | 'success' | 'revocation-unconfirmed' }
  | { status: 'failed'; reason: ModelFailure }

export interface ModelMessage {
  role: 'user' | 'assistant'
  text: string
}

export interface RunModel {
  stream(messages: ModelMessage[], signal: AbortSignal): AsyncIterable<string>
  turn(input: AgentTurnInput, signal: AbortSignal, emit: (event: AgentModelOutput) => void): Promise<AgentTurnResult>
}

export interface ModelService {
  configuration(): ModelConfiguration | Promise<ModelConfiguration>
  execute(command: ModelCommand): Promise<ModelCommandResult>
  resolve(ref: ModelRef, signal?: AbortSignal): Promise<RunModel>
  setRecentModel(ref: ModelRef): Promise<void>
}

export type RunStatus = 'running' | 'completed' | 'failed' | 'canceled' | 'interrupted'
export type RunEndReason = 'blocked' | 'incomplete-response' | 'completion-unverified'

export interface Run {
  id: string
  requestId: string
  userMessageId: string
  model: ModelRef
  status: RunStatus
  failure?: ModelFailure
  endReason?: RunEndReason
}

export interface ConversationMessage extends ModelMessage {
  id: string
  runId: string
}

export interface ConversationSnapshot {
  session: Session
  model: ModelRef | null
  messages: ConversationMessage[]
  runs: Run[]
  activities: AgentActivity[]
  sequence: number
}

export type ConversationEvent = { sequence: number } & (
  | { type: 'run'; run: Run; messages: ConversationMessage[] }
  | { type: 'message'; message: ConversationMessage }
  | { type: 'activity'; activity: AgentActivity }
  | { type: 'text'; messageId: string; text: string }
  | { type: 'title'; title: string }
  | { type: 'model'; model: ModelRef }
)

export type ConversationUpdate = { type: 'snapshot'; snapshot: ConversationSnapshot } | ConversationEvent

export type SubmitPrompt = { requestId: string; text: string; model?: ModelRef; retryRunId?: string } & (
  | { sessionId: string }
  | { workspacePath: string }
)

export type SubmitResult =
  | { status: 'accepted'; session: Session; run: Run }
  | { status: 'busy'; runId: string }
  | { status: 'failed'; reason: ModelFailure }
