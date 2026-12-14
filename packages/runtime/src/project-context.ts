import { lstat, realpath } from 'node:fs/promises'
import { homedir } from 'node:os'
import { dirname, join, relative, resolve, sep } from 'node:path'
import { agentFileTarget, containsPath, inspectTarget, readAgentText, verifyTarget, type TargetState } from './agent-file-access'
import { AgentToolError } from './agent-tool-result'

export interface ProjectContext {
  workspacePath: string
  projectRoot: string
  hierarchy: readonly string[]
  personalAgentsRoot?: string
  personalReadRoots: readonly string[]
  privateDirectories: readonly string[]
  workspaceState?: TargetState
  projectState?: TargetState
}

const ruleNames = ['AGENTS.override.md', 'AGENTS.md', 'CLAUDE.md']
const maxRulesBytes = 32 * 1024

export function isPrivatePath(context: ProjectContext, path: string): boolean {
  if (process.platform === 'darwin') {
    // Default macOS volumes can resolve differently cased or normalized names to the same directory.
    const normalized = path.normalize('NFD').toLowerCase()
    return context.privateDirectories.some((directory) => containsPath(directory.normalize('NFD').toLowerCase(), normalized))
  }
  return context.privateDirectories.some((directory) => containsPath(directory, path))
}

async function markerText(directory: string, name: string, signal?: AbortSignal): Promise<string> {
  const target = agentFileTarget(directory, name)
  const state = await inspectTarget(target, 'file')
  const { text } = await readAgentText(target, state, 4096, { signal, allowHardLinks: false })
  return text.trim()
}

async function gitMarker(directory: string, signal?: AbortSignal): Promise<'absent' | 'valid' | 'unusable'> {
  try {
    const marker = await lstat(join(directory, '.git')).catch((error: NodeJS.ErrnoException) => {
      if (error.code === 'ENOENT') return undefined
      throw error
    })
    if (!marker) return 'absent'
    if (marker.isFile()) {
      const text = await markerText(directory, '.git', signal)
      return /^gitdir:[ \t]+[^\r\n]+$/.test(text) ? 'valid' : 'unusable'
    }
    if (marker.isDirectory()) {
      const head = await markerText(directory, join('.git', 'HEAD'), signal)
      return /^(?:ref:[ \t]+refs\/[^\r\n]+|[a-f\d]{40}|[a-f\d]{64})$/i.test(head) ? 'valid' : 'unusable'
    }
    return 'unusable'
  } catch {
    signal?.throwIfAborted()
    return 'unusable'
  }
}

export async function resolveProjectContext(
  workspacePath: string, privateDirectories: readonly string[], signal?: AbortSignal,
): Promise<ProjectContext> {
  signal?.throwIfAborted()
  const paths = privateDirectories.map((directory) => resolve(directory))
  const [home, ...canonical] = await Promise.all([homedir(), ...paths].map((path) => realpath(path).catch(() => undefined)))
  signal?.throwIfAborted()
  const context: ProjectContext = {
    workspacePath, projectRoot: workspacePath, hierarchy: [],
    personalAgentsRoot: home === undefined ? undefined : join(home, '.agents'),
    personalReadRoots: home === undefined ? [] : [join(home, '.agents'), join(home, '.foina')],
    privateDirectories: [...new Set([...paths, ...canonical.filter((path) => path !== undefined)])],
  }
  if (isPrivatePath(context, workspacePath)) return context
  try {
    context.workspaceState = await inspectTarget(agentFileTarget(workspacePath, '.'), 'directory')
  } catch {
    signal?.throwIfAborted()
    // An old Session can still be useful after its workspace has moved.
    return context
  }

  const hierarchy = [workspacePath]
  for (let directory = workspacePath; ; directory = dirname(directory)) {
    signal?.throwIfAborted()
    if (isPrivatePath(context, join(directory, '.git')) || isPrivatePath(context, join(directory, '.git', 'HEAD'))) break
    const marker = await gitMarker(directory, signal)
    // A closer but unusable Git marker must never widen automatic access to an outer project.
    if (marker === 'unusable') break
    if (marker === 'valid') {
      context.projectRoot = directory
      context.hierarchy = hierarchy.reverse()
      break
    }
    const parent = dirname(directory)
    if (parent === directory) break
    hierarchy.push(parent)
  }

  if (!context.hierarchy.length) context.hierarchy = [workspacePath]
  try {
    context.projectState = context.projectRoot === workspacePath ? context.workspaceState
      : await inspectTarget(agentFileTarget(context.projectRoot, '.'), 'directory')
    await verifyProjectContext(context, signal)
    return context
  } catch {
    signal?.throwIfAborted()
    return { ...context, projectRoot: workspacePath, hierarchy: [], workspaceState: undefined, projectState: undefined }
  }
}

export async function verifyProjectContext(context: ProjectContext, signal?: AbortSignal): Promise<void> {
  signal?.throwIfAborted()
  if (!context.workspaceState || !context.projectState) throw new AgentToolError('target-changed')
  await verifyTarget(agentFileTarget(context.workspacePath, '.'), 'directory', context.workspaceState)
  if (context.workspacePath !== context.projectRoot) {
    await verifyTarget(agentFileTarget(context.projectRoot, '.'), 'directory', context.projectState)
  }
  signal?.throwIfAborted()
}

export async function loadProjectRules(
  context: ProjectContext, signal?: AbortSignal,
): Promise<Array<{ path: string; text: string }>> {
  signal?.throwIfAborted()
  const rules: Array<{ path: string; text: string }> = []
  let remaining = maxRulesBytes
  for (const directory of [...context.hierarchy].reverse()) {
    for (const name of ruleNames) {
      signal?.throwIfAborted()
      const target = agentFileTarget(directory, name, context.projectRoot)
      if (isPrivatePath(context, target.path)) continue
      try {
        await verifyProjectContext(context, signal)
        const { text } = await readAgentText(target, await inspectTarget(target, 'file'), maxRulesBytes, {
          signal, allowHardLinks: false,
        })
        await verifyProjectContext(context, signal)
        if (!text.trim()) continue
        const bytes = Buffer.byteLength(text)
        if (bytes <= remaining) {
          rules.unshift({ path: relative(context.projectRoot, target.path).split(sep).join('/'), text })
          remaining -= bytes
        }
        break
      } catch {
        signal?.throwIfAborted()
      }
    }
  }
  return rules
}
