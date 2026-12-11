import { opendir } from 'node:fs/promises'
import { join, relative } from 'node:path'
import { parseDocument } from 'yaml'
import { agentFileTarget, inspectTarget, readAgentText, verifyTarget } from './agent-file-access'
import { AgentToolError, maxToolOutputBytes } from './agent-tool-result'
import { isPrivatePath, verifyProjectContext, type ProjectContext } from './project-context'

export interface AgentSkill {
  name: string
  description: string
  path: string
  source: 'personal' | 'project'
}

function skillMetadata(text: string): Pick<AgentSkill, 'name' | 'description'> | null {
  const header = /^\uFEFF?---[ \t]*\r?\n([\s\S]*?)\r?\n---[ \t]*(?:\r?\n|$)/.exec(text)?.[1]
  if (header === undefined) return null
  const document = parseDocument(header, { schema: 'core', strict: true, uniqueKeys: true })
  if (document.errors.length) return null
  const name = document.get('name')
  const description = document.get('description')
  if (typeof name !== 'string' || !/^[a-z0-9](?:[a-z0-9-]{0,62}[a-z0-9])?$/.test(name) || name.includes('--')
    || typeof description !== 'string' || !description.trim() || description.trim().length > 1024) return null
  return { name, description: description.trim() }
}

function skillLocations(context: ProjectContext, source: AgentSkill['source']) {
  if (source === 'personal') {
    return context.personalAgentsRoot ? [{ directory: context.personalAgentsRoot, scope: context.personalAgentsRoot, path: 'skills' }] : []
  }
  return context.hierarchy.map((directory) => ({ directory, scope: context.projectRoot, path: join('.agents', 'skills') }))
}

async function skillsAt(
  context: ProjectContext, source: AgentSkill['source'],
  { directory, scope, path }: ReturnType<typeof skillLocations>[number], signal?: AbortSignal,
): Promise<AgentSkill[]> {
  const skills: AgentSkill[] = []
  const root = agentFileTarget(directory, path, scope)
  if (isPrivatePath(context, root.path)) return skills
  try {
    if (source === 'project') await verifyProjectContext(context, signal)
    const state = await inspectTarget(root, 'directory')
    if (!state.node) return []
    const entries = await opendir(root.path)
    try {
      await verifyTarget(root, 'directory', state)
      for (let checked = 0; checked < 200; checked += 1) {
        signal?.throwIfAborted()
        const entry = await entries.read()
        if (!entry) break
        if (!entry.isDirectory() || entry.isSymbolicLink()) continue
        try {
          const target = agentFileTarget(directory, join(path, entry.name, 'SKILL.md'), scope)
          if (isPrivatePath(context, target.path)) continue
          const state = await inspectTarget(target, 'file')
          if (!state.node) continue
          const { text } = await readAgentText(target, state, maxToolOutputBytes, { signal, allowHardLinks: false })
          const metadata = skillMetadata(text)
          if (metadata && metadata.name === entry.name) skills.push({ ...metadata, path: target.path, source })
        } catch {
          signal?.throwIfAborted()
          // An unreadable, oversized, or invalid manifest is not discoverable.
        }
      }
      await verifyTarget(root, 'directory', state)
      if (source === 'project') await verifyProjectContext(context, signal)
    } finally {
      await entries.close()
    }
  } catch {
    signal?.throwIfAborted()
    // The skills directory is optional.
    return []
  }
  return skills
}

export async function discoverAgentSkills(context: ProjectContext, signal?: AbortSignal): Promise<AgentSkill[]> {
  signal?.throwIfAborted()
  const catalogs = await Promise.all((['personal', 'project'] as const).flatMap((source) =>
    skillLocations(context, source).map((location) => skillsAt(context, source, location, signal))))
  const catalog = new Map(catalogs.flat().map((skill) => [skill.name, skill]))
  return [...catalog.values()].sort((left, right) => left.name.localeCompare(right.name))
}

export async function prepareAgentSkill(skill: AgentSkill, context: ProjectContext) {
  const target = skillLocations(context, skill.source)
    .map(({ directory, scope, path }) => agentFileTarget(directory, join(path, skill.name, 'SKILL.md'), scope))
    .find(({ path }) => !relative(path, skill.path))
  if (!target || isPrivatePath(context, target.path)) throw new AgentToolError('unknown-skill')
  if (skill.source === 'project') await verifyProjectContext(context)
  const state = await inspectTarget(target, 'file')
  if (!state.node) throw new AgentToolError('unknown-skill')
  return async (signal: AbortSignal) => {
    if (skill.source === 'project') await verifyProjectContext(context, signal)
    const { text } = await readAgentText(target, state, maxToolOutputBytes, { signal, allowHardLinks: false })
    if (skillMetadata(text)?.name !== skill.name) throw new AgentToolError('unknown-skill')
    return { text }
  }
}
