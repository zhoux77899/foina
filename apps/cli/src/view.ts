import { recordedToolApproval, type AgentActivity, type AgentToolActivity } from '../../../packages/runtime/src/agent'
import type {
  ConversationMessage, ConversationSnapshot, ConversationUpdate, ModelRef, Run,
} from '../../../packages/runtime/src/conversation'
import { messages } from './messages'

export interface Screen {
  workspace: string
  snapshot: ConversationSnapshot | null
  model: ModelRef | null
  menu?: { kind: 'join' | 'model'; options: { label: string; detail?: string; command: string }[] }
}

export interface View {
  render(state: Screen, event?: ConversationUpdate): void
  busy(runId: string): void
  notice(text: string): void
  close(error?: string): void
}

export type Submit = (line: string) => Promise<boolean>

// Escape controls even when a terminal sequence arrives across multiple text events.
export function safe(text: string): string {
  return text.replace(/[\x00-\x09\x0b-\x1f\x7f-\x9f\u202a-\u202e\u2066-\u2069]/g,
    value => '\\u' + value.charCodeAt(0).toString(16).padStart(4, '0'))
}

export function singleLine(text: string): string {
  return safe(text).replace(/\n/g, ' ')
}

export function displayPath(path: string): string {
  return safe(/[\r\n]/.test(path) ? JSON.stringify(path) : path)
}

export function describeWorkspace(workspace: string): string {
  return messages.workspace + ' ' + displayPath(workspace)
}

type Item = { kind: 'run'; run: Run } | { kind: 'message'; message: ConversationMessage }
  | { kind: 'activity'; activity: AgentActivity }

function group<T>(items: T[], key: (item: T) => string): Map<string, T[]> {
  const result = new Map<string, T[]>()
  for (const item of items) {
    const id = key(item)
    const group = result.get(id)
    if (group) group.push(item)
    else result.set(id, [item])
  }
  return result
}

export function timeline(snapshot: ConversationSnapshot): Item[] {
  const messages = group(snapshot.messages, message => message.runId)
  const activities = group(snapshot.activities, activity => activity.afterMessageId)
  const items: Item[] = []
  for (const run of snapshot.runs) {
    items.push({ kind: 'run', run })
    for (const message of messages.get(run.id) ?? []) {
      if (message.text) items.push({ kind: 'message', message })
      for (const activity of activities.get(message.id) ?? []) items.push({ kind: 'activity', activity })
    }
  }
  return items
}

export function describeRun(run: Run): string {
  const reason = run.failure ?? run.endReason
  return `${messages.run} ${run.id} ${run.status}${reason ? ` (${reason})` : ''}`
}

export function describeToolAccess(activity: AgentToolActivity) {
  if (activity.status === 'pending' && activity.tool.action === 'read_file') return messages.readOnly
  const approval = recordedToolApproval(activity)
  if (approval === 'automatic') return messages.automatic
  if (approval === 'user') return messages.approved
}

export function describeActivity(activity: AgentActivity, workspace: string): string {
  const { id, status } = activity
  switch (activity.kind) {
    case 'thinking': return `${messages.thinking} · ${status}\n${safe(activity.summary)}`
    case 'question': {
      const rows = [`${messages.question} ${id} · ${status}`]
      activity.questions.forEach((question, index) => {
        rows.push(`${index + 1}. ${safe(question.question)}${question.multiple ? messages.multiple : ''}`)
        const answer = activity.status === 'answered' ? activity.answers[index] : undefined
        if (answer) {
          const reply = 'skipped' in answer ? messages.skipped : [
            ...answer.selected.map(choice => question.options?.[choice]?.label), answer.text,
          ].filter(Boolean).join(', ')
          rows.push('   ' + safe(reply))
        } else {
          question.options?.forEach((option, choice) => {
            rows.push('   ' + choice + ' · ' + safe(option.label) + (option.recommended ? messages.recommended : '')
              + (option.description ? ' — ' + safe(option.description) : ''))
          })
        }
      })
      return rows.join('\n')
    }
    case 'tool': {
      const { action, ...details } = activity.tool
      const name = status === 'pending' ? messages.approval : messages.tool
      const header = [name, id, action, status, activity.failure].filter(Boolean).join(' ')
      const rows = [[header, describeToolAccess(activity)].filter(Boolean).join(' · ')]
      if (status === 'pending') {
        rows.push(describeWorkspace(workspace))
        // Include every prepared argument, including the exact command, search filters or diff.
        for (const [key, value] of Object.entries(details)) {
          rows.push(key + ': ' + (key === 'diff' ? safe(String(value)) : safe(JSON.stringify(value))))
        }
      } else {
        const tool = activity.tool
        rows.push(displayPath(tool.action === 'invalid' ? tool.name : tool.path))
        if (tool.action === 'run_command') rows.push(safe(tool.command))
        if (activity.exitCode !== undefined) rows.push(messages.exitCode + ' ' + activity.exitCode)
        if (activity.truncated) rows.push(messages.truncated)
      }
      return rows.join('\n')
    }
  }
}
