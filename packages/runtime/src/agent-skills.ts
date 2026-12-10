import { homedir } from 'node:os'
import { opendir, realpath } from 'node:fs/promises'
import { join, relative } from 'node:path'
import { parseDocument } from 'yaml'
import { agentFileTarget, inspectTarget, readAgentText } from './agent-file-access'
import { AgentToolError, maxToolOutputBytes } from './agent-tool-result'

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

async function skillsAt(directory: string, source: AgentSkill['source']): Promise<AgentSkill[]> {
  const skills: AgentSkill[] = []
  try {
    const scope = await realpath(directory)
    if (source === 'project' && relative(directory, scope)) return []
    const root = agentFileTarget(scope, '.agents/skills')
    if (!(await inspectTarget(root, 'directory')).node) return []
    const entries = await opendir(root.path)
    let checked = 0
    for await (const entry of entries) {
      if (++checked > 200) break
      if (!entry.isDirectory() || entry.isSymbolicLink()) continue
      try {
        const target = agentFileTarget(scope, join('.agents', 'skills', entry.name, 'SKILL.md'))
        const state = await inspectTarget(target, 'file')
        if (!state.node) continue
        const { text } = await readAgentText(target, state, maxToolOutputBytes)
        const metadata = skillMetadata(text)
        if (metadata && metadata.name === entry.name) skills.push({ ...metadata, path: target.path, source })
      } catch {
        // An unreadable, oversized, or invalid manifest is not discoverable.
      }
    }
  } catch {
    // The skills directory is optional.
  }
  return skills
}

export async function discoverAgentSkills(workspacePath: string, trustProject: boolean): Promise<AgentSkill[]> {
  const [personal, project] = await Promise.all([
    skillsAt(homedir(), 'personal'),
    trustProject ? skillsAt(workspacePath, 'project') : [],
  ])
  const catalog = new Map([...personal, ...project].map((skill) => [skill.name, skill]))
  return [...catalog.values()].sort((left, right) => left.name.localeCompare(right.name))
}

export async function prepareAgentSkill(skill: AgentSkill, workspacePath: string) {
  const scope = skill.source === 'project' ? workspacePath : await realpath(homedir())
  const target = agentFileTarget(scope, join('.agents', 'skills', skill.name, 'SKILL.md'))
  if (relative(target.path, skill.path)) throw new AgentToolError('unknown-skill')
  const state = await inspectTarget(target, 'file')
  if (!state.node) throw new AgentToolError('unknown-skill')
  return async (signal: AbortSignal) => {
    const { text } = await readAgentText(target, state, maxToolOutputBytes, { signal, allowHardLinks: false })
    if (skillMetadata(text)?.name !== skill.name) throw new AgentToolError('unknown-skill')
    return { text }
  }
}
