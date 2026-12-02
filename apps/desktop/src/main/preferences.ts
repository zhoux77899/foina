import { randomUUID } from 'node:crypto'
import { mkdir, readFile, rename, rm, writeFile } from 'node:fs/promises'
import { dirname, isAbsolute } from 'node:path'
import {
  isLanguagePreference,
  isThemePreference,
  type LanguagePreference,
  type PreferencesFailure,
  type ThemePreference,
  type Workspace,
} from '../shared/desktop'

export interface Preferences {
  languagePreference: LanguagePreference
  themePreference: ThemePreference
  recentWorkspaces: Workspace[]
}

function isWorkspace(value: unknown): value is Workspace {
  return (
    typeof value === 'object' &&
    value !== null &&
    'id' in value &&
    typeof value.id === 'string' &&
    value.id.length > 0 &&
    'name' in value &&
    typeof value.name === 'string' &&
    value.name.length > 0 &&
    'path' in value &&
    typeof value.path === 'string' &&
    isAbsolute(value.path)
  )
}

export async function readPreferences(
  path: string,
): Promise<{ preferences: Preferences; storageError: PreferencesFailure | null }> {
  const defaults: Preferences = {
    languagePreference: 'system',
    themePreference: 'system',
    recentWorkspaces: [],
  }

  try {
    const data: unknown = JSON.parse(await readFile(path, 'utf8'))
    if (
      typeof data !== 'object' ||
      data === null ||
      !('version' in data) ||
      data.version !== 1 ||
      !('languagePreference' in data) ||
      !isLanguagePreference(data.languagePreference) ||
      !('recentWorkspaces' in data) ||
      !Array.isArray(data.recentWorkspaces) ||
      !data.recentWorkspaces.every(isWorkspace)
    ) {
      return { preferences: defaults, storageError: 'read' }
    }

    const themePreference = 'themePreference' in data ? data.themePreference : 'system'
    if (!isThemePreference(themePreference)) {
      return { preferences: defaults, storageError: 'read' }
    }

    return {
      preferences: {
        languagePreference: data.languagePreference,
        themePreference,
        recentWorkspaces: data.recentWorkspaces,
      },
      storageError: null,
    }
  } catch (error) {
    const missing = error instanceof Error && 'code' in error && error.code === 'ENOENT'
    return { preferences: defaults, storageError: missing ? null : 'read' }
  }
}

export async function writePreferences(path: string, preferences: Preferences): Promise<void> {
  const temporaryPath = `${path}.${randomUUID()}.tmp`
  await mkdir(dirname(path), { recursive: true })

  try {
    const contents = `${JSON.stringify({ version: 1, ...preferences })}\n`
    await writeFile(temporaryPath, contents, {
      encoding: 'utf8',
      flag: 'wx',
      mode: 0o600,
      flush: true,
    })
    await rename(temporaryPath, path)
  } catch (error) {
    await rm(temporaryPath, { force: true }).catch(() => undefined)
    throw error
  }
}
