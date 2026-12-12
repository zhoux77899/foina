import { relative, sep } from 'node:path'
import { setImmediate } from 'node:timers/promises'
import ignore from 'ignore'
import {
  childTarget, inspectTarget, maxFileBytes, readAgentText, relativeAgentPath, sameNode, verifyTarget,
  type AgentFileTarget, type TargetState,
} from './agent-file-access'
import { listEntries } from './agent-file-tools'
import { contentPattern, pathPattern } from './agent-search-patterns'
import { AgentToolError, maxToolOutputBytes, type AgentToolOutput } from './agent-tool-result'

const maxEntries = 2000
const maxMatches = 200
const maxScanBytes = 16 * maxFileBytes

export type SearchOptions =
  | { action: 'glob_files'; pattern: string; includeIgnored: boolean }
  | { action: 'search_files'; query: string; caseSensitive: boolean; mode?: 'literal' | 'regex'; glob?: string; includeIgnored?: boolean }

type Rules = Array<{
  directory: AgentFileTarget
  patterns: ignore.Ignore
}>

const ignoreOptions = { ignorecase: process.platform === 'win32' }

function ignored(target: AgentFileTarget, directory: boolean, rules: Rules): boolean {
  for (const layer of rules) {
    const path = relativeAgentPath(layer.directory, target) + (directory ? '/' : '')
    const result = layer.patterns.test(path)
    if (result.ignored || result.unignored) return result.ignored
  }
  return false
}

function rulesForChildren(directory: AgentFileTarget, rules: Rules): Rules {
  if (rules.length < 2) return rules
  return rules.map((layer, index) => {
    if (index === 0) return layer
    const path = relativeAgentPath(layer.directory, directory)
    if (!layer.patterns.ignores(path + '/')) return layer
    // A closer rule reopened this directory. Allow its exact depth in this
    // branch only, so ignore can still apply the ancestor's rules to its files.
    const exception = '!/' + '*/'.repeat(path.split('/').length)
    return { ...layer, patterns: ignore(ignoreOptions).add(layer.patterns).add(exception) }
  })
}

function gitMetadata(name: string): boolean {
  return process.platform === 'linux' ? name === '.git' : name.toLowerCase() === '.git'
}

function skipFileError(error: unknown, signal: AbortSignal) {
  signal.throwIfAborted()
  // A child may be unreadable, invalid UTF-8, or replaced while scanning.
  if (!(error instanceof AgentToolError) || error.code === 'timed-out') throw error
}

export function prepareSearch(options: SearchOptions) {
  const legacy = options.action === 'search_files' && options.mode === undefined
  const useRules = !legacy && !options.includeIgnored
  const glob = 'pattern' in options ? options.pattern : options.glob
  const matchesPath = glob === undefined ? undefined : pathPattern(glob)
  const matchesLine = 'query' in options ? contentPattern(options.query, options.caseSensitive, options.mode === 'regex') : undefined

  return async function search(
    root: AgentFileTarget, state: TargetState, signal: AbortSignal, skipPath?: (path: string) => boolean, projectRoot?: string,
  ): Promise<AgentToolOutput> {
    let remaining = maxScanBytes
    let truncated = false
    let visited = 0
    const files: Array<{ target: AgentFileTarget; path: string; directory: TargetState }> = []

    async function read(target: AgentFileTarget, inspected: TargetState, limit: number): Promise<string> {
      if (!inspected.node) throw new AgentToolError('not-found')
      // Count attempted reads too, including binary files rejected during decoding.
      const size = Number(inspected.node.size)
      if (size > limit || (!legacy && size > remaining)) throw new AgentToolError('file-too-large')
      if (!legacy) remaining -= size
      return (await readAgentText(target, inspected, size, { signal, allowHardLinks: false })).text
    }

    async function rulesIn(directory: AgentFileTarget, inherited: Rules): Promise<Rules> {
      const parent = rulesForChildren(directory, inherited)
      const file = childTarget(directory, '.gitignore')
      if (!useRules || skipPath?.(file.path)) return parent
      signal.throwIfAborted()
      try {
        const inspected = await inspectTarget(file, 'file')
        if (!inspected.node || inspected.node.nlink > 1n) return parent
        const text = await read(file, inspected, maxFileBytes)
        return [{ directory, patterns: ignore(ignoreOptions).add(text) }, ...parent]
      } catch (error) {
        skipFileError(error, signal)
        if (error instanceof AgentToolError && error.code === 'file-too-large') truncated = true
        return parent
      }
    }

    signal.throwIfAborted()
    if (!(await verifyTarget(root, 'directory', state)).node) throw new AgentToolError('not-found')
    if (!legacy && root.path.split(sep).some(gitMetadata)) return { text: '' }

    // Only an automatic project search may inherit rules above the requested directory.
    let inherited: Rules = []
    if (useRules && projectRoot === root.root) {
      let ancestor = { ...root, path: projectRoot }
      for (const part of relative(projectRoot, root.path).split(sep).filter(Boolean)) {
        inherited = await rulesIn(ancestor, inherited)
        ancestor = childTarget(ancestor, part)
        if (ignored(ancestor, true, inherited)) return { text: '' }
      }
    }

    const directories = [{ target: root, state, rules: inherited }]
    while (directories.length && !truncated) {
      const directory = directories.pop()!
      try {
        if (directory.target !== root && useRules) await verifyTarget(directory.target, 'directory', directory.state)
        const rules = await rulesIn(directory.target, directory.rules)
        if (truncated) break
        for await (const entry of listEntries(directory.target, directory.state, signal)) {
          if (++visited > maxEntries) {
            truncated = true
            break
          }
          if (entry.isSymbolicLink() || (!entry.isDirectory() && !entry.isFile()) || (!legacy && gitMetadata(entry.name))) continue
          const target = childTarget(directory.target, entry.name)
          if (skipPath?.(target.path) || ignored(target, entry.isDirectory(), rules)) continue
          if (entry.isDirectory()) {
            try {
              const state = await inspectTarget(target, 'directory')
              if (state.node) directories.push({ target, state, rules })
            } catch (error) {
              skipFileError(error, signal)
            }
          } else {
            const path = relativeAgentPath(root, target)
            if (!matchesPath || matchesPath(path)) files.push({ target, path, directory: directory.state })
          }
        }
      } catch (error) {
        if (directory.target === root) throw error
        skipFileError(error, signal)
      }
    }

    if (!legacy) files.sort((a, b) => a.path < b.path ? -1 : a.path > b.path ? 1 : 0)
    const matches: string[] = []
    let bytes = 0
    function add(match: string) {
      bytes += Buffer.byteLength(match) + (legacy || matches.length ? 1 : 0)
      if (matches.length === maxMatches || bytes > maxToolOutputBytes) {
        truncated = true
        return false
      }
      matches.push(match)
      return true
    }

    scan: for (const { target, path, directory } of files) {
      signal.throwIfAborted()
      const label = /[\x00-\x1f\x7f]/.test(path) ? JSON.stringify(path) : path
      let text: string
      try {
        const inspected = await inspectTarget(target, 'file')
        if (!inspected.node || inspected.node.nlink > 1n) continue
        // Sorting defers file access until after the containing directory has been enumerated.
        if (!directory.node || !sameNode(directory.node, inspected.parent) || !sameNode(directory.root, inspected.root)) continue
        if (!matchesLine) {
          if (!add(label)) break
          continue
        }
        text = await read(target, inspected, legacy ? maxToolOutputBytes : maxFileBytes)
      } catch (error) {
        skipFileError(error, signal)
        if (!legacy && error instanceof AgentToolError && error.code === 'file-too-large') truncated = true
        continue
      }

      let index = 0
      for (const [line] of text.matchAll(/[^\r\n]+(?:\r\n?|\n)?|\r\n?|\n/g)) {
        if (++index % 4096 === 0) {
          await setImmediate()
          signal.throwIfAborted()
        }
        const content = line.replace(/[\r\n]+$/, '')
        if (matchesLine(legacy ? line : content) && !add(label + ':' + index + ': ' + content)) break scan
      }
    }
    signal.throwIfAborted()
    return { text: matches.join('\n'), ...(truncated ? { truncated } : {}) }
  }
}
