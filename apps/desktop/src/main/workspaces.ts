import { randomUUID } from 'node:crypto'
import { opendir, realpath } from 'node:fs/promises'
import { basename, isAbsolute } from 'node:path'
import type {
  AppLanguage,
  DesktopState,
  LanguagePreference,
  ThemePreference,
  Workspace,
  WorkspaceOpenFailure,
  WorkspaceOpenResult,
} from '../shared/desktop'
import { readPreferences, writePreferences, type Preferences } from './preferences'

function directoryFailure(error: unknown): WorkspaceOpenFailure {
  const code = error instanceof Error && 'code' in error ? error.code : undefined
  switch (code) {
    case 'ENOENT':
      return 'missing'
    case 'ENOTDIR':
      return 'not-directory'
    case 'EACCES':
    case 'EPERM':
      return 'unavailable'
    default:
      return 'unknown'
  }
}

export async function createWorkspaceController(
  preferencesPath: string,
  getSystemLanguage: () => AppLanguage,
) {
  let { preferences, storageError } = await readPreferences(preferencesPath)
  let activeWorkspace: Workspace | null = null
  let openWorkspaces: Workspace[] = []
  let pending: Promise<unknown> = Promise.resolve()

  function getState(): DesktopState {
    const { languagePreference, recentWorkspaces, themePreference } = preferences
    return {
      activeWorkspace,
      openWorkspaces,
      recentWorkspaces,
      languagePreference,
      language: languagePreference === 'system' ? getSystemLanguage() : languagePreference,
      themePreference,
      storageError,
    }
  }

  function serialize<Result>(operation: () => Promise<Result>): Promise<Result> {
    const result = pending.then(operation)
    pending = result.catch(() => undefined)
    return result
  }

  async function save(): Promise<void> {
    if (storageError === 'read') return

    try {
      await writePreferences(preferencesPath, preferences)
      storageError = null
    } catch {
      storageError = 'write'
    }
  }

  function setPreference<Key extends 'languagePreference' | 'themePreference'>(
    key: Key,
    value: Preferences[Key],
  ): Promise<DesktopState> {
    return serialize(async () => {
      if (preferences[key] !== value || storageError) {
        preferences = { ...preferences, [key]: value }
        await save()
      }
      return getState()
    })
  }

  async function open(path: string, saved?: Workspace): Promise<WorkspaceOpenResult> {
    if (!isAbsolute(path)) {
      return { status: 'failed', reason: 'not-directory' }
    }

    let canonicalPath: string
    try {
      canonicalPath = await realpath(path)
      const directory = await opendir(canonicalPath)
      await directory.close()
    } catch (error) {
      return { status: 'failed', reason: directoryFailure(error) }
    }

    const previousWorkspaces = preferences.recentWorkspaces
    const knownWorkspace = previousWorkspaces.find((workspace) => workspace.path === canonicalPath)
    const workspace = knownWorkspace ?? {
      id: saved?.id ?? randomUUID(),
      name: basename(canonicalPath) || canonicalPath,
      path: canonicalPath,
    }

    let recentWorkspaces = previousWorkspaces
    if (saved && knownWorkspace && saved.id !== knownWorkspace.id) {
      recentWorkspaces = previousWorkspaces.filter((item) => item.id !== saved.id)
    } else if (!knownWorkspace) {
      recentWorkspaces = saved
        ? previousWorkspaces.map((item) => (item.id === saved.id ? workspace : item))
        : [...previousWorkspaces, workspace]
    }

    activeWorkspace = workspace
    const alreadyOpen = openWorkspaces.find(({ id }) => id === workspace.id)
    const replaced = alreadyOpen ?? openWorkspaces.find(({ id }) => id === saved?.id)
    openWorkspaces = replaced
      ? openWorkspaces
          .filter(({ id }) => id !== saved?.id || id === replaced.id)
          .map((item) => (item.id === replaced.id ? workspace : item))
      : [...openWorkspaces, workspace]

    if (recentWorkspaces !== previousWorkspaces || storageError) {
      preferences = { ...preferences, recentWorkspaces }
      await save()
    }
    return { status: 'opened', state: getState() }
  }

  return {
    getState,
    openPickedWorkspace: (path: string) => serialize(() => open(path)),
    openWorkspace: (id: string) =>
      serialize(async (): Promise<WorkspaceOpenResult> => {
        const saved = preferences.recentWorkspaces.find((workspace) => workspace.id === id)
        return saved ? open(saved.path, saved) : { status: 'failed', reason: 'unknown-workspace' }
      }),
    setLanguagePreference: (languagePreference: LanguagePreference) =>
      setPreference('languagePreference', languagePreference),
    setThemePreference: (themePreference: ThemePreference) =>
      setPreference('themePreference', themePreference),
  }
}
