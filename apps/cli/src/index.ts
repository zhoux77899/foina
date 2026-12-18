#!/usr/bin/env node
import { realpath, stat } from 'node:fs/promises'
import { resolve } from 'node:path'
import { createInterface } from 'node:readline'
import { fileURLToPath } from 'node:url'
import { parseArgs } from 'node:util'
import { createRuntimeClient, RuntimeError } from '../../../packages/runtime/src/client'
import { messages, usage } from './messages'
import { createPlainView } from './plain'
import { createSessionClient, errorMessage } from './session'
import { createTerminal } from './terminal'
import { singleLine } from './view'

function parse() {
  try {
    const { values, positionals } = parseArgs({
      allowPositionals: true,
      options: { workspace: { type: 'string', short: 'w' }, help: { type: 'boolean', short: 'h' } },
    })
    if (values.help) return { help: true } as const
    const [command, id] = positionals
    if (!positionals.length || (command === 'list' && positionals.length === 1)
      || (command === 'join' && positionals.length <= 2 && id !== '')) {
      return { help: false, workspace: resolve(values.workspace ?? '.'), command, id } as const
    }
  } catch {
    // Report usage without echoing untrusted arguments or a stack trace.
  }
}

async function main() {
  const args = parse()
  if (!args) {
    console.error(usage)
    return 2
  }
  if (args.help) {
    console.log(usage)
    return 0
  }
  const workspace = await realpath(args.workspace).catch(() => undefined)
  if (!workspace || !(await stat(workspace)).isDirectory()) throw new RuntimeError('workspace-unavailable')
  const client = createRuntimeClient({
    directory: process.env.FOINA_RUNTIME_DIRECTORY,
    launch: { executable: process.execPath, entry: fileURLToPath(new URL('./runtime.mjs', import.meta.url)) },
  })
  if (args.command === 'list') {
    const sessions = await client.listSessions(workspace)
    console.log(messages.workspace + ' ' + singleLine(workspace))
    if (!sessions.length) console.log(messages.empty)
    for (const session of sessions) console.log(session.id + '  ' + singleLine(session.title))
    return 0
  }

  await client.connect()
  const interactive = process.stdin.isTTY && process.stdout.isTTY
  const view = interactive ? createTerminal(line => cli.submit(line))
    : createPlainView(text => process.stdout.write(text))
  const cli = createSessionClient(client, workspace, view)
  const disconnect = () => cli.close()
  process.once('SIGINT', disconnect)
  process.once('SIGTERM', disconnect)
  try {
    await cli.start(args.command === 'join' ? args.id ?? '' : undefined)
    if (!interactive) {
      const input = createInterface({ input: process.stdin, terminal: false, crlfDelay: Infinity })
      async function read() {
        let failed = false
        for await (const line of input) {
          if (await cli.submit(line)) continue
          // Never forward piped prompts to the previous Session or model after a failed switch.
          if (/^\/(join|model)\b/.test(line)) return cli.close(1)
          failed = true
        }
        if (failed) cli.close(1)
        else cli.finishInput()
      }
      void read().catch(() => cli.close(1))
      void cli.exit.then(() => input.close())
    }
    return await cli.exit
  } finally {
    cli.close()
    process.stdin.pause()
  }
}

main().then(code => { process.exitCode = code }, error => {
  console.error(errorMessage(error))
  process.exitCode = 1
})
