import type { AgentSkill, AgentToolDetails, AgentToolFailure } from './agent-tools'

export type { AgentSkill, AgentToolDetails, AgentToolFailure, AgentToolOutput } from './agent-tools'

interface ActivityPosition {
  id: string
  runId: string
  afterMessageId: string
}

export type AgentToolActivity = ActivityPosition & {
  kind: 'tool'
  tool: AgentToolDetails | { action: 'invalid'; name: string }
  status: 'pending' | 'running' | 'succeeded' | 'failed' | 'denied' | 'expired' | 'interrupted'
  approval?: 'automatic' | 'user'
  failure?: AgentToolFailure
  hasOutput?: boolean
  exitCode?: number
  truncated?: boolean
}

// Preserve the desktop interpretation of stored activities without an explicit approval mode.
export function recordedToolApproval({ status, approval, tool }: AgentToolActivity): AgentToolActivity['approval'] {
  if (status === 'pending' || status === 'denied' || status === 'expired') return
  if (approval) return approval
  if (tool.action !== 'invalid' && tool.action !== 'use_skill') return 'user'
}

export type AgentThinkingActivity = ActivityPosition & {
  kind: 'thinking'
  status: 'running' | 'completed' | 'interrupted'
  summary: string
}

export type AgentQuestion = {
  question: string
  options?: { label: string; description?: string; recommended?: boolean }[]
  multiple?: boolean
}

export type AgentAnswer = { skipped: true } | { selected: number[]; text?: string }
export type QuestionResult = { status: 'accepted' | 'stale' }

export type AgentQuestionActivity = ActivityPosition & {
  kind: 'question'
  questions: AgentQuestion[]
} & ({ status: 'pending' | 'expired' } | { status: 'answered'; answers: AgentAnswer[] })

export type AgentActivity = AgentToolActivity | AgentThinkingActivity | AgentQuestionActivity
export type ApprovalDecision = 'approve' | 'deny'
export type ApprovalResult = { status: 'accepted' | 'stale' }
export type AgentSkills = { skills: AgentSkill[] }
