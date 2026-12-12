export type AgentToolFailure = 'unknown-tool' | 'invalid-arguments' | 'invalid-target' | 'not-found'
  | 'access-denied' | 'read-failed' | 'write-failed' | 'command-failed' | 'file-too-large'
  | 'invalid-text' | 'target-changed' | 'timed-out' | 'unknown-skill' | 'no-match' | 'ambiguous-match'

export class AgentToolError extends Error {
  constructor(readonly code: AgentToolFailure) {
    super(`Foina tool: ${code}`)
    this.name = 'AgentToolError'
  }
}

export interface AgentToolOutput {
  text: string
  exitCode?: number
  truncated?: boolean
}

export const maxToolOutputBytes = 64 * 1024

export function fileError(error: unknown, fallback: AgentToolFailure = 'read-failed'): AgentToolError {
  if (error instanceof AgentToolError) return error
  switch ((error as NodeJS.ErrnoException | null)?.code) {
    case 'ENOENT': return new AgentToolError('not-found')
    case 'EACCES':
    case 'EPERM': return new AgentToolError('access-denied')
    case 'ELOOP':
    case 'ENOTDIR':
    case 'EISDIR': return new AgentToolError('invalid-target')
    default: return new AgentToolError(fallback)
  }
}

export function boundedOutput(text: string, limit = maxToolOutputBytes): AgentToolOutput {
  const bytes = Buffer.from(text)
  if (bytes.length <= limit) return { text }
  const decoder = new TextDecoder('utf-8', { ignoreBOM: true })
  return { text: decoder.decode(bytes.subarray(0, limit), { stream: true }), truncated: true }
}
