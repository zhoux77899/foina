import { randomUUID } from 'node:crypto'
import type { Dirent } from 'node:fs'
import { link, open, opendir, rename, unlink } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import {
  childTarget, inspectTarget, readAgentText, relativeAgentPath, sameContents, verifyTarget,
  type AgentFileTarget, type TargetState,
} from './agent-file-access'
import { AgentToolError, boundedOutput, fileError, maxToolOutputBytes, type AgentToolOutput } from './agent-tool-result'

const maxRangedFileBytes = 1024 * 1024
const maxListEntries = 1000
const maxSearchEntries = 2000
const maxMatches = 200
const activeEdits = new Set<string>()

function textLines(text: string): string[] {
  return text.match(/[^\r\n]*(?:\r\n|\r|\n)|[^\r\n]+$/g) ?? []
}

export async function readAgentFile(
  target: AgentFileTarget, state: TargetState, startLine: number | undefined, endLine: number | undefined, signal: AbortSignal,
  allowHardLinks = target.external,
): Promise<AgentToolOutput> {
  const ranged = startLine !== undefined || endLine !== undefined
  const { text, partial } = await readAgentText(target, state, ranged ? maxRangedFileBytes : maxToolOutputBytes, {
    signal, allowPrefix: ranged, allowHardLinks,
  })
  if (!ranged) return { text }
  const lines = textLines(text)
  if (partial && !text.endsWith('\n')) lines.pop()
  const first = startLine ?? 1
  if (partial && first > lines.length) throw new AgentToolError('file-too-large')
  const result = boundedOutput(lines.slice(first - 1, endLine).join(''))
  return partial && (endLine === undefined || endLine > lines.length) ? { ...result, truncated: true } : result
}

async function* listEntries(target: AgentFileTarget, state: TargetState, signal: AbortSignal): AsyncIterable<Dirent> {
  try {
    signal.throwIfAborted()
    if (!(await verifyTarget(target, 'directory', state)).node) throw new AgentToolError('not-found')
    const directory = await opendir(target.path)
    try {
      await verifyTarget(target, 'directory', state)
      for (;;) {
        signal.throwIfAborted()
        const entry = await directory.read()
        if (!entry) return
        yield entry
      }
    } finally {
      await directory.close()
    }
  } catch (error) {
    signal.throwIfAborted()
    throw fileError(error)
  }
}

function entryLabel(entry: Dirent): string {
  const label = /[\x00-\x1f\x7f]/.test(entry.name) ? JSON.stringify(entry.name) : entry.name
  if (entry.isSymbolicLink()) return `${label} (link)`
  return entry.isDirectory() ? `${label}/` : label
}

export async function listAgentDirectory(
  target: AgentFileTarget, state: TargetState, signal: AbortSignal, skipPath?: (path: string) => boolean,
): Promise<AgentToolOutput> {
  const entries: string[] = []
  let truncated = false
  for await (const entry of listEntries(target, state, signal)) {
    if (skipPath?.(childTarget(target, entry.name).path)) continue
    if (entries.length === maxListEntries) {
      truncated = true
      break
    }
    entries.push(entryLabel(entry))
  }
  const output = boundedOutput(entries.sort().join('\n'))
  return truncated ? { ...output, truncated } : output
}

export async function searchAgentFiles(
  root: AgentFileTarget, state: TargetState, query: string, caseSensitive: boolean, signal: AbortSignal,
  skipPath?: (path: string) => boolean,
): Promise<AgentToolOutput> {
  const entries = [{ target: root, state }]
  const normalize = (text: string) => caseSensitive ? text : text.toLowerCase()
  const needle = normalize(query)
  const matches: string[] = []
  let visited = 0
  let outputBytes = 0

  function result(truncated: boolean): AgentToolOutput {
    return { text: matches.join('\n'), ...(truncated ? { truncated } : {}) }
  }

  while (entries.length) {
    const directory = entries.pop()!
    try {
      for await (const entry of listEntries(directory.target, directory.state, signal)) {
        if (++visited > maxSearchEntries) return result(true)
        if (entry.isSymbolicLink() || (!entry.isDirectory() && !entry.isFile())) continue
        const target = childTarget(directory.target, entry.name)
        if (skipPath?.(target.path)) continue
        try {
          if (entry.isDirectory()) {
            const state = await inspectTarget(target, 'directory')
            if (state.node) entries.push({ target, state })
            continue
          }

          const inspected = await inspectTarget(target, 'file')
          const { text } = await readAgentText(target, inspected, maxToolOutputBytes, { signal, allowHardLinks: false })
          for (const [index, line] of textLines(text).entries()) {
            if (!normalize(line).includes(needle)) continue
            const relativePath = relativeAgentPath(root, target)
            const label = /[\x00-\x1f\x7f]/.test(relativePath) ? JSON.stringify(relativePath) : relativePath
            const match = `${label}:${index + 1}: ${line.replace(/[\r\n]+$/, '')}`
            outputBytes += Buffer.byteLength(match) + 1
            if (matches.length === maxMatches || outputBytes > maxToolOutputBytes) return result(true)
            matches.push(match)
          }
        } catch {
          signal.throwIfAborted()
          // Files may be binary, oversized, unreadable, or change while searching.
        }
      }
    } catch (error) {
      signal.throwIfAborted()
      if (directory.target === root) throw error
    }
  }
  return result(false)
}

function diffLines(prefix: string, lines: string[]): string[] {
  return lines.flatMap((line) => {
    if (line.endsWith('\r\n')) return [`${prefix}${line.slice(0, -2)}`, '\\ CRLF line ending']
    if (line.endsWith('\r')) return [`${prefix}${line.slice(0, -1)}`, '\\ CR line ending']
    if (line.endsWith('\n')) return [`${prefix}${line.slice(0, -1)}`]
    return [`${prefix}${line}`, '\\ No newline at end of file']
  })
}

export function agentEditDiff(path: string, oldText: string | null, newText: string): string {
  const previous = textLines(oldText ?? '')
  const replacement = textLines(newText)
  let start = 0
  while (start < previous.length && previous[start] === replacement[start]) start++
  let oldEnd = previous.length
  let newEnd = replacement.length
  while (oldEnd > start && newEnd > start && previous[oldEnd - 1] === replacement[newEnd - 1]) {
    oldEnd--
    newEnd--
  }

  const first = Math.max(0, start - 2)
  const after = Math.min(previous.length - oldEnd, replacement.length - newEnd, 2)
  const oldCount = oldEnd + after - first
  const newCount = newEnd + after - first
  const header = `@@ -${oldCount ? first + 1 : first},${oldCount} +${newCount ? first + 1 : first},${newCount} @@`
  return [
    `--- ${oldText === null ? '/dev/null' : path}`, `+++ ${path}`, header,
    ...diffLines(' ', previous.slice(first, start)),
    ...diffLines('-', previous.slice(start, oldEnd)),
    ...diffLines('+', replacement.slice(start, newEnd)),
    ...diffLines(' ', previous.slice(oldEnd, oldEnd + after)),
  ].join('\n')
}

async function replaceAgentFile(
  target: AgentFileTarget, state: TargetState, oldText: string | null, newText: string, signal: AbortSignal,
): Promise<AgentToolOutput> {
  signal.throwIfAborted()
  const inspected = await verifyTarget(target, 'file', state)
  const current = oldText === null ? null : await readAgentText(target, inspected, maxToolOutputBytes, { signal })
  if ((oldText === null && inspected.node) || (current && current.text !== oldText)) {
    throw new AgentToolError('target-changed')
  }

  const temporary = join(dirname(target.path), `.foina-edit-${randomUUID()}.tmp`)
  let created = false
  try {
    signal.throwIfAborted()
    const handle = await open(temporary, 'wx', current ? Number(current.stat.mode & 0o777n) : 0o666)
    created = true
    try {
      await verifyTarget(target, 'file', inspected)
      signal.throwIfAborted()
      await handle.writeFile(newText, 'utf8')
    } finally {
      await handle.close()
    }
    const matched = await verifyTarget(target, 'file', inspected)
    if (current && (!matched.node || !sameContents(current.stat, matched.node))) {
      throw new AgentToolError('target-changed')
    }
    signal.throwIfAborted()
    if (current) await rename(temporary, target.path)
    else await link(temporary, target.path)
    return { text: current ? 'File updated.' : 'File created.' }
  } catch (error) {
    signal.throwIfAborted()
    if ((error as NodeJS.ErrnoException | null)?.code === 'EEXIST') throw new AgentToolError('target-changed')
    throw fileError(error, 'write-failed')
  } finally {
    if (created) await unlink(temporary).catch(() => undefined)
  }
}

export async function editAgentFile(
  target: AgentFileTarget, state: TargetState, oldText: string | null, newText: string, signal: AbortSignal,
): Promise<AgentToolOutput> {
  const key = process.platform === 'win32' ? target.path.toLowerCase() : target.path
  if (activeEdits.has(key)) throw new AgentToolError('target-changed')
  activeEdits.add(key)
  try {
    return await replaceAgentFile(target, state, oldText, newText, signal)
  } finally {
    activeEdits.delete(key)
  }
}
