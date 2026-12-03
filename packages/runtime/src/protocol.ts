import { createHmac, randomBytes, timingSafeEqual } from 'node:crypto'
import type { Socket } from 'node:net'

export const protocolVersion = 1
export const socketTimeout = 2_000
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
  'unavailable', 'incompatible', 'invalid-request', 'storage', 'workspace-unavailable',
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

export function createPeer(socket: Socket) {
  socket.on('error', () => undefined)
  socket.setTimeout(socketTimeout, () => socket.destroy())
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

  function send(message: unknown): Promise<void> {
    const frame = encodeFrame(message)
    return new Promise((resolve, reject) => {
      socket.write(frame, (error) => error ? reject(error) : resolve())
    })
  }

  return { read, send }
}
