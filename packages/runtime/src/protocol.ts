import { createHmac, randomBytes, timingSafeEqual } from 'node:crypto'
import type { Socket } from 'node:net'
import type { AgentActivity, AgentAnswer, AgentSkills, AgentToolOutput, ApprovalDecision, ApprovalResult, QuestionResult } from './agent'
import { answersMatchQuestions, isAgentAnswers, isAgentQuestions } from './agent-questions'
import type {
  ConversationEvent, ConversationMessage, ModelCommand, ModelCommandResult, ModelConfiguration,
  ModelFailure, ModelOption, ModelProtocol, ModelRef, Run, RunEndReason, SubmitPrompt, SubmitResult,
} from './conversation'

export const protocolVersion = 1
export const conversationProtocolVersion = 4
export const socketTimeout = 2_000
// Starting an approved process on Windows can block the Runtime past the
// discovery timeout. Allow Session exchanges to finish without retrying decisions.
export const sessionSocketTimeout = 10_000
const frameLimit = 8 * 1024 * 1024

export interface Session {
  id: string
  workspacePath: string
  title: string
  createdAt: string
}

export interface RuntimeIdentity {
  id: string
  pid: number
}

const errorCodes = [
  'unavailable', 'incompatible', 'invalid-request', 'storage', 'workspace-unavailable', 'legacy-runtime-active',
] as const
export type RuntimeErrorCode = typeof errorCodes[number]

export class RuntimeError extends Error {
  constructor(readonly code: RuntimeErrorCode, options?: ErrorOptions) {
    super(`Foina Runtime: ${code}`, options)
    this.name = 'RuntimeError'
  }
}

export type Command =
  | { command: 'identity' }
  | { command: 'list-sessions'; workspacePath: string }
  | { command: 'create-session'; workspacePath: string; title: string }
  | { command: 'open-session'; id: string }
  | { command: 'submit-prompt'; input: SubmitPrompt }
  | { command: 'observe-conversation'; sessionId: string }
  | { command: 'cancel-run'; sessionId: string; runId: string }
  | { command: 'answer-agent-approval'; sessionId: string; activityId: string; decision: ApprovalDecision }
  | { command: 'answer-agent-question'; sessionId: string; activityId: string; answers: AgentAnswer[] }
  | { command: 'agent-output'; sessionId: string; activityId: string }
  | { command: 'agent-skills'; workspacePath: string }
  | { command: 'set-session-model'; sessionId: string; model: ModelRef }
  | { command: 'model'; input: ModelCommand }

const modelProtocols = ['openai-completions', 'openai-responses', 'anthropic-messages', 'google-generative-ai']
const modelFailures = [
  'model-required', 'model-unavailable', 'missing-credentials', 'invalid-credentials', 'provider-unavailable',
  'rate-limited', 'invalid-configuration', 'storage', 'sign-in-required', 'authorization-declined', 'authorization-expired',
]

export function validText(value: unknown): value is string {
  return typeof value === 'string' && value.trim().length > 0 && !value.includes('\0')
}

export function isSessionCommand(command: Command): boolean {
  // The desktop checks workspace ownership with open-session before sending a decision.
  return command.command === 'open-session' || 'sessionId' in command
}

export function commandSocketTimeout(command: Command): number {
  if (command.command === 'observe-conversation') return 0
  if (command.command === 'model') return 45_000
  if (isSessionCommand(command) || command.command === 'submit-prompt' || command.command === 'agent-skills') {
    return sessionSocketTimeout
  }
  return socketTimeout
}

export function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

export function isSecret(value: unknown): value is string {
  return typeof value === 'string' && /^[0-9a-f]{64}$/.test(value)
}

export function isIdentity(value: unknown): value is RuntimeIdentity {
  return isRecord(value) && typeof value.id === 'string' && value.id.length > 0
    && typeof value.pid === 'number' && Number.isSafeInteger(value.pid) && value.pid > 0
}

export function isSession(value: unknown): value is Session {
  return isRecord(value) && typeof value.id === 'string' && typeof value.workspacePath === 'string'
    && typeof value.title === 'string' && typeof value.createdAt === 'string'
}

export function isModelRef(value: unknown): value is ModelRef {
  return isRecord(value) && validText(value.connectionId) && value.connectionId.length <= 256
    && validText(value.modelId) && value.modelId.length <= 256
}

export function isSequence(value: unknown): value is number {
  return typeof value === 'number' && Number.isSafeInteger(value) && value >= 0
}

function isModelFailure(value: unknown): value is ModelFailure {
  return typeof value === 'string' && modelFailures.includes(value)
}

function isModelProtocol(value: unknown): value is ModelProtocol {
  return typeof value === 'string' && modelProtocols.includes(value)
}

function isModelOption(value: unknown): value is ModelOption {
  return isRecord(value) && validText(value.id) && validText(value.label)
}

function isModelList(value: unknown): value is ModelOption[] {
  return Array.isArray(value) && value.every(isModelOption)
}

function isModelConfiguration(value: unknown): value is ModelConfiguration {
  return isRecord(value) && (value.recentModel === null || isModelRef(value.recentModel))
    && Array.isArray(value.connections) && value.connections.every((connection: unknown) => {
      if (!isRecord(connection) || !validText(connection.id) || !validText(connection.label)
        || !isModelList(connection.models)) return false
      if (connection.kind === 'chatgpt') return ['configured', 'missing'].includes(connection.credential as string)
        && (connection.email === undefined || (validText(connection.email) && connection.email.length <= 320))
        && (connection.accountId === undefined || (validText(connection.accountId) && connection.accountId.length <= 512))
      return connection.kind === 'custom' && isModelProtocol(connection.protocol) && validText(connection.baseUrl)
        && ['api-key', 'none'].includes(connection.auth as string)
        && ['configured', 'missing', 'none'].includes(connection.credential as string)
    })
}

export function isModelCommandResult(value: unknown): value is ModelCommandResult {
  if (!isRecord(value)) return false
  switch (value.status) {
    case 'configuration': return isModelConfiguration(value.configuration)
    case 'models': return isModelList(value.models)
    case 'sign-in-started': return validText(value.attemptId) && validText(value.authorizationUrl)
    case 'failed': return isModelFailure(value.reason)
    case 'pending':
    case 'connected':
    case 'canceled':
    case 'success':
    case 'revocation-unconfirmed': return true
    default: return false
  }
}

export function parseModelCommand(value: unknown): ModelCommand | undefined {
  if (!isRecord(value)) return undefined
  const action = value.action
  switch (action) {
    case 'configuration': return { action }
    case 'save-provider':
    case 'discover-provider-draft': {
      const provider = value.provider
      if (!isRecord(provider) || !validText(provider.label) || !isModelProtocol(provider.protocol)
        || !isModelList(provider.models) || !validText(provider.baseUrl)
        || (provider.auth !== 'api-key' && provider.auth !== 'none')
        || (provider.apiKey !== undefined && typeof provider.apiKey !== 'string')
        || (provider.id !== undefined && !validText(provider.id))) return undefined
      return {
        action,
        provider: {
          id: provider.id, label: provider.label, protocol: provider.protocol, baseUrl: provider.baseUrl,
          auth: provider.auth, apiKey: provider.apiKey, models: provider.models.map(({ id, label }) => ({ id, label })),
        },
      }
    }
    case 'remove-provider':
    case 'discover-models':
    case 'sign-out':
      return validText(value.connectionId) ? { action, connectionId: value.connectionId } : undefined
    case 'check-connection': return isModelRef(value.model) ? { action, model: modelRef(value.model) } : undefined
    case 'start-sign-in':
      return value.connectionId === undefined || validText(value.connectionId)
        ? { action, connectionId: value.connectionId } : undefined
    case 'sign-in-status':
    case 'cancel-sign-in':
      return validText(value.attemptId) ? { action, attemptId: value.attemptId } : undefined
    default: return undefined
  }
}

export function modelRef({ connectionId, modelId }: ModelRef): ModelRef {
  return { connectionId, modelId }
}

export function isRunEndReason(value: unknown): value is RunEndReason {
  return value === 'blocked' || value === 'incomplete-response' || value === 'completion-unverified'
}

export function isRun(value: unknown): value is Run {
  return isRecord(value) && validText(value.id) && validText(value.requestId) && validText(value.userMessageId)
    && isModelRef(value.model) && ['running', 'completed', 'failed', 'canceled', 'interrupted'].includes(value.status as string)
    && (value.endReason === undefined ? value.failure === undefined || isModelFailure(value.failure)
      : value.failure === undefined && isRunEndReason(value.endReason)
        && value.status === (value.endReason === 'blocked' ? 'completed' : 'failed'))
}

export function isConversationMessage(value: unknown): value is ConversationMessage {
  return isRecord(value) && validText(value.id) && validText(value.runId)
    && (value.role === 'user' || value.role === 'assistant') && typeof value.text === 'string'
}

export function isApprovalDecision(value: unknown): value is ApprovalDecision {
  return value === 'approve' || value === 'deny'
}

export function isAnswerResult(value: unknown): value is ApprovalResult | QuestionResult {
  return isRecord(value) && (value.status === 'accepted' || value.status === 'stale')
}

export function isAgentToolOutput(value: unknown): value is AgentToolOutput {
  return isRecord(value) && typeof value.text === 'string'
    && (value.exitCode === undefined || Number.isSafeInteger(value.exitCode))
    && (value.truncated === undefined || typeof value.truncated === 'boolean')
}

export function isAgentSkills(value: unknown): value is AgentSkills {
  return isRecord(value) && Array.isArray(value.skills)
    && value.skills.every((skill: unknown) => isRecord(skill) && validText(skill.name)
      && validText(skill.description) && validText(skill.path) && (skill.source === 'personal' || skill.source === 'project'))
}

function isAgentTool(value: unknown): boolean {
  if (!isRecord(value)) return false
  if (value.action === 'invalid') return typeof value.name === 'string'
  if (!validText(value.path)) return false
  if (value.action === 'use_skill') return validText(value.name) && (value.source === 'personal' || value.source === 'project')
  if (typeof value.external !== 'boolean') return false
  switch (value.action) {
    case 'read_file': return (value.startLine === undefined || Number.isSafeInteger(value.startLine))
      && (value.endLine === undefined || Number.isSafeInteger(value.endLine))
    case 'list_directory': return true
    case 'glob_files': return validText(value.pattern) && typeof value.includeIgnored === 'boolean'
    case 'search_files': return validText(value.query) && typeof value.caseSensitive === 'boolean'
      && (value.mode === undefined
        ? value.glob === undefined && value.includeIgnored === undefined
        : (value.mode === 'literal' || value.mode === 'regex') && typeof value.includeIgnored === 'boolean'
          && (value.glob === undefined || validText(value.glob)))
    case 'edit_file': return typeof value.diff === 'string'
      && (value.mode === 'create' || value.mode === 'update' || value.mode === 'replace')
    case 'run_command': return validText(value.command) && (value.shell === 'powershell' || value.shell === 'sh')
    default: return false
  }
}

export function isAgentActivity(value: unknown): value is AgentActivity {
  if (!isRecord(value) || !validText(value.id) || !validText(value.runId) || !validText(value.afterMessageId)) return false
  if (value.kind === 'question') {
    if (!isAgentQuestions(value.questions) || value.approval !== undefined || value.tool !== undefined) return false
    if (value.status === 'answered') return isAgentAnswers(value.answers) && answersMatchQuestions(value.questions, value.answers)
    return (value.status === 'pending' || value.status === 'expired') && value.answers === undefined
  }
  if (value.kind === 'thinking') return typeof value.summary === 'string'
    && ['running', 'completed', 'interrupted'].includes(value.status as string)
  return value.kind === 'tool' && isAgentTool(value.tool)
    && ['pending', 'running', 'succeeded', 'failed', 'denied', 'expired', 'interrupted'].includes(value.status as string)
    && (value.approval === undefined || value.approval === 'user' || (value.approval === 'automatic'
      && value.status !== 'pending' && value.status !== 'denied' && value.status !== 'expired'))
    && (value.failure === undefined || validText(value.failure))
    && (value.hasOutput === undefined || typeof value.hasOutput === 'boolean')
    && (value.exitCode === undefined || Number.isSafeInteger(value.exitCode))
    && (value.truncated === undefined || typeof value.truncated === 'boolean')
}

export function isConversationEvent(value: unknown): value is ConversationEvent {
  if (!isRecord(value) || !isSequence(value.sequence)) return false
  switch (value.type) {
    case 'run': return isRun(value.run) && Array.isArray(value.messages) && value.messages.every(isConversationMessage)
    case 'message': return isConversationMessage(value.message)
    case 'activity': return isAgentActivity(value.activity)
    case 'text': return validText(value.messageId) && typeof value.text === 'string'
    case 'title': return validText(value.title)
    case 'model': return isModelRef(value.model)
    default: return false
  }
}

export function isSubmitResult(value: unknown): value is SubmitResult {
  if (!isRecord(value)) return false
  switch (value.status) {
    case 'accepted': return isSession(value.session) && isRun(value.run)
    case 'busy': return validText(value.runId)
    case 'failed': return isModelFailure(value.reason)
    default: return false
  }
}

export function isErrorCode(value: unknown): value is RuntimeErrorCode {
  return errorCodes.some((code) => code === value)
}

export function newSecret(): string {
  return randomBytes(32).toString('hex')
}

export function proof(token: string, side: 'client' | 'server', first: string, second: string): string {
  return createHmac('sha256', Buffer.from(token, 'hex'))
    .update(`foina-runtime-v${protocolVersion}:${side}:${first}:${second}`)
    .digest('hex')
}

export function matchesProof(expected: string, actual: unknown): boolean {
  return isSecret(actual) && timingSafeEqual(Buffer.from(expected, 'hex'), Buffer.from(actual, 'hex'))
}

export function encodeFrame(message: unknown): string {
  const frame = `${JSON.stringify(message)}\n`
  if (Buffer.byteLength(frame) > frameLimit) throw new RuntimeError('invalid-request')
  return frame
}

export function successResult(result: unknown) {
  return { ok: true, result }
}

export function createPeer(socket: Socket, handshakeTimeout = socketTimeout) {
  socket.on('error', () => undefined)
  socket.setTimeout(handshakeTimeout, () => socket.destroy())
  const chunks = socket[Symbol.asyncIterator]()
  const empty = Buffer.alloc(0)
  let pending = empty

  async function read(): Promise<unknown> {
    const parts: Buffer[] = []
    let length = 0
    for (;;) {
      if (!pending.length) {
        const next = await chunks.next()
        if (next.done) throw new RuntimeError('unavailable')
        pending = next.value
      }
      const end = pending.indexOf(10)
      const part = end === -1 ? pending : pending.subarray(0, end)
      length += part.length
      if (length > frameLimit) throw new RuntimeError('invalid-request')
      parts.push(part)
      if (end !== -1) {
        pending = pending.subarray(end + 1)
        return JSON.parse(Buffer.concat(parts, length).toString('utf8')) as unknown
      }
      pending = empty
    }
  }

  function sendFrame(frame: string): Promise<void> {
    return new Promise((resolve, reject) => {
      socket.write(frame, (error) => error ? reject(error) : resolve())
    })
  }

  return { read, send: (message: unknown) => sendFrame(encodeFrame(message)), sendFrame }
}
