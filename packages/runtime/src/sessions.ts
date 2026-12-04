import { randomUUID } from 'node:crypto'
import { opendir, realpath } from 'node:fs/promises'
import { isAbsolute, join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { encodeFrame, isRecord, RuntimeError, successResult, type Command, type Session } from './protocol'

function validText(value: unknown): value is string {
  return typeof value === 'string' && value.trim().length > 0 && !value.includes('\0')
}

export function readCommand(value: unknown): Command {
  if (isRecord(value)) {
    if (value.command === 'identity') return { command: 'identity' }
    if (value.command === 'open-session' && validText(value.id)) {
      return { command: value.command, id: value.id }
    }
    if (validText(value.workspacePath) && isAbsolute(value.workspacePath)) {
      if (value.command === 'list-sessions') {
        return { command: value.command, workspacePath: value.workspacePath }
      }
      if (value.command === 'create-session' && validText(value.title)) {
        return { command: value.command, workspacePath: value.workspacePath, title: value.title }
      }
    }
  }
  throw new RuntimeError('invalid-request')
}

async function canonicalWorkspace(path: string): Promise<string> {
  try {
    const canonical = await realpath(path)
    const directory = await opendir(canonical)
    await directory.close()
    return canonical
  } catch (cause) {
    throw new RuntimeError('workspace-unavailable', { cause })
  }
}

export function acquireRuntimeOwner(directory: string): DatabaseSync | null {
  // Never unlink this file. Separate inodes could admit independent owners on Unix.
  const lock = new DatabaseSync(join(directory, 'owner.sqlite'))
  try {
    lock.exec('PRAGMA busy_timeout = 0; BEGIN IMMEDIATE')
    return lock
  } catch (error) {
    lock.close()
    if (isRecord(error) && typeof error.errcode === 'number' && (error.errcode & 0xff) === 5) {
      return null
    }
    throw error
  }
}

export function openSessionStore(directory: string) {
  const database = new DatabaseSync(join(directory, 'sessions.sqlite'))
  try {
    database.exec(`
      CREATE TABLE IF NOT EXISTS sessions (
        id TEXT PRIMARY KEY,
        workspace_path TEXT NOT NULL,
        title TEXT NOT NULL,
        created_at TEXT NOT NULL
      ) STRICT;
      CREATE INDEX IF NOT EXISTS sessions_by_workspace ON sessions (workspace_path);
    `)
    const columns = 'id, workspace_path AS workspacePath, title, created_at AS createdAt'
    const list = database.prepare(`
      SELECT ${columns} FROM sessions WHERE workspace_path = ? ORDER BY rowid DESC
    `)
    const open = database.prepare(`SELECT ${columns} FROM sessions WHERE id = ?`)
    const insert = database.prepare(`
      INSERT INTO sessions (id, workspace_path, title, created_at) VALUES (?, ?, ?, ?)
    `)

    return {
      close: () => database.close(),
      async listSessions(workspacePath: string): Promise<Session[]> {
        const path = await canonicalWorkspace(workspacePath)
        return list.all(path) as unknown as Session[]
      },
      async createSession(workspacePath: string, title: string): Promise<Session> {
        const session = {
          id: randomUUID(), workspacePath: await canonicalWorkspace(workspacePath),
          title, createdAt: new Date().toISOString(),
        }
        encodeFrame(successResult(session))
        insert.run(session.id, session.workspacePath, session.title, session.createdAt)
        return session
      },
      openSession(id: string): Session | null {
        const session = open.get(id)
        return session ? session as unknown as Session : null
      },
    }
  } catch (error) {
    database.close()
    throw error
  }
}
