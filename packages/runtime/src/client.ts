import { spawn, type ChildProcess } from 'node:child_process'
import { createConnection, type Socket } from 'node:net'
import { setTimeout } from 'node:timers/promises'
import type { AgentAnswer, AgentSkills, AgentToolOutput, ApprovalDecision, ApprovalResult, QuestionResult } from './agent'
import {
  defaultRuntimeDirectory, existingLegacyRuntimeDirectory, readDiscovery, requirePrivateDirectory, type Discovery,
} from './discovery'
import type {
  ConversationSnapshot, ConversationUpdate, ModelCommand, ModelCommandResult, ModelRef, SubmitPrompt, SubmitResult,
} from './conversation'
import {
  commandSocketTimeout, conversationProtocolVersion, createPeer, isAgentActivity, isAgentSkills, isAgentToolOutput,
  isAnswerResult, isConversationEvent, isConversationMessage, isErrorCode, isIdentity,
  isModelCommandResult, isModelRef, isRecord, isRun, isSecret, isSequence, isSession, isSessionCommand, isSubmitResult, matchesProof,
  newSecret, proof, protocolVersion, RuntimeError, sessionSocketTimeout, type Command, type RuntimeIdentity, type Session,
} from './protocol'

export { RuntimeError, type RuntimeErrorCode, type RuntimeIdentity, type Session } from './protocol'

interface RuntimeLaunch {
  executable: string
  entry: string
  env?: NodeJS.ProcessEnv
}

interface RuntimeClientOptions {
  directory?: string
  launch?: RuntimeLaunch
}

export interface RuntimeClient {
  connect(): Promise<RuntimeIdentity>
  listSessions(workspacePath: string): Promise<Session[]>
  createSession(workspacePath: string, title: string): Promise<Session>
  openSession(id: string): Promise<Session | null>
  submitPrompt(input: SubmitPrompt): Promise<SubmitResult>
  readConversation(sessionId: string, signal?: AbortSignal): Promise<ConversationSnapshot>
  observeConversation(sessionId: string, signal?: AbortSignal): AsyncIterable<ConversationUpdate>
  cancelRun(sessionId: string, runId: string): Promise<boolean>
  answerAgentApproval(sessionId: string, activityId: string, decision: ApprovalDecision): Promise<ApprovalResult>
  answerAgentQuestion(sessionId: string, activityId: string, answers: AgentAnswer[]): Promise<QuestionResult>
  agentOutput(sessionId: string, activityId: string): Promise<AgentToolOutput | null>
  agentSkills(workspacePath: string): Promise<AgentSkills>
  setSessionModel(sessionId: string, model: ModelRef): Promise<void>
  modelCommand(command: ModelCommand): Promise<ModelCommandResult>
}

interface Connection {
  discovery: Discovery
  identity: RuntimeIdentity
}

const startupTimeout = 8_000
const launchRetryDelay = 250

function launchRuntime({ executable, entry, env }: RuntimeLaunch, directory: string): Promise<ChildProcess> {
  return new Promise((resolve, reject) => {
    const child = spawn(executable, [entry, '--directory', directory], {
      detached: true,
      stdio: 'ignore',
      windowsHide: true,
      env: { ...process.env, ...env },
    })
    child.on('error', (cause) => reject(new RuntimeError('unavailable', { cause })))
    child.once('spawn', () => {
      child.unref()
      resolve(child)
    })
  })
}

function readResult(response: unknown): unknown {
  if (isRecord(response)) {
    if (response.ok === true && 'result' in response) return response.result
    if (response.ok === false && isErrorCode(response.code)) throw new RuntimeError(response.code)
  }
  throw new RuntimeError('incompatible')
}

function readRuntimeIdentity(value: unknown): RuntimeIdentity {
  if (!isRecord(value) || !isIdentity(value)) throw new RuntimeError('incompatible')
  if (value.conversationVersion === undefined || (isSequence(value.conversationVersion)
    && value.conversationVersion < conversationProtocolVersion)) throw new RuntimeError('legacy-runtime-active')
  if (value.conversationVersion !== conversationProtocolVersion) throw new RuntimeError('incompatible')
  return { id: value.id, pid: value.pid }
}

async function authenticate(socket: Socket, token: string, request: Command) {
  const peer = createPeer(socket, isSessionCommand(request) ? sessionSocketTimeout : undefined)
  const nonce = newSecret()
  await peer.send({ version: protocolVersion, nonce })
  const challenge = await peer.read()
  if (!isRecord(challenge) || !isSecret(challenge.nonce)
    || !matchesProof(proof(token, 'server', nonce, challenge.nonce), challenge.proof)) {
    throw new RuntimeError('unavailable')
  }
  socket.setTimeout(commandSocketTimeout(request))
  await peer.send({ proof: proof(token, 'client', nonce, challenge.nonce), request })
  return peer
}

async function readSnapshot(peer: ReturnType<typeof createPeer>, sessionId: string): Promise<ConversationSnapshot> {
  const initial = readResult(await peer.read())
  if (!isRecord(initial) || initial.type !== 'snapshot' || !isSequence(initial.sequence)
    || (initial.model !== null && !isModelRef(initial.model))) {
    throw new RuntimeError('incompatible')
  }
  const session = readResult(await peer.read())
  if (!isSession(session) || session.id !== sessionId) throw new RuntimeError('incompatible')
  const snapshot: ConversationSnapshot = {
    session, sequence: initial.sequence, model: initial.model, messages: [], runs: [], activities: [],
  }
  for (;;) {
    const part = readResult(await peer.read())
    if (isRecord(part)) {
      if (part.type === 'snapshot-end') return snapshot
      if (part.type === 'snapshot-message' && isConversationMessage(part.message)) {
        snapshot.messages.push(part.message)
        continue
      }
      if (part.type === 'snapshot-run' && isRun(part.run)) {
        snapshot.runs.push(part.run)
        continue
      }
      if (part.type === 'snapshot-activity' && isAgentActivity(part.activity)) {
        snapshot.activities.push(part.activity)
        continue
      }
    }
    throw new RuntimeError('incompatible')
  }
}

async function legacyRuntimeActive(): Promise<boolean> {
  const legacy = await existingLegacyRuntimeDirectory()
  if (!legacy) return false
  try {
    return isIdentity(await invoke(await readDiscovery(legacy), { command: 'identity' }))
  } catch (error) {
    if (error instanceof RuntimeError && (error.code === 'unavailable' || error.code === 'incompatible')) return false
    throw error
  }
}

async function invoke({ endpoint, token }: Discovery, request: Command): Promise<unknown> {
  const socket = createConnection(endpoint)
  try {
    const peer = await authenticate(socket, token, request)
    if (request.command !== 'list-sessions') {
      const result = readResult(await peer.read())
      if (request.command === 'submit-prompt' && isRecord(result) && result.status === 'accepted') {
        return { ...result, session: readResult(await peer.read()) }
      }
      return result
    }

    const sessions: Session[] = []
    for (;;) {
      const result = readResult(await peer.read())
      if (result === null) return sessions
      if (!isSession(result)) throw new RuntimeError('incompatible')
      sessions.push(result)
    }
  } catch (cause) {
    if (cause instanceof RuntimeError) throw cause
    throw new RuntimeError('unavailable', { cause })
  } finally {
    socket.destroy()
  }
}

export function createRuntimeClient({
  directory = defaultRuntimeDirectory(), launch,
}: RuntimeClientOptions = {}): RuntimeClient {
  let connected: Connection | undefined
  let connecting: Promise<Connection> | undefined

  async function discover(): Promise<Connection> {
    await requirePrivateDirectory(directory)
    const deadline = Date.now() + startupTimeout
    let launched: ChildProcess | undefined
    let nextLaunch = 0
    for (;;) {
      try {
        const discovery = await readDiscovery(directory)
        const identity = readRuntimeIdentity(await invoke(discovery, { command: 'identity' }))
        return { discovery, identity }
      } catch (error) {
        if (!(error instanceof RuntimeError) || error.code !== 'unavailable') throw error
        if (!launched && directory === defaultRuntimeDirectory() && await legacyRuntimeActive()) {
          throw new RuntimeError('legacy-runtime-active')
        }
        if (!launch || Date.now() >= deadline) throw error
        if (Date.now() >= nextLaunch && (!launched || launched.exitCode !== null || launched.signalCode !== null)) {
          nextLaunch = Date.now() + launchRetryDelay
          launched = await launchRuntime(launch, directory)
        }
        await setTimeout(75)
      }
    }
  }

  function connect(): Promise<Connection> {
    if (connected) return Promise.resolve(connected)
    connecting ??= discover()
      .then((connection) => {
        connected = connection
        return connection
      })
      .finally(() => { connecting = undefined })
    return connecting
  }

  async function request(connection: Connection, command: Command): Promise<unknown> {
    try {
      return await invoke(connection.discovery, command)
    } catch (error) {
      if (connected === connection && error instanceof RuntimeError && error.code === 'unavailable') {
        connected = undefined
      }
      throw error
    }
  }

  async function* observeConversation(sessionId: string, signal?: AbortSignal): AsyncIterable<ConversationUpdate> {
    signal?.throwIfAborted()
    const connection = await connect()
    signal?.throwIfAborted()
    const { discovery } = connection
    const socket = createConnection(discovery.endpoint)
    const stop = () => socket.destroy()
    signal?.addEventListener('abort', stop, { once: true })
    try {
      const peer = await authenticate(socket, discovery.token, { command: 'observe-conversation', sessionId })
      const snapshot = await readSnapshot(peer, sessionId)
      let sequence = snapshot.sequence
      yield { type: 'snapshot', snapshot }
      while (!signal?.aborted) {
        const event = readResult(await peer.read())
        if (!isConversationEvent(event) || event.sequence !== sequence + 1) throw new RuntimeError('incompatible')
        sequence = event.sequence
        yield event
      }
    } catch (cause) {
      if (signal?.aborted) return
      const error = cause instanceof RuntimeError ? cause : new RuntimeError('unavailable', { cause })
      if (connected === connection && error.code === 'unavailable') connected = undefined
      throw error
    } finally {
      signal?.removeEventListener('abort', stop)
      socket.destroy()
    }
  }

  return {
    async connect() {
      if (!connected) return (await connect()).identity
      try {
        return readRuntimeIdentity(await request(connected, { command: 'identity' }))
      } catch (error) {
        if (!(error instanceof RuntimeError) || error.code !== 'unavailable') throw error
        return (await connect()).identity
      }
    },
    async listSessions(workspacePath) {
      const result = await request(await connect(), { command: 'list-sessions', workspacePath })
      return result as Session[]
    },
    async createSession(workspacePath, title) {
      const result = await request(await connect(), { command: 'create-session', workspacePath, title })
      if (!isSession(result)) throw new RuntimeError('incompatible')
      return result
    },
    async openSession(id) {
      const result = await request(await connect(), { command: 'open-session', id })
      if (result !== null && !isSession(result)) throw new RuntimeError('incompatible')
      return result
    },
    async submitPrompt(input) {
      const result = await request(await connect(), { command: 'submit-prompt', input })
      if (!isSubmitResult(result)) throw new RuntimeError('incompatible')
      return result
    },
    async readConversation(sessionId, signal) {
      for await (const update of observeConversation(sessionId, signal)) {
        if (update.type === 'snapshot') return update.snapshot
      }
      signal?.throwIfAborted()
      throw new RuntimeError('unavailable')
    },
    observeConversation,
    async cancelRun(sessionId, runId) {
      const result = await request(await connect(), { command: 'cancel-run', sessionId, runId })
      if (typeof result !== 'boolean') throw new RuntimeError('incompatible')
      return result
    },
    async answerAgentApproval(sessionId, activityId, decision) {
      const result = await request(await connect(), { command: 'answer-agent-approval', sessionId, activityId, decision })
      if (!isAnswerResult(result)) throw new RuntimeError('incompatible')
      return result
    },
    async answerAgentQuestion(sessionId, activityId, answers) {
      const result = await request(await connect(), { command: 'answer-agent-question', sessionId, activityId, answers })
      if (!isAnswerResult(result)) throw new RuntimeError('incompatible')
      return result
    },
    async agentOutput(sessionId, activityId) {
      const result = await request(await connect(), { command: 'agent-output', sessionId, activityId })
      if (result !== null && !isAgentToolOutput(result)) throw new RuntimeError('incompatible')
      return result
    },
    async agentSkills(workspacePath) {
      const result = await request(await connect(), { command: 'agent-skills', workspacePath })
      if (!isAgentSkills(result)) throw new RuntimeError('incompatible')
      return result
    },
    async setSessionModel(sessionId, model) {
      const result = await request(await connect(), { command: 'set-session-model', sessionId, model })
      if (result !== null) throw new RuntimeError('incompatible')
    },
    async modelCommand(input) {
      const result = await request(await connect(), { command: 'model', input })
      if (!isModelCommandResult(result)) throw new RuntimeError('incompatible')
      return result
    },
  }
}
