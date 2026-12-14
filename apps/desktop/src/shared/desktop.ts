import type { Session } from '../../../../packages/runtime/src/client'
import type { AgentAnswer, AgentSkills, AgentToolOutput, ApprovalDecision, ApprovalResult, QuestionResult } from '../../../../packages/runtime/src/agent'
import type { ConversationUpdate, ModelCommand, ModelCommandResult, ModelRef, SubmitResult } from '../../../../packages/runtime/src/conversation'

export type AppLanguage = 'en' | 'zh-Hans'
export type LanguagePreference = 'system' | AppLanguage
export type ThemePreference = 'system' | 'light' | 'dark'
export type DesktopPlatform = 'darwin' | 'win32' | 'other'
export const desktopTitleBarHeight = 32
export type PreferencesFailure = 'read' | 'write'

export interface Workspace {
  id: string
  name: string
  path: string
}

export interface DesktopState {
  activeWorkspace: Workspace | null
  openWorkspaces: Workspace[]
  recentWorkspaces: Workspace[]
  languagePreference: LanguagePreference
  language: AppLanguage
  themePreference: ThemePreference
  storageError: PreferencesFailure | null
}

export type WorkspaceOpenFailure =
  | 'missing'
  | 'unavailable'
  | 'not-directory'
  | 'unknown-workspace'
  | 'unknown'

export type WorkspaceOpenResult =
  | { status: 'opened'; state: DesktopState }
  | { status: 'canceled' }
  | { status: 'failed'; reason: WorkspaceOpenFailure }

export type SessionSummary = Pick<Session, 'id' | 'title' | 'createdAt'>
export type DesktopModelResult = Exclude<ModelCommandResult, { status: 'sign-in-started' }>
  | { status: 'sign-in-started'; attemptId: string }
  | { status: 'draft-discovery-unavailable' }
export type DesktopConversationEvent = { observationId: string } & (
  | { update: ConversationUpdate }
  | { error: 'unavailable' | 'legacy-runtime-active' }
)

export interface DesktopBridge {
  readonly platform: DesktopPlatform
  getState(): Promise<DesktopState>
  pickWorkspace(): Promise<WorkspaceOpenResult>
  openWorkspace(id: string): Promise<WorkspaceOpenResult>
  listSessions(workspaceId: string): Promise<SessionSummary[]>
  openSession(workspaceId: string, sessionId: string): Promise<SessionSummary>
  copySessionId(workspaceId: string, sessionId: string): Promise<void>
  submitPrompt(input: {
    workspaceId: string; sessionId?: string; requestId: string; text: string;
    model?: ModelRef; retryRunId?: string
  }): Promise<SubmitResult>
  startObservation(workspaceId: string, sessionId: string, observationId: string): Promise<void>
  stopObservation(observationId: string): Promise<void>
  onConversation(listener: (event: DesktopConversationEvent) => void): () => void
  cancelRun(workspaceId: string, sessionId: string, runId: string): Promise<void>
  answerAgentApproval(workspaceId: string, sessionId: string, activityId: string, decision: ApprovalDecision): Promise<ApprovalResult>
  answerAgentQuestion(workspaceId: string, sessionId: string, activityId: string, answers: AgentAnswer[]): Promise<QuestionResult>
  agentOutput(workspaceId: string, sessionId: string, activityId: string): Promise<AgentToolOutput | null>
  agentSkills(workspaceId: string): Promise<AgentSkills>
  setSessionModel(workspaceId: string, sessionId: string, model: ModelRef): Promise<void>
  modelCommand(command: ModelCommand): Promise<DesktopModelResult>
  exportConversation(workspaceId: string, sessionId: string): Promise<'saved' | 'canceled' | 'failed'>
  setLanguagePreference(preference: LanguagePreference): Promise<DesktopState>
  setThemePreference(preference: ThemePreference): Promise<DesktopState>
}

declare global {
  interface Window {
    foina: DesktopBridge
  }
}

export const desktopChannel = {
  getState: 'desktop:get-state',
  pickWorkspace: 'desktop:pick-workspace',
  openWorkspace: 'desktop:open-workspace',
  listSessions: 'desktop:list-sessions',
  openSession: 'desktop:open-session',
  copySessionId: 'desktop:copy-session-id',
  submitPrompt: 'desktop:submit-prompt',
  startObservation: 'desktop:start-observation',
  stopObservation: 'desktop:stop-observation',
  conversation: 'desktop:conversation-event',
  cancelRun: 'desktop:cancel-run',
  answerAgentApproval: 'desktop:answer-agent-approval',
  answerAgentQuestion: 'desktop:answer-agent-question',
  agentOutput: 'desktop:agent-output',
  agentSkills: 'desktop:agent-skills',
  setSessionModel: 'desktop:set-session-model',
  modelCommand: 'desktop:model-command',
  exportConversation: 'desktop:export-conversation',
  setLanguagePreference: 'desktop:set-language-preference',
  setThemePreference: 'desktop:set-theme-preference',
} as const

export function isLanguagePreference(value: unknown): value is LanguagePreference {
  return value === 'system' || value === 'en' || value === 'zh-Hans'
}

export function isThemePreference(value: unknown): value is ThemePreference {
  return value === 'system' || value === 'light' || value === 'dark'
}

export function resolveSystemLanguage(locales: readonly string[]): AppLanguage {
  for (const locale of locales) {
    const language = locale.split(/[-_]/, 1)[0]?.toLowerCase()
    if (language === 'en') return 'en'
    if (language === 'zh') return 'zh-Hans'
  }
  return 'en'
}
