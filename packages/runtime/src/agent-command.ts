import { execFile, spawn, type ChildProcessByStdio } from 'node:child_process'
import { join } from 'node:path'
import type { Readable } from 'node:stream'
import { AgentToolError, boundedOutput, maxToolOutputBytes, type AgentToolOutput } from './agent-tool-result'

export const agentShell = process.platform === 'win32' ? 'powershell' : 'sh'
const commandTimeout = 60_000

function childEnvironment(): NodeJS.ProcessEnv {
  const allowed = /^(?:path|pathext|systemroot|windir|comspec|temp|tmp|tmpdir|home|userprofile|appdata|localappdata|lang|lc_[a-z]+)$/i
  return Object.fromEntries(Object.entries(process.env).filter(([name]) => allowed.test(name)))
}

function windowsSystemExecutable(name: string): string {
  return join(process.env.SystemRoot ?? 'C:\\Windows', 'System32', name)
}

async function terminate(child: ChildProcessByStdio<null, Readable, Readable>): Promise<void> {
  if (!child.pid) return
  if (process.platform !== 'win32') {
    try {
      // The shell starts in its own group and its ordinary children share that group.
      process.kill(-child.pid, 'SIGKILL')
    } catch {
      child.kill('SIGKILL')
    }
    return
  }
  await new Promise<void>((resolve) => {
    execFile(windowsSystemExecutable('taskkill.exe'), ['/PID', String(child.pid), '/T', '/F'], {
      windowsHide: true, timeout: 750,
    }, (error) => {
      if (error) child.kill('SIGKILL')
      resolve()
    })
  })
}

export function executeAgentCommand(command: string, cwd: string, signal: AbortSignal): Promise<AgentToolOutput> {
  signal.throwIfAborted()
  const windows = agentShell === 'powershell'
  const executable = windows ? windowsSystemExecutable('WindowsPowerShell/v1.0/powershell.exe') : '/bin/sh'
  // Check $? inside the script block. Invoking the block can hide its last command's failure.
  const scriptBlock = [
    command,
    'if (-not $?) {',
    '  if ($LASTEXITCODE) { exit $LASTEXITCODE }',
    '  exit 1',
    '}',
  ].join('\n')
  const powerShellScript = [
    '[Console]::OutputEncoding = [System.Text.UTF8Encoding]::new($false)',
    '$OutputEncoding = [Console]::OutputEncoding',
    "$ProgressPreference = 'SilentlyContinue'",
    `& ([ScriptBlock]::Create([System.Text.Encoding]::UTF8.GetString([Convert]::FromBase64String('${Buffer.from(scriptBlock, 'utf8').toString('base64')}'))))`,
  ].join('\n')
  const args = windows
    ? ['-NoLogo', '-NoProfile', '-NonInteractive', '-OutputFormat', 'Text', '-EncodedCommand',
      Buffer.from(powerShellScript, 'utf16le').toString('base64')]
    : ['-c', command]
  const child = spawn(executable, args, {
    cwd, detached: !windows, env: childEnvironment(), stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true,
  })

  return new Promise((resolve, reject) => {
    const stdout: Buffer[] = []
    const stderr: Buffer[] = []
    let captured = 0
    let truncated = false
    let stopping = false

    function consume(output: Buffer[], data: Buffer) {
      const size = Math.min(data.length, maxToolOutputBytes - captured)
      if (size) output.push(data.subarray(0, size))
      captured += size
      truncated ||= size !== data.length
    }

    function cleanup() {
      clearTimeout(timer)
      signal.removeEventListener('abort', cancel)
    }

    function stop(reason: unknown) {
      if (stopping) return
      stopping = true
      cleanup()
      void terminate(child).finally(() => {
        child.stdout.destroy()
        child.stderr.destroy()
        reject(reason)
      })
    }

    function cancel() { stop(signal.reason) }

    const timer = setTimeout(() => stop(new AgentToolError('timed-out')), commandTimeout)
    child.stdout.on('data', (data: Buffer) => consume(stdout, data))
    child.stderr.on('data', (data: Buffer) => consume(stderr, data))
    child.once('error', () => {
      if (stopping) return
      cleanup()
      reject(new AgentToolError('command-failed'))
    })
    child.once('close', (exitCode) => {
      if (stopping) return
      cleanup()
      if (!windows) void terminate(child)
      if (exitCode === null) {
        reject(new AgentToolError('command-failed'))
        return
      }
      const output = Buffer.concat(stdout).toString('utf8')
      const errorOutput = Buffer.concat(stderr).toString('utf8')
      const text = output && errorOutput ? `${output}\n[stderr]\n${errorOutput}` : output || errorOutput
      resolve({ ...boundedOutput(text), exitCode, ...(truncated ? { truncated } : {}) })
    })
    signal.addEventListener('abort', cancel, { once: true })
    if (signal.aborted) cancel()
  })
}
