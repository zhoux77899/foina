import type { RuntimeErrorCode } from '../../../packages/runtime/src/client'

export const usage = `Usage: foina [--workspace <directory>] [list | join [session-id]]

  foina               Start a draft in the current directory
  foina list          List Sessions in the workspace
  foina join          Choose a Session in the workspace
  foina join <id>     Follow a Session by its full ID

Use /help during a conversation. Exiting leaves the Run active.`

export const commands = `/new             Start a draft
/join [id]       Choose or join a Session in this workspace
/model [number]  Choose the model for the next Run
/cancel          Stop the active Run
/output <id>     Read a saved tool result
/exit            Disconnect without stopping the Run
//text           Send a message starting with a slash`

export const runtimeFailures: Record<RuntimeErrorCode, string> = {
  unavailable: 'Cannot reach the Foina Runtime. Try connecting again.',
  incompatible: 'Incompatible Foina Runtime. Restart the Runtime and try again.',
  'legacy-runtime-active': 'An earlier Foina Runtime is still running. Stop it and try again.',
  'workspace-unavailable': 'Cannot open the workspace. Check the directory and its permissions.',
  storage: 'Cannot access local Foina data. Check the storage directory and its permissions.',
  'invalid-request': 'Invalid request. Check the input and try again.',
}

export const messages = {
  workspace: 'Workspace',
  model: 'Model',
  session: 'Session',
  run: 'Run',
  user: 'User: ',
  assistant: 'Foina: ',
  thinking: 'Thinking',
  question: 'Question',
  multiple: ' (multiple)',
  recommended: ' (recommended)',
  skipped: 'Skipped',
  tool: 'Tool',
  approval: 'Approval',
  readOnly: 'Read-only',
  approved: 'Approved once',
  automatic: 'Automatic',
  exitCode: 'Exit code',
  truncated: 'Output truncated',
  decide: (id: string) => '/approve ' + id + ' or /deny ' + id,
  answer: (id: string) => '/answer ' + id + ' <JSON array of answers>',
  empty: 'No Sessions in this workspace.',
  notFound: 'Session not found in this workspace. Check the ID and --workspace.',
  noModels: 'No models available. Configure a provider in Foina desktop settings.',
  chooseModel: 'Use /model to choose a model before sending.',
  modelUnavailable: 'Choose a model from the list shown by /model.',
  stale: 'This request has already been handled or expired.',
  noRun: 'That Run is no longer active.',
  noOutput: 'No saved result for this tool call.',
  invalidAnswers: 'Check each answer or explicitly skip the question.',
  unknown: 'Unknown command. Type /help for available commands.',
  unexpected: 'The CLI could not complete the operation.',
  busy: (id: string) => 'Session busy. Follow active Run ' + id + ' and retry when it finishes.',
  disconnected: (id: string) => 'Connection lost. Reopen with foina join ' + id + ' in this workspace.',
}
