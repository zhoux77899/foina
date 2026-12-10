import { agentShell, executeAgentCommand } from './agent-command'
import { agentFileTarget, inspectTarget, verifyTarget } from './agent-file-access'
import { agentEditDiff, editAgentFile, listAgentDirectory, readAgentFile, searchAgentFiles } from './agent-file-tools'
import { prepareAgentSkill, type AgentSkill } from './agent-skills'
import { AgentToolError, maxToolOutputBytes, type AgentToolOutput } from './agent-tool-result'

export { discoverAgentSkills, type AgentSkill } from './agent-skills'
export { AgentToolError, type AgentToolFailure, type AgentToolOutput } from './agent-tool-result'

export type AgentToolName = 'read_file' | 'list_directory' | 'search_files' | 'edit_file' | 'run_command' | 'use_skill'

export interface AgentToolDefinition {
  name: AgentToolName
  description: string
  parameters: Record<string, unknown>
}

type PathDetails = { path: string; external: boolean }

export type AgentToolDetails =
  | ({ action: 'read_file'; startLine?: number; endLine?: number } & PathDetails)
  | ({ action: 'list_directory' } & PathDetails)
  | ({ action: 'search_files'; query: string; caseSensitive: boolean } & PathDetails)
  | ({ action: 'edit_file'; diff: string; mode: 'create' | 'update' } & PathDetails)
  | ({ action: 'run_command'; command: string; shell: 'powershell' | 'sh' } & PathDetails)
  | { action: 'use_skill'; name: string; path: string; source: AgentSkill['source'] }

interface PreparedAgentTool {
  details: AgentToolDetails
  execute(signal: AbortSignal): Promise<AgentToolOutput>
}

const pathParameter = { type: 'string', description: 'A workspace-relative path or explicitly absolute local path.' }
const lineParameter = { type: 'integer', minimum: 1, maximum: 1_000_000 }

export const agentToolDefinitions: AgentToolDefinition[] = [
  {
    name: 'read_file', description: 'Read a UTF-8 text file after approval. An optional inclusive, 1-based line range narrows the result.',
    parameters: {
      type: 'object', properties: { path: pathParameter, startLine: lineParameter, endLine: lineParameter },
      required: ['path'], additionalProperties: false,
    },
  },
  {
    name: 'list_directory', description: 'List the immediate entries in an approved directory, defaulting to the workspace root.',
    parameters: { type: 'object', properties: { path: pathParameter }, additionalProperties: false },
  },
  {
    name: 'search_files', description: 'Search text files beneath an approved directory for a literal string, defaulting to the workspace root.',
    parameters: {
      type: 'object', properties: { path: pathParameter, query: { type: 'string' }, caseSensitive: { type: 'boolean', default: true } },
      required: ['query'], additionalProperties: false,
    },
  },
  {
    name: 'edit_file', description: 'Propose a UTF-8 file edit for approval. Supply the exact current text and the full replacement text. Use null for oldText to create a new file.',
    parameters: {
      type: 'object', properties: { path: pathParameter, oldText: { type: ['string', 'null'] }, newText: { type: 'string' } },
      required: ['path', 'oldText', 'newText'], additionalProperties: false,
    },
  },
  {
    name: 'run_command', description: 'Run an approved noninteractive shell command. Use PowerShell on Windows and POSIX sh elsewhere. The working directory defaults to the workspace.',
    parameters: {
      type: 'object', properties: { command: { type: 'string' }, cwd: pathParameter },
      required: ['command'], additionalProperties: false,
    },
  },
  {
    name: 'use_skill', description: 'Load the instructions for a skill from the available catalog by its name.',
    parameters: {
      type: 'object', properties: { name: { type: 'string' } }, required: ['name'], additionalProperties: false,
    },
  },
]

function textArgument(value: unknown, limit: number, acceptsEmpty = false): string {
  if (typeof value !== 'string' || (!acceptsEmpty && !value.trim()) || value.includes('\0')
    || /[\uD800-\uDFFF]/u.test(value) || Buffer.byteLength(value) > limit) {
    throw new AgentToolError('invalid-arguments')
  }
  return value
}

function lineArgument(value: unknown): number | undefined {
  if (value === undefined) return undefined
  if (typeof value !== 'number' || !Number.isSafeInteger(value) || value < 1 || value > 1_000_000) {
    throw new AgentToolError('invalid-arguments')
  }
  return value
}

export async function prepareAgentTool(
  name: string, args: Record<string, unknown>, workspacePath: string, skills: AgentSkill[],
): Promise<PreparedAgentTool> {
  const definition = agentToolDefinitions.find((tool) => tool.name === name)
  if (!definition) throw new AgentToolError('unknown-tool')
  const properties = definition.parameters.properties as Record<string, unknown>
  if (Object.keys(args).some((key) => !Object.hasOwn(properties, key))) throw new AgentToolError('invalid-arguments')
  const action = definition.name
  if (action === 'use_skill') {
    const name = textArgument(args.name, 64)
    const skill = skills.find((item) => item.name === name)
    if (!skill) throw new AgentToolError('unknown-skill')
    const { path, source } = skill
    return { details: { action, name, path, source }, execute: await prepareAgentSkill(skill, workspacePath) }
  }

  const directory = action === 'list_directory' || action === 'search_files' || action === 'run_command'
  const argument = action === 'run_command' ? args.cwd : args.path
  const target = agentFileTarget(workspacePath, textArgument(argument === undefined && directory ? '.' : argument, 4096))
  const { path, external } = target
  if (action === 'read_file') {
    const startLine = lineArgument(args.startLine)
    const endLine = lineArgument(args.endLine)
    if (endLine !== undefined && (startLine ?? 1) > endLine) throw new AgentToolError('invalid-arguments')
    const state = await inspectTarget(target, 'file')
    return {
      details: { action, path, external, ...(startLine !== undefined && { startLine }), ...(endLine !== undefined && { endLine }) },
      execute: (signal) => readAgentFile(target, state, startLine, endLine, signal),
    }
  }
  if (action === 'edit_file') {
    const oldText = args.oldText === null ? null : textArgument(args.oldText, maxToolOutputBytes, true)
    const newText = textArgument(args.newText, maxToolOutputBytes, true)
    if (oldText === newText) throw new AgentToolError('invalid-arguments')
    const state = await inspectTarget(target, 'file')
    return {
      details: { action, path, external, mode: oldText === null ? 'create' : 'update', diff: agentEditDiff(path, oldText, newText) },
      execute: (signal) => editAgentFile(target, state, oldText, newText, signal),
    }
  }
  if (action === 'list_directory') {
    const state = await inspectTarget(target, 'directory')
    return { details: { action, path, external }, execute: (signal) => listAgentDirectory(target, state, signal) }
  }
  if (action === 'search_files') {
    const query = textArgument(args.query, 1024)
    if (args.caseSensitive !== undefined && typeof args.caseSensitive !== 'boolean') throw new AgentToolError('invalid-arguments')
    const caseSensitive = args.caseSensitive ?? true
    const state = await inspectTarget(target, 'directory')
    return {
      details: { action, path, external, query, caseSensitive },
      execute: (signal) => searchAgentFiles(target, state, query, caseSensitive, signal),
    }
  }

  const command = textArgument(args.command, 8 * 1024)
  const state = await inspectTarget(target, 'directory')
  return {
    details: { action, path, external, command, shell: agentShell },
    async execute(signal) {
      signal.throwIfAborted()
      if (!(await verifyTarget(target, 'directory', state)).node) throw new AgentToolError('not-found')
      return executeAgentCommand(command, path, signal)
    },
  }
}
