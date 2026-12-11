export interface AgentToolDeclaration {
  name: string
  description: string
  parameters: Record<string, unknown>
}

export interface AgentToolCall {
  id: string
  name: string
  arguments: Record<string, unknown>
  invalid?: boolean
}

export interface AgentAssistantTurn {
  role: 'assistant'
  text: string
  calls: AgentToolCall[]
  /** Private continuation for the matching model connection. Never sent to clients. */
  providerReplay?: { key: string; json: string }
}

export interface AgentTurnResult extends AgentAssistantTurn {
  stopReason: 'stop' | 'tool-use' | 'truncated'
}

export type AgentModelMessage =
  | { role: 'user'; text: string }
  | AgentAssistantTurn
  | { role: 'tool'; callId: string; name: string; text: string; isError: boolean; activityId?: string }

export interface AgentModelOutput {
  type: 'text' | 'thinking'
  delta: string
}

export interface AgentTurnInput {
  messages: AgentModelMessage[]
  tools: readonly AgentToolDeclaration[]
  systemPrompt?: string
}
