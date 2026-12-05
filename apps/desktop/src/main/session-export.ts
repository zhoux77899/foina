import { randomUUID } from 'node:crypto'
import { createWriteStream } from 'node:fs'
import { rename, rm } from 'node:fs/promises'
import { basename, dirname, join } from 'node:path'
import { Readable } from 'node:stream'
import { pipeline } from 'node:stream/promises'
import type { ConversationSnapshot } from '../../../../packages/runtime/src/conversation'

function* exportRows(snapshot: ConversationSnapshot) {
  yield { type: 'session', version: 1, session: snapshot.session, model: snapshot.model }
  for (const run of snapshot.runs) yield { type: 'run', run }
  for (const message of snapshot.messages) yield { type: 'message', message }
}

export async function writeConversationExport(path: string, snapshot: ConversationSnapshot): Promise<void> {
  const temporary = join(dirname(path), `.${basename(path)}.${randomUUID()}.tmp`)
  try {
    const lines = Readable.from(exportRows(snapshot)).map((row: unknown) => `${JSON.stringify(row)}\n`)
    await pipeline(lines, createWriteStream(temporary, { flags: 'wx', mode: 0o600 }))
    await rename(temporary, path)
  } catch (error) {
    await rm(temporary, { force: true }).catch(() => undefined)
    throw error
  }
}
