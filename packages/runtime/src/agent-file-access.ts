import { constants, type BigIntStats } from 'node:fs'
import { lstat, open, realpath } from 'node:fs/promises'
import { basename, dirname, isAbsolute, parse, relative, resolve, sep } from 'node:path'
import { AgentToolError, fileError } from './agent-tool-result'

export const maxFileBytes = 1024 * 1024

export interface AgentFileTarget {
  path: string
  external: boolean
  root: string
}

export interface TargetState {
  parent: BigIntStats
  root: BigIntStats
  node: BigIntStats | null
}

const invalidWindowsName = /[<>:"|?*]|[. ]$|^(?:CON|PRN|AUX|NUL|(?:COM|LPT)[1-9¹²³])(?:\.|$)/i

export function containsPath(root: string, target: string): boolean {
  const rel = relative(root, target)
  return !isAbsolute(rel) && rel !== '..' && !rel.startsWith(`..${sep}`)
}

export function agentFileTarget(workspacePath: string, input: string, projectRoot = workspacePath): AgentFileTarget {
  const windows = process.platform === 'win32'
  const hasDrive = /^[a-z]:/i.test(input)
  const absolute = isAbsolute(input)
  if ((windows && (absolute !== hasDrive || (hasDrive && !/^[a-z]:[/\\]/i.test(input))))
    || (!windows && input.includes('\\')) || /[\x00-\x1f\x7f]/.test(input)) {
    throw new AgentToolError('invalid-target')
  }
  const components = (windows && hasDrive ? input.slice(2) : input).split(windows ? /[/\\]/ : '/')
  if (components.some((part) => part === '..' || (windows && part !== '.' && invalidWindowsName.test(part)))) {
    throw new AgentToolError('invalid-target')
  }
  const path = resolve(workspacePath, input)
  if (!absolute && !containsPath(workspacePath, path)) throw new AgentToolError('invalid-target')
  const external = !containsPath(projectRoot, path)
  return { path, external, root: external ? parse(path).root : projectRoot }
}

export function sameNode(previous: BigIntStats, current: BigIntStats): boolean {
  return previous.dev === current.dev && previous.ino === current.ino
    && (previous.ino !== 0n || previous.birthtimeNs === current.birthtimeNs)
}

export function sameContents(previous: BigIntStats, current: BigIntStats): boolean {
  return sameNode(previous, current) && previous.size === current.size
    && previous.mtimeNs === current.mtimeNs && previous.ctimeNs === current.ctimeNs
}

export async function inspectTarget(target: AgentFileTarget, kind: 'file' | 'directory'): Promise<TargetState> {
  try {
    const root = await lstat(target.root, { bigint: true })
    if (!root.isDirectory()) throw new AgentToolError('invalid-target')
    let currentPath = target.root
    let parent = root
    let node: BigIntStats | null = root
    const components = relative(target.root, target.path).split(sep).filter(Boolean)
    for (const [index, component] of components.entries()) {
      const final = index === components.length - 1
      currentPath = resolve(currentPath, component)
      const stat = await lstat(currentPath, { bigint: true }).catch((error: NodeJS.ErrnoException) => {
        if (final && error.code === 'ENOENT') return null
        throw error
      })
      if (stat && (stat.isSymbolicLink() || (!final && !stat.isDirectory()))) {
        throw new AgentToolError('invalid-target')
      }
      node = stat
      if (!final && stat) parent = stat
    }
    if (node && (kind === 'file' ? !node.isFile() : !node.isDirectory())) {
      throw new AgentToolError('invalid-target')
    }
    const existingPath = node ? target.path : dirname(target.path)
    const resolved = await realpath(existingPath)
    if (relative(existingPath, resolved) || !containsPath(target.root, resolved)) {
      throw new AgentToolError('invalid-target')
    }
    return { node, parent, root }
  } catch (error) {
    throw fileError(error)
  }
}

export async function verifyTarget(
  target: AgentFileTarget, kind: 'file' | 'directory', previous: TargetState,
): Promise<TargetState> {
  const current = await inspectTarget(target, kind)
  if (!sameNode(previous.root, current.root) || !sameNode(previous.parent, current.parent)
    || Boolean(previous.node) !== Boolean(current.node)
    || (previous.node && current.node && !sameNode(previous.node, current.node))) {
    throw new AgentToolError('target-changed')
  }
  return current
}

export function childTarget(parent: AgentFileTarget, name: string): AgentFileTarget {
  return { ...parent, path: resolve(parent.path, name) }
}

export async function readAgentText(
  target: AgentFileTarget, inspected: TargetState, limit: number,
  { signal, allowPrefix = false, allowHardLinks = target.external }: {
    signal?: AbortSignal; allowPrefix?: boolean; allowHardLinks?: boolean
  } = {},
): Promise<{ text: string; stat: BigIntStats; partial: boolean }> {
  signal?.throwIfAborted()
  const { node } = await verifyTarget(target, 'file', inspected)
  if (!node) throw new AgentToolError('not-found')
  if (node.nlink > 1n && !allowHardLinks) throw new AgentToolError('invalid-target')
  const partial = node.size > BigInt(limit)
  if (partial && !allowPrefix) throw new AgentToolError('file-too-large')
  try {
    const options = constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0) | (constants.O_NONBLOCK ?? 0)
    const handle = await open(target.path, options)
    try {
      const opened = await handle.stat({ bigint: true })
      if (!opened.isFile() || !sameNode(node, opened) || (opened.nlink > 1n && !allowHardLinks)) {
        throw new AgentToolError('target-changed')
      }
      await verifyTarget(target, 'file', inspected)
      const size = partial ? limit : Number(node.size)
      const buffer = Buffer.allocUnsafe(partial ? size : size + 1)
      let used = 0
      do {
        signal?.throwIfAborted()
        const { bytesRead } = await handle.read(buffer, used, buffer.length - used, used)
        if (!bytesRead) break
        used += bytesRead
      } while (used < size)
      if (used > limit) throw new AgentToolError('file-too-large')
      const stat = await handle.stat({ bigint: true })
      if (used !== size || !sameContents(opened, stat)) throw new AgentToolError('target-changed')
      signal?.throwIfAborted()
      const bytes = buffer.subarray(0, used)
      const text = decodeAgentText(bytes, partial)
      return { text, stat, partial }
    } finally {
      await handle.close()
    }
  } catch (error) {
    signal?.throwIfAborted()
    throw fileError(error)
  }
}

function decodeAgentText(bytes: Uint8Array, partial: boolean): string {
  try {
    const text = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(bytes, { stream: partial })
    if (text.includes('\0')) throw new AgentToolError('invalid-text')
    return text
  } catch {
    throw new AgentToolError('invalid-text')
  }
}

export function relativeAgentPath(root: AgentFileTarget, target: AgentFileTarget): string {
  return relative(root.path, target.path).split(sep).join('/') || basename(target.path)
}
