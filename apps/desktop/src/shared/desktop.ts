import type { Session } from '../../../../packages/runtime/src/client'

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

export interface DesktopBridge {
  readonly platform: DesktopPlatform
  getState(): Promise<DesktopState>
  pickWorkspace(): Promise<WorkspaceOpenResult>
  openWorkspace(id: string): Promise<WorkspaceOpenResult>
  listSessions(workspaceId: string): Promise<SessionSummary[]>
  openSession(workspaceId: string, sessionId: string): Promise<SessionSummary>
  copySessionId(workspaceId: string, sessionId: string): Promise<void>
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
