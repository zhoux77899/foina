import { randomUUID } from 'node:crypto'
import type { Dirent } from 'node:fs'
import { link, open, opendir, rename, unlink } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import {
  childTarget, maxFileBytes, readAgentText, sameContents, verifyTarget,
  type AgentFileTarget, type TargetState,
} from './agent-file-access'
import { AgentToolError, boundedOutput, fileError, maxToolOutputBytes, type AgentToolOutput } from './agent-tool-result'

const maxListEntries = 1000
const activeEdits = new Set<string>()

export type AgentEdit =
  | { mode: 'create'; oldText: null; newText: string }
  | { mode: 'update' | 'replace'; oldText: string; newText: string }

function textLines(text: string): string[] {
  return text.match(/[^\r\n]*(?:\r\n|\r|\n)|[^\r\n]+$/g) ?? []
}

export async function readAgentFile(
  target: AgentFileTarget, state: TargetState, startLine: number | undefined, endLine: number | undefined, signal: AbortSignal,
  allowHardLinks = target.external,
): Promise<AgentToolOutput> {
  const ranged = startLine !== undefined || endLine !== undefined
  const { text, partial } = await readAgentText(target, state, ranged ? maxFileBytes : maxToolOutputBytes, {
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

export async function* listEntries(target: AgentFileTarget, state: TargetState, signal: AbortSignal): AsyncIterable<Dirent> {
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

function diffLines(prefix: string, lines: string[], unit: 'file' | 'fragment' = 'file'): string[] {
  return lines.flatMap((line) => {
    if (line.endsWith('\r\n')) return [`${prefix}${line.slice(0, -2)}`, '\\ CRLF line ending']
    if (line.endsWith('\r')) return [`${prefix}${line.slice(0, -1)}`, '\\ CR line ending']
    if (line.endsWith('\n')) return [`${prefix}${line.slice(0, -1)}`]
    return [`${prefix}${line}`, `\\ No newline at end of ${unit}`]
  })
}

export function agentEditDiff(path: string, { mode, oldText, newText }: AgentEdit): string {
  const previous = textLines(oldText ?? '')
  const replacement = textLines(newText)
  if (mode === 'replace') {
    return [...diffLines('-', previous, 'fragment'), ...diffLines('+', replacement, 'fragment')].join('\n')
  }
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

function replaceFragment(text: string, oldText: string, newText: string): string {
  const start = text.indexOf(oldText)
  if (start === -1) throw new AgentToolError('no-match')
  // The second match can overlap the first.
  if (text.indexOf(oldText, start + 1) !== -1) throw new AgentToolError('ambiguous-match')
  const result = text.slice(0, start) + newText + text.slice(start + oldText.length)
  if (Buffer.byteLength(result) > maxFileBytes) throw new AgentToolError('file-too-large')
  return result
}

async function replaceAgentFile(
  target: AgentFileTarget, state: TargetState, edit: AgentEdit, signal: AbortSignal,
): Promise<AgentToolOutput> {
  signal.throwIfAborted()
  const { mode, oldText, newText } = edit
  const replace = mode === 'replace'
  const inspected = await verifyTarget(target, 'file', state)
  if (replace && state.node && inspected.node && !sameContents(state.node, inspected.node)) {
    throw new AgentToolError('target-changed')
  }
  const limit = replace ? maxFileBytes : maxToolOutputBytes
  const current = oldText === null ? null : await readAgentText(target, inspected, limit, {
    signal, allowHardLinks: !replace && target.external,
  })
  let contents = newText
  if (replace) {
    if (!state.node || !current || !sameContents(state.node, current.stat)) throw new AgentToolError('target-changed')
    contents = replaceFragment(current.text, oldText, newText)
  } else if ((oldText === null && inspected.node) || (current && current.text !== oldText)) {
    throw new AgentToolError('target-changed')
  }

  const temporary = join(dirname(target.path), `.foina-edit-${randomUUID()}.tmp`)
  let created = false
  try {
    signal.throwIfAborted()
    const mode = current ? Number(current.stat.mode & 0o777n) : 0o666
    const handle = await open(temporary, 'wx', mode)
    created = true
    try {
      await verifyTarget(target, 'file', inspected)
      signal.throwIfAborted()
      await handle.writeFile(contents, 'utf8')
      // Creating the temporary file can mask permission bits via umask.
      if (replace && process.platform !== 'win32') await handle.chmod(mode)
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
  target: AgentFileTarget, state: TargetState, edit: AgentEdit, signal: AbortSignal,
): Promise<AgentToolOutput> {
  const key = process.platform === 'win32' ? target.path.toLowerCase() : target.path
  if (activeEdits.has(key)) throw new AgentToolError('target-changed')
  activeEdits.add(key)
  try {
    return await replaceAgentFile(target, state, edit, signal)
  } finally {
    activeEdits.delete(key)
  }
}
