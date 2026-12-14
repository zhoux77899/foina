import { randomUUID } from 'node:crypto'
import { once } from 'node:events'
import { createServer, type Socket } from 'node:net'
import {
  defaultConfigurationDirectory, defaultRuntimeDirectory, existingLegacyRuntimeDirectory, legacyRuntimeDirectory, migrateLegacySessions,
  publishDiscovery, requirePrivateDirectory, reserveEndpoint,
} from './discovery'
import type { ConversationEvent, ModelService } from './conversation'
import { openConversationStore } from './conversation-store'
import { createModelService } from './models'
import {
  commandSocketTimeout, conversationProtocolVersion, createPeer, encodeFrame, isRecord, isSecret, matchesProof,
  newSecret, proof, protocolVersion, RuntimeError, sessionSocketTimeout, successResult, type RuntimeIdentity,
} from './protocol'
import { createRunService } from './run-service'
import { acquireRuntimeOwner, openSessionStore, readCommand } from './sessions'

type RunService = ReturnType<typeof createRunService>

async function observeConversation(
  socket: Socket, peer: ReturnType<typeof createPeer>, runs: RunService, sessionId: string,
) {
  if (socket.destroyed) return
  let tail = Promise.resolve()
  let pendingEvents = 0
  let pendingBytes = 0

  function enqueue(event: ConversationEvent) {
    if (socket.destroyed) return
    let frame: string
    try {
      frame = encodeFrame(successResult(event))
    } catch {
      socket.destroy()
      return
    }
    const bytes = Buffer.byteLength(frame)
    pendingEvents += 1
    pendingBytes += bytes
    if (pendingEvents > 512 || pendingBytes > 8 * 1024 * 1024) {
      socket.destroy()
      return
    }
    tail = tail.then(async () => {
      if (!socket.destroyed) await peer.sendFrame(frame)
      pendingEvents -= 1
      pendingBytes -= bytes
    }).catch(() => { socket.destroy() })
  }

  const { snapshot, unsubscribe } = runs.observe(sessionId, enqueue)
  const closed = new Promise<void>((resolve) => socket.once('close', resolve))
  try {
    const { session, model, sequence, messages, runs: history, activities } = snapshot
    tail = (async () => {
      await peer.send(successResult({ type: 'snapshot', model, sequence }))
      await peer.send(successResult(session))
      for (const message of messages) await peer.send(successResult({ type: 'snapshot-message', message }))
      for (const run of history) await peer.send(successResult({ type: 'snapshot-run', run }))
      for (const activity of activities) await peer.send(successResult({ type: 'snapshot-activity', activity }))
      await peer.send(successResult({ type: 'snapshot-end' }))
    })().catch(() => { socket.destroy() })
    await closed
  } finally {
    unsubscribe()
  }
}

async function handleConnection(
  socket: Socket, token: string, identity: RuntimeIdentity, sessions: ReturnType<typeof openSessionStore>,
  runs: RunService, models: ModelService,
): Promise<void> {
  const peer = createPeer(socket, sessionSocketTimeout)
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
      socket.setTimeout(commandSocketTimeout(command))
      switch (command.command) {
        case 'identity':
          await peer.send(successResult({ ...identity, conversationVersion: conversationProtocolVersion }))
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
        case 'submit-prompt': {
          const result = await runs.submit(command.input)
          if (result.status === 'accepted') {
            const { session, ...submitted } = result
            await peer.send(successResult(submitted))
            await peer.send(successResult(session))
          } else {
            await peer.send(successResult(result))
          }
          break
        }
        case 'observe-conversation':
          await observeConversation(socket, peer, runs, command.sessionId)
          break
        case 'cancel-run':
          await peer.send(successResult(await runs.cancel(command.sessionId, command.runId)))
          break
        case 'answer-agent-approval':
          await peer.send(successResult(runs.answerApproval(command.sessionId, command.activityId, command.decision)))
          break
        case 'answer-agent-question':
          await peer.send(successResult(runs.answerQuestion(command.sessionId, command.activityId, command.answers)))
          break
        case 'agent-output':
          await peer.send(successResult(runs.output(command.sessionId, command.activityId)))
          break
        case 'agent-skills':
          await peer.send(successResult(await runs.skills(command.workspacePath)))
          break
        case 'set-session-model':
          runs.setModel(command.sessionId, command.model)
          await peer.send(successResult(null))
          break
        case 'model':
          await peer.send(successResult(await models.execute(command.input)))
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

  let legacyOwner: ReturnType<typeof acquireRuntimeOwner> = null
  try {
    const defaultDirectory = directory === defaultRuntimeDirectory()
    const legacy = defaultDirectory ? await existingLegacyRuntimeDirectory() : undefined
    if (legacy) {
      legacyOwner = acquireRuntimeOwner(legacy)
      if (!legacyOwner) return
      await migrateLegacySessions(directory, legacy)
    }
    const address = await reserveEndpoint()
    try {
      const sessions = openSessionStore(directory)
      try {
        const models = createModelService(directory, {
          configurationDirectory: defaultDirectory ? defaultConfigurationDirectory() : directory,
        })
        const privateDirectories = [directory, defaultRuntimeDirectory(), legacyRuntimeDirectory()]
          .filter((path): path is string => path !== undefined)
        const runs = createRunService(openConversationStore(sessions), models, { privateDirectories })
        const identity = { id: randomUUID(), pid: process.pid }
        const token = newSecret()
        const connections = new Set<Socket>()
        const server = createServer((socket) => {
          connections.add(socket)
          socket.once('close', () => connections.delete(socket))
          void handleConnection(socket, token, identity, sessions, runs, models)
        })
        const disconnect = () => {
          runs.close()
          models.dispose()
          for (const socket of connections) socket.destroy()
        }
        const listening = once(server, 'listening')
        server.listen(address.endpoint)
        try {
          await listening
          await publishDiscovery(directory, { version: protocolVersion, endpoint: address.endpoint, token })
          await new Promise<void>((resolve, reject) => {
            const stop = () => {
              disconnect()
              server.close()
            }
            process.once('SIGINT', stop)
            process.once('SIGTERM', stop)
            server.once('close', () => {
              process.off('SIGINT', stop)
              process.off('SIGTERM', stop)
              resolve()
            })
            server.once('error', reject)
          })
        } finally {
          disconnect()
          if (server.listening) await new Promise<void>((resolve) => server.close(() => resolve()))
        }
      } finally {
        sessions.close()
      }
    } finally {
      await address.dispose()
    }
  } finally {
    legacyOwner?.close()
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
