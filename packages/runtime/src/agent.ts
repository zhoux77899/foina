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

export type AgentThinkingActivity = ActivityPosition & {
  kind: 'thinking'
  status: 'running' | 'completed' | 'interrupted'
  summary: string
}

export type AgentActivity = AgentToolActivity | AgentThinkingActivity
export type ApprovalDecision = 'approve' | 'deny'
export type ApprovalResult = { status: 'accepted' | 'stale' }
export type AgentSkills = { skills: AgentSkill[] }
