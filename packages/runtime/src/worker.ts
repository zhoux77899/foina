import { randomUUID } from 'node:crypto'
import { once } from 'node:events'
import { createServer, type Socket } from 'node:net'
import { publishDiscovery, requirePrivateDirectory, reserveEndpoint } from './discovery'
import {
  createPeer, isRecord, isSecret, matchesProof, newSecret, proof, protocolVersion,
  RuntimeError, successResult, type RuntimeIdentity,
} from './protocol'
import { acquireRuntimeOwner, openSessionStore, readCommand } from './sessions'

async function handleConnection(
  socket: Socket, token: string, identity: RuntimeIdentity, sessions: ReturnType<typeof openSessionStore>,
): Promise<void> {
  const peer = createPeer(socket)
  try {
    const hello = await peer.read()
    if (!isRecord(hello) || hello.version !== protocolVersion || !isSecret(hello.nonce)) {
      socket.destroy()
      return
    }
    const nonce = newSecret()
    await peer.send({ nonce, proof: proof(token, 'server', hello.nonce, nonce) })

    const message = await peer.read()
    if (!isRecord(message) || !matchesProof(proof(token, 'client', hello.nonce, nonce), message.proof)) {
      socket.destroy()
      return
    }
    try {
      const command = readCommand(message.request)
      switch (command.command) {
        case 'identity':
          await peer.send(successResult(identity))
          break
        case 'list-sessions':
          for (const session of await sessions.listSessions(command.workspacePath)) {
            await peer.send(successResult(session))
          }
          await peer.send(successResult(null))
          break
        case 'create-session':
          await peer.send(successResult(await sessions.createSession(command.workspacePath, command.title)))
          break
        case 'open-session':
          await peer.send(successResult(sessions.openSession(command.id)))
          break
      }
    } catch (error) {
      const code = error instanceof RuntimeError ? error.code : 'storage'
      await peer.send({ ok: false, code })
    }
    socket.end()
  } catch {
    socket.destroy()
  }
}

async function runRuntime(directory: string): Promise<void> {
  await requirePrivateDirectory(directory)
  const owner = acquireRuntimeOwner(directory)
  if (!owner) return

  try {
    const address = await reserveEndpoint()
    try {
      const sessions = openSessionStore(directory)
      try {
        const identity = { id: randomUUID(), pid: process.pid }
        const token = newSecret()
        const server = createServer((socket) => { void handleConnection(socket, token, identity, sessions) })
        const listening = once(server, 'listening')
        server.listen(address.endpoint)
        try {
          await listening
          await publishDiscovery(directory, { version: protocolVersion, endpoint: address.endpoint, token })
          await new Promise<void>((resolve, reject) => {
            const stop = () => server.close((error) => error ? reject(error) : resolve())
            process.once('SIGINT', stop)
            process.once('SIGTERM', stop)
            server.once('close', () => {
              process.off('SIGINT', stop)
              process.off('SIGTERM', stop)
            })
            server.once('error', reject)
          })
        } finally {
          if (server.listening) await new Promise<void>((resolve) => server.close(() => resolve()))
        }
      } finally {
        sessions.close()
      }
    } finally {
      await address.dispose()
    }
  } finally {
    owner.close()
  }
}

const [, , option, directory, ...extra] = process.argv
if (option === '--directory' && directory && !extra.length) {
  void runRuntime(directory).catch((error: unknown) => {
    console.error('Unable to start the Foina Runtime', error)
    process.exitCode = 1
  })
} else {
  console.error('Usage: runtime --directory <absolute path>')
  process.exitCode = 1
}
