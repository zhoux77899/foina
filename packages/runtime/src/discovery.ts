import { execFile } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { lstat, mkdir, mkdtemp, readFile, rename, rm, writeFile } from 'node:fs/promises'
import { homedir, tmpdir } from 'node:os'
import { basename, isAbsolute, join } from 'node:path'
import { promisify } from 'node:util'
import { isRecord, isSecret, protocolVersion, RuntimeError } from './protocol'

const runFile = promisify(execFile)
const isWindows = process.platform === 'win32'
const pipePrefix = '\\\\.\\pipe\\foina-runtime-'
const socketName = 'runtime.sock'
const endpointFile = 'endpoint.json'
const sessionFile = 'sessions.sqlite'

export interface Discovery {
  version: number
  endpoint: string
  token: string
}

function windowsDataDirectory(): string {
  const localAppData = process.env.LOCALAPPDATA ?? ''
  return isAbsolute(localAppData) ? localAppData : join(homedir(), 'AppData', 'Local')
}

export function defaultConfigurationDirectory(): string {
  return join(homedir(), '.foina')
}

export function defaultRuntimeDirectory(): string {
  if (isWindows) return join(windowsDataDirectory(), 'foina')
  if (process.platform === 'darwin') {
    return join(homedir(), 'Library', 'Application Support', 'Foina', 'runtime')
  }
  const xdgData = process.env.XDG_DATA_HOME ?? ''
  const root = isAbsolute(xdgData) ? xdgData : join(homedir(), '.local', 'share')
  return join(root, 'foina', 'runtime')
}

export function legacyRuntimeDirectory(): string | undefined {
  return isWindows ? join(windowsDataDirectory(), 'Foina Runtime') : undefined
}

async function existingPath(path: string) {
  try {
    return await lstat(path)
  } catch (error) {
    if (isRecord(error) && error.code === 'ENOENT') return null
    throw new RuntimeError('storage', { cause: error })
  }
}

export async function existingLegacyRuntimeDirectory(): Promise<string | undefined> {
  const directory = legacyRuntimeDirectory()
  if (!directory || !await existingPath(directory)) return undefined
  await requirePrivateDirectory(directory)
  return directory
}

// Call while holding both ownership locks. Back up the database through SQLite
// so the migration also works if the old process used a journal.
export async function migrateLegacySessions(directory: string, legacyDirectory: string): Promise<void> {
  const destination = join(directory, sessionFile)
  if (await existingPath(destination)) return
  const sourcePath = join(legacyDirectory, sessionFile)
  const sourceInfo = await existingPath(sourcePath)
  if (!sourceInfo) return
  if (!sourceInfo.isFile()) throw new RuntimeError('storage')

  const temporaryPath = join(directory, `${sessionFile}.${randomUUID()}.tmp`)
  try {
    const { backup, DatabaseSync } = await import('node:sqlite')
    const source = new DatabaseSync(sourcePath, { readOnly: true })
    try {
      await backup(source, temporaryPath)
    } finally {
      source.close()
    }
    await rename(temporaryPath, destination)
  } catch (cause) {
    await rm(temporaryPath, { force: true }).catch(() => undefined)
    throw new RuntimeError('storage', { cause })
  }
}

// The directory must have its final DACL at creation, before either process opens a file in it.
const windowsPrivateDirectory = `
$ErrorActionPreference = 'Stop'
$ProgressPreference = 'SilentlyContinue'
$path = $env:FOINA_PRIVATE_DIRECTORY_CHECK_PATH
$sidType = [System.Security.Principal.SecurityIdentifier]
$sid = [System.Security.Principal.WindowsIdentity]::GetCurrent().User
$security = New-Object System.Security.AccessControl.DirectorySecurity
$security.SetOwner($sid)
$security.SetAccessRuleProtection($true, $false)
$rule = New-Object System.Security.AccessControl.FileSystemAccessRule($sid, 'FullControl', 'ContainerInherit,ObjectInherit', 'None', 'Allow')
$security.AddAccessRule($rule)
$directory = [System.IO.Directory]::CreateDirectory($path, $security)
if ($directory.Attributes -band [System.IO.FileAttributes]::ReparsePoint) {
  throw 'Foina Runtime directory must be a real directory.'
}
$actual = $directory.GetAccessControl()
$rules = $actual.GetAccessRules($true, $true, $sidType)
if ($actual.GetOwner($sidType) -ne $sid -or !$actual.AreAccessRulesProtected -or $rules.Count -ne 1 -or
    $rules[0].IdentityReference -ne $sid -or $rules[0].AccessControlType -ne $rule.AccessControlType -or
    $rules[0].FileSystemRights -ne $rule.FileSystemRights -or $rules[0].InheritanceFlags -ne $rule.InheritanceFlags -or
    $rules[0].PropagationFlags -ne $rule.PropagationFlags) {
  throw 'Foina Runtime directory must be private to the current account.'
}
`

export async function requirePrivateDirectory(directory: string): Promise<void> {
  if (!isAbsolute(directory)) throw new RuntimeError('storage')
  try {
    if (isWindows) {
      const systemRoot = process.env.SystemRoot ?? 'C:\\Windows'
      const powershell = join(systemRoot, 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe')
      const command = Buffer.from(windowsPrivateDirectory, 'utf16le').toString('base64')
      await runFile(powershell, ['-NoLogo', '-NoProfile', '-NonInteractive', '-EncodedCommand', command], {
        env: { ...process.env, FOINA_PRIVATE_DIRECTORY_CHECK_PATH: directory },
        timeout: 5_000,
        windowsHide: true,
      })
      return
    }
    await mkdir(directory, { recursive: true, mode: 0o700 })
    const info = await lstat(directory)
    if (!info.isDirectory() || info.uid !== process.getuid?.() || (info.mode & 0o077) !== 0) {
      throw new Error('Foina Runtime directory must be private to the current account')
    }
  } catch (cause) {
    throw new RuntimeError('storage', { cause })
  }
}

export async function reserveEndpoint() {
  if (isWindows) return { endpoint: `${pipePrefix}${randomUUID()}`, dispose: async () => {} }

  // macOS accepts pathname sockets up to 103 bytes. TMPDIR can be much longer than /tmp.
  const preferredTemp = tmpdir()
  const temp = Buffer.byteLength(join(preferredTemp, 'foina-000000', socketName)) <= 103
    ? preferredTemp : '/tmp'
  const directory = await mkdtemp(join(temp, 'foina-'))
  return {
    endpoint: join(directory, socketName),
    dispose: async () => { await rm(directory, { recursive: true, force: true }) },
  }
}

function isEndpoint(value: unknown): value is string {
  if (typeof value !== 'string') return false
  return isWindows
    ? value.startsWith(pipePrefix) && /^[0-9a-f-]{36}$/.test(value.slice(pipePrefix.length))
    : isAbsolute(value) && basename(value) === socketName && Buffer.byteLength(value) <= 103
}

export async function readDiscovery(directory: string): Promise<Discovery> {
  const path = join(directory, endpointFile)
  try {
    const info = await lstat(path)
    if (!info.isFile() || info.size > 4_096 || (!isWindows && (info.mode & 0o077) !== 0)) {
      throw new Error('Invalid Runtime endpoint file')
    }
    const data: unknown = JSON.parse(await readFile(path, 'utf8'))
    if (!isRecord(data) || !isEndpoint(data.endpoint) || !isSecret(data.token)) {
      throw new Error('Invalid Runtime endpoint record')
    }
    if (data.version !== protocolVersion) throw new RuntimeError('incompatible')
    return { version: protocolVersion, endpoint: data.endpoint, token: data.token }
  } catch (cause) {
    if (cause instanceof RuntimeError) throw cause
    throw new RuntimeError('unavailable', { cause })
  }
}

export async function publishDiscovery(directory: string, discovery: Discovery): Promise<void> {
  const path = join(directory, endpointFile)
  const temporaryPath = `${path}.${randomUUID()}.tmp`
  try {
    await writeFile(temporaryPath, `${JSON.stringify(discovery)}\n`, {
      encoding: 'utf8', flag: 'wx', mode: 0o600,
    })
    await rename(temporaryPath, path)
  } catch (cause) {
    await rm(temporaryPath, { force: true }).catch(() => undefined)
    throw new RuntimeError('storage', { cause })
  }
}
