import { agentShell, executeAgentCommand } from './agent-command'
import { agentFileTarget, containsPath, inspectTarget, verifyTarget } from './agent-file-access'
import { agentEditDiff, editAgentFile, listAgentDirectory, readAgentFile, type AgentEdit } from './agent-file-tools'
import { questionToolDefinition } from './agent-questions'
import { prepareSearch, type SearchOptions } from './agent-search'
import { prepareAgentSkill, type AgentSkill } from './agent-skills'
import { AgentToolError, maxToolOutputBytes, type AgentToolOutput } from './agent-tool-result'
import { isPrivatePath, resolveProjectContext, verifyProjectContext, type ProjectContext } from './project-context'

export { discoverAgentSkills, type AgentSkill } from './agent-skills'
export { AgentToolError, type AgentToolFailure, type AgentToolOutput } from './agent-tool-result'

export type AgentToolName = AgentToolDetails['action'] | 'ask_question'

export interface AgentToolDefinition {
  name: AgentToolName
  description: string
  parameters: Record<string, unknown>
}

type PathDetails = { path: string; external: boolean }

export type AgentToolDetails =
  | ({ action: 'read_file'; startLine?: number; endLine?: number } & PathDetails)
  | ({ action: 'list_directory' } & PathDetails)
  | (SearchOptions & PathDetails)
  | ({ action: 'edit_file'; diff: string; mode: AgentEdit['mode'] } & PathDetails)
  | ({ action: 'run_command'; command: string; shell: 'powershell' | 'sh' } & PathDetails)
  | { action: 'use_skill'; name: string; path: string; source: AgentSkill['source'] }

interface PreparedAgentTool {
  details: AgentToolDetails
  approvalRequired: boolean
  execute(signal: AbortSignal): Promise<AgentToolOutput>
}

const pathParameter = { type: 'string', description: 'A workspace-relative path or explicitly absolute local path.' }
const lineParameter = { type: 'integer', minimum: 1, maximum: 1_000_000 }
const globParameter = {
  type: 'string', description: 'Glob relative to path, with / separators. Supports *, ?, **, character sets and alternatives like **/*.{ts,tsx}.',
}
const includeIgnoredParameter = { type: 'boolean', description: 'Include paths excluded by .gitignore. Defaults to false for native discovery.' }

export const agentToolDefinitions: AgentToolDefinition[] = [
  {
    name: 'read_file', description: 'Read a UTF-8 text file. An optional inclusive, 1-based line range narrows the result.',
    parameters: {
      type: 'object', properties: { path: pathParameter, startLine: lineParameter, endLine: lineParameter },
      required: ['path'], additionalProperties: false,
    },
  },
  {
    name: 'list_directory', description: 'List the immediate entries in a directory, defaulting to the opened workspace directory.',
    parameters: { type: 'object', properties: { path: pathParameter }, additionalProperties: false },
  },
  {
    name: 'glob_files', description: 'Find files recursively under a directory (default: working directory). Includes dotfiles. Returns sorted relative paths.',
    parameters: {
      type: 'object', properties: { path: pathParameter, pattern: globParameter, includeIgnored: includeIgnoredParameter },
      required: ['pattern'], additionalProperties: false,
    },
  },
  {
    name: 'search_files', description: 'Search UTF-8 files by line. Specify mode to search files up to 1 MiB, including dotfiles and respecting .gitignore. With no mode, glob or includeIgnored, legacy literal search includes ignored files up to 64 KiB.',
    parameters: {
      type: 'object', properties: {
        path: pathParameter, query: { type: 'string' }, caseSensitive: { type: 'boolean', default: true },
        mode: { type: 'string', enum: ['literal', 'regex'], description: 'Literal text or a line-based RE2 pattern without delimiters.' },
        glob: globParameter, includeIgnored: includeIgnoredParameter,
      },
      required: ['query'], additionalProperties: false,
    },
  },
  {
    name: 'edit_file', description: 'Use mode "replace" for one exact, unique, nonempty oldText fragment in a UTF-8 file up to 1 MiB. Include enough context to disambiguate. Omit mode for a full-file update with exact oldText, or supply null oldText to create a file. Each text argument is limited to 64 KiB.',
    parameters: {
      type: 'object', properties: {
        path: pathParameter, mode: { type: 'string', enum: ['replace'] },
        oldText: { type: ['string', 'null'] }, newText: { type: 'string' },
      },
      required: ['path', 'oldText', 'newText'], additionalProperties: false,
    },
  },
  questionToolDefinition,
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

function editArguments(args: Record<string, unknown>): AgentEdit {
  const oldText = args.oldText === null ? null : textArgument(args.oldText, maxToolOutputBytes, true)
  const newText = textArgument(args.newText, maxToolOutputBytes, true)
  if (oldText === newText) throw new AgentToolError('invalid-arguments')
  if (args.mode === undefined) {
    return oldText === null ? { mode: 'create', oldText, newText } : { mode: 'update', oldText, newText }
  }
  if (args.mode !== 'replace' || !oldText) throw new AgentToolError('invalid-arguments')
  return { mode: 'replace', oldText, newText }
}

function searchDetails(action: SearchOptions['action'], args: Record<string, unknown>, target: PathDetails): SearchOptions & PathDetails {
  const { includeIgnored, mode, caseSensitive } = args
  if (includeIgnored !== undefined && typeof includeIgnored !== 'boolean') throw new AgentToolError('invalid-arguments')
  if (action === 'glob_files') {
    return { action, ...target, pattern: textArgument(args.pattern, 1024), includeIgnored: includeIgnored ?? false }
  }
  if ((caseSensitive !== undefined && typeof caseSensitive !== 'boolean')
    || (mode !== undefined && mode !== 'literal' && mode !== 'regex')) throw new AgentToolError('invalid-arguments')
  const query = textArgument(args.query, 1024)
  const legacy = mode === undefined && args.glob === undefined && includeIgnored === undefined
  return {
    action, ...target, query, caseSensitive: caseSensitive ?? true,
    ...(!legacy && { mode: mode ?? 'literal', includeIgnored: includeIgnored ?? false }),
    ...(args.glob !== undefined && { glob: textArgument(args.glob, 1024) }),
  }
}

export async function prepareAgentTool(
  name: string, args: Record<string, unknown>, workspacePath: string, skills: AgentSkill[], context?: ProjectContext,
): Promise<PreparedAgentTool> {
  const definition = agentToolDefinitions.find((tool) => tool.name === name)
  if (!definition) throw new AgentToolError('unknown-tool')
  // Only the Run can suspend a model turn for a question.
  if (definition.name === 'ask_question' || !args || typeof args !== 'object' || Array.isArray(args)) {
    throw new AgentToolError('invalid-arguments')
  }
  const properties = definition.parameters.properties as Record<string, unknown>
  if (Object.keys(args).some((key) => !Object.hasOwn(properties, key))) throw new AgentToolError('invalid-arguments')
  const action = definition.name
  if (action === 'use_skill') {
    const name = textArgument(args.name, 64)
    const skill = skills.find((item) => item.name === name)
    if (!skill) throw new AgentToolError('unknown-skill')
    const { path, source } = skill
    return {
      details: { action, name, path, source }, approvalRequired: false,
      execute: await prepareAgentSkill(skill, context ?? await resolveProjectContext(workspacePath, [])),
    }
  }

  const directory = action === 'list_directory' || action === 'glob_files' || action === 'search_files' || action === 'run_command'
  const argument = action === 'run_command' ? args.cwd : args.path
  const parsed = agentFileTarget(workspacePath, textArgument(argument === undefined && directory ? '.' : argument, 4096), context?.projectRoot)
  const { path, external } = parsed
  const automaticContext = context && action !== 'run_command' && !isPrivatePath(context, path) ? context : undefined
  const project = !external && automaticContext?.projectState ? automaticContext : undefined
  const readOnly = action === 'read_file' || action === 'list_directory' || action === 'glob_files' || action === 'search_files'
  const personal = !project && readOnly
    ? automaticContext?.personalReadRoots.find((root) => containsPath(root, path)) : undefined
  const approvalRequired = !project && !personal
  const target = personal ? { ...parsed, root: personal } : parsed
  const skipPath = automaticContext ? (candidate: string) => isPrivatePath(automaticContext, candidate) : undefined

  function execute(operation: PreparedAgentTool['execute']): PreparedAgentTool['execute'] {
    return async (signal) => {
      if (project) await verifyProjectContext(project, signal)
      return operation(signal)
    }
  }

  if (action === 'read_file') {
    const startLine = lineArgument(args.startLine)
    const endLine = lineArgument(args.endLine)
    if (endLine !== undefined && (startLine ?? 1) > endLine) throw new AgentToolError('invalid-arguments')
    const state = await inspectTarget(target, 'file')
    return {
      details: { action, path, external, ...(startLine !== undefined && { startLine }), ...(endLine !== undefined && { endLine }) },
      approvalRequired,
      execute: execute((signal) => readAgentFile(target, state, startLine, endLine, signal, approvalRequired && external)),
    }
  }
  if (action === 'edit_file') {
    const edit = editArguments(args)
    const state = await inspectTarget(target, 'file')
    return {
      details: { action, path, external, mode: edit.mode, diff: agentEditDiff(path, edit) },
      approvalRequired,
      execute: execute((signal) => editAgentFile(target, state, edit, signal)),
    }
  }
  if (action === 'list_directory') {
    const state = await inspectTarget(target, 'directory')
    return {
      details: { action, path, external }, approvalRequired,
      execute: execute((signal) => listAgentDirectory(target, state, signal, skipPath)),
    }
  }
  if (action === 'glob_files' || action === 'search_files') {
    const details = searchDetails(action, args, { path, external })
    const search = prepareSearch(details)
    const state = await inspectTarget(target, 'directory')
    return {
      details, approvalRequired,
      execute: execute((signal) => search(target, state, signal, skipPath, project?.projectRoot)),
    }
  }

  const command = textArgument(args.command, 8 * 1024)
  const state = await inspectTarget(target, 'directory')
  return {
    details: { action, path, external, command, shell: agentShell },
    approvalRequired: true,
    async execute(signal) {
      signal.throwIfAborted()
      if (!(await verifyTarget(target, 'directory', state)).node) throw new AgentToolError('not-found')
      return executeAgentCommand(command, path, signal)
    },
  }
}
