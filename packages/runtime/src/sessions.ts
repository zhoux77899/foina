import { randomUUID } from 'node:crypto'
import { opendir, realpath } from 'node:fs/promises'
import { isAbsolute, join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { isAgentAnswers } from './agent-questions'
import {
  encodeFrame, isApprovalDecision, isModelRef, isRecord, modelRef, parseModelCommand, RuntimeError, successResult,
  validText, type Command, type Session,
} from './protocol'

export function readCommand(value: unknown): Command {
  if (isRecord(value)) {
    if (value.command === 'identity') return { command: 'identity' }
    if (value.command === 'open-session' && validText(value.id)) {
      return { command: value.command, id: value.id }
    }
    if (value.command === 'submit-prompt' && isRecord(value.input)) {
      const { requestId, text, model, retryRunId, workspacePath, sessionId } = value.input
      if (validText(requestId) && requestId.length <= 256 && typeof text === 'string' && !text.includes('\0')
        && Buffer.byteLength(text) <= 256 * 1024 && (retryRunId !== undefined || validText(text))
        && (model === undefined || isModelRef(model)) && (retryRunId === undefined || validText(retryRunId))) {
        const input = { requestId, text, model: model && modelRef(model), retryRunId }
        if (workspacePath === undefined && validText(sessionId)) return { command: value.command, input: { ...input, sessionId } }
        if (sessionId === undefined && retryRunId === undefined && validText(workspacePath) && isAbsolute(workspacePath)) {
          return { command: value.command, input: { ...input, workspacePath } }
        }
      }
    }
    if (validText(value.sessionId)) {
      if (value.command === 'observe-conversation') return { command: value.command, sessionId: value.sessionId }
      if (value.command === 'cancel-run' && validText(value.runId)) {
        return { command: value.command, sessionId: value.sessionId, runId: value.runId }
      }
      if (validText(value.activityId)) {
        if (value.command === 'agent-output') return { command: value.command, sessionId: value.sessionId, activityId: value.activityId }
        if (value.command === 'answer-agent-approval' && isApprovalDecision(value.decision)) {
          return { command: value.command, sessionId: value.sessionId, activityId: value.activityId, decision: value.decision }
        }
        if (value.command === 'answer-agent-question' && isAgentAnswers(value.answers)) {
          return { command: value.command, sessionId: value.sessionId, activityId: value.activityId, answers: value.answers }
        }
      }
      if (value.command === 'set-session-model' && isModelRef(value.model)) {
        return { command: value.command, sessionId: value.sessionId, model: modelRef(value.model) }
      }
    }
    if (value.command === 'model') {
      const input = parseModelCommand(value.input)
      if (input) return { command: value.command, input }
    }
    if (validText(value.workspacePath) && isAbsolute(value.workspacePath)) {
      if (value.command === 'agent-skills') return { command: value.command, workspacePath: value.workspacePath }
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

export async function canonicalWorkspace(path: string): Promise<string> {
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
    const updateTitle = database.prepare('UPDATE sessions SET title = ? WHERE id = ?')

    function insertSession(workspacePath: string, title: string): Session {
      const session = { id: randomUUID(), workspacePath, title, createdAt: new Date().toISOString() }
      encodeFrame(successResult(session))
      insert.run(session.id, session.workspacePath, session.title, session.createdAt)
      return session
    }

    return {
      database,
      close: () => database.close(),
      async listSessions(workspacePath: string): Promise<Session[]> {
        const path = await canonicalWorkspace(workspacePath)
        return list.all(path) as unknown as Session[]
      },
      async createSession(workspacePath: string, title: string): Promise<Session> {
        return insertSession(await canonicalWorkspace(workspacePath), title)
      },
      insertSession,
      updateTitle(id: string, title: string): void {
        updateTitle.run(title, id)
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
