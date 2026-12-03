import { spawn } from 'node:child_process'
import { createConnection } from 'node:net'
import { setTimeout } from 'node:timers/promises'
import {
  defaultRuntimeDirectory, readDiscovery, requirePrivateDirectory, type Discovery,
} from './discovery'
import {
  createPeer, isErrorCode, isIdentity, isRecord, isSecret, isSession, matchesProof, newSecret,
  proof, protocolVersion, RuntimeError, type Command, type RuntimeIdentity, type Session,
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
}

interface Connection {
  discovery: Discovery
  identity: RuntimeIdentity
}

const startupTimeout = 8_000

function launchRuntime({ executable, entry, env }: RuntimeLaunch, directory: string): Promise<void> {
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
      resolve()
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

async function invoke({ endpoint, token }: Discovery, request: Command): Promise<unknown> {
  const socket = createConnection(endpoint)
  const peer = createPeer(socket)
  try {
    const nonce = newSecret()
    await peer.send({ version: protocolVersion, nonce })
    const challenge = await peer.read()
    if (!isRecord(challenge) || !isSecret(challenge.nonce)
      || !matchesProof(proof(token, 'server', nonce, challenge.nonce), challenge.proof)) {
      throw new RuntimeError('unavailable')
    }
    await peer.send({ proof: proof(token, 'client', nonce, challenge.nonce), request })
    if (request.command !== 'list-sessions') return readResult(await peer.read())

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
    let started = false
    for (;;) {
      try {
        const discovery = await readDiscovery(directory)
        const identity = await invoke(discovery, { command: 'identity' })
        if (!isIdentity(identity)) throw new RuntimeError('incompatible')
        return { discovery, identity }
      } catch (error) {
        if (!launch || Date.now() >= deadline
          || !(error instanceof RuntimeError) || error.code !== 'unavailable') throw error
        if (!started) {
          await launchRuntime(launch, directory)
          started = true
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

  return {
    async connect() {
      if (!connected) return (await connect()).identity
      try {
        const result = await request(connected, { command: 'identity' })
        if (!isIdentity(result)) throw new RuntimeError('incompatible')
        return result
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
  }
}
