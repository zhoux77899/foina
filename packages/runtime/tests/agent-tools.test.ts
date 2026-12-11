import { afterEach, expect, test } from 'bun:test'
import { link, mkdir, mkdtemp, readFile, realpath, rename, rm, symlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'
import { discoverAgentSkills, prepareAgentTool, type AgentToolName } from '../src/agent-tools'
import { resolveProjectContext } from '../src/project-context'

const directories: string[] = []
const signal = new AbortController().signal

afterEach(async () => {
  for (const directory of directories.splice(0)) await rm(directory, { recursive: true, force: true })
})

async function fixture() {
  const base = await realpath(await mkdtemp(join(tmpdir(), 'foina-tools-')))
  directories.push(base)
  const workspace = join(base, 'workspace')
  const outside = join(base, 'outside')
  await Promise.all([mkdir(workspace), mkdir(outside)])
  const tool = (name: AgentToolName, args: Record<string, unknown>) => prepareAgentTool(name, args, workspace, [])
  return { workspace, outside, tool }
}

async function canCreateDirectoryLink(): Promise<boolean> {
  const directory = await realpath(await mkdtemp(join(tmpdir(), 'foina-link-test-')))
  try {
    const target = join(directory, 'target')
    await mkdir(target)
    await symlink(target, join(directory, 'link'), process.platform === 'win32' ? 'junction' : 'dir')
    return true
  } catch (error) {
    if (['EACCES', 'EPERM', 'ENOTSUP'].includes((error as NodeJS.ErrnoException).code ?? '')) return false
    throw error
  } finally {
    await rm(directory, { recursive: true, force: true })
  }
}

const directoryLinksAvailable = await canCreateDirectoryLink()

test('prepares a read without parsing its contents, then reads only the approved regular target', async () => {
  const { workspace, outside, tool } = await fixture()
  const readme = join(workspace, 'README.md')
  const binary = join(workspace, 'binary.txt')
  const external = join(outside, 'external.txt')
  await Promise.all([
    writeFile(readme, 'One\r\nTwo\r\nThree\r\n'),
    writeFile(binary, Uint8Array.of(0xc0, 0x80)),
    writeFile(external, 'External marker'),
  ])

  const read = await tool('read_file', { path: 'README.md', startLine: 2, endLine: 2 })
  expect(read.details).toEqual({ action: 'read_file', path: readme, external: false, startLine: 2, endLine: 2 })
  expect(await read.execute(signal)).toEqual({ text: 'Two\r\n' })
  const badEncoding = await tool('read_file', { path: 'binary.txt' })
  await expect(badEncoding.execute(signal)).rejects.toMatchObject({ code: 'invalid-text' })
  const missing = await tool('read_file', { path: 'missing.md' })
  await expect(missing.execute(signal)).rejects.toMatchObject({ code: 'not-found' })
  await expect(tool('read_file', { path: '../outside/external.txt' })).rejects.toMatchObject({ code: 'invalid-target' })

  const allowedExternal = await tool('read_file', { path: external })
  expect(allowedExternal.details).toMatchObject({ path: external, external: true })
  expect(await allowedExternal.execute(signal)).toEqual({ text: 'External marker' })

  await rename(readme, join(workspace, 'previous.md'))
  await writeFile(readme, 'Replacement')
  await expect(read.execute(signal)).rejects.toMatchObject({ code: 'target-changed' })
})

test('reads an early line from a file larger than the bounded scan', async () => {
  const { workspace, tool } = await fixture()
  await writeFile(join(workspace, 'large.txt'), `First\nSecond 🦦\n${'Long line.\n'.repeat(110_000)}`)
  const whole = await tool('read_file', { path: 'large.txt' })
  await expect(whole.execute(signal)).rejects.toMatchObject({ code: 'file-too-large' })
  const prefix = await tool('read_file', { path: 'large.txt', startLine: 2, endLine: 2 })
  expect(await prefix.execute(signal)).toEqual({ text: 'Second 🦦\n' })
  const distant = await tool('read_file', { path: 'large.txt', startLine: 109_000 })
  await expect(distant.execute(signal)).rejects.toMatchObject({ code: 'file-too-large' })
})

test('lists immediate directory entries and searches text by line', async () => {
  const { workspace, tool } = await fixture()
  const subdirectory = join(workspace, 'source')
  await mkdir(subdirectory)
  await writeFile(join(subdirectory, 'example.txt'), 'First\nWORKSPACE marker\nLast\n')
  const list = await tool('list_directory', {})
  expect(await list.execute(signal)).toEqual({ text: 'source/' })
  const search = await tool('search_files', { query: 'workspace marker', caseSensitive: false })
  expect(await search.execute(signal)).toEqual({ text: 'source/example.txt:2: WORKSPACE marker' })
})

test('recursive search skips hardlinked files even when the approved directory is external', async () => {
  const { workspace, outside, tool } = await fixture()
  const sample = join(workspace, 'workspace.txt')
  const alias = join(outside, 'alias.txt')
  await writeFile(sample, 'Recognizable shared content')
  await link(sample, alias)
  const search = await tool('search_files', { path: outside, query: 'shared content' })
  expect(search.details).toMatchObject({ external: true })
  expect(await search.execute(signal)).toEqual({ text: '' })
  const directRead = await tool('read_file', { path: alias })
  expect(await directRead.execute(signal)).toEqual({ text: 'Recognizable shared content' })
})

test.skipIf(!directoryLinksAvailable)('directory and search tools do not traverse a link to another directory', async () => {
  const { workspace, outside, tool } = await fixture()
  const subdirectory = join(workspace, 'source')
  await mkdir(subdirectory)
  await Promise.all([
    writeFile(join(subdirectory, 'example.txt'), 'First\nWORKSPACE marker\nLast\n'),
    writeFile(join(outside, 'external.txt'), 'WORKSPACE marker from outside\n'),
    symlink(outside, join(workspace, 'escape'), process.platform === 'win32' ? 'junction' : 'dir'),
  ])
  await expect(tool('read_file', { path: 'escape/external.txt' })).rejects.toMatchObject({ code: 'invalid-target' })
  const list = await tool('list_directory', {})
  expect(await list.execute(signal)).toEqual({ text: 'escape (link)\nsource/' })
  const search = await tool('search_files', { query: 'workspace marker', caseSensitive: false })
  expect(await search.execute(signal)).toEqual({ text: 'source/example.txt:2: WORKSPACE marker' })
})

test('shows the proposed diff without writing and verifies the old content before replacing it', async () => {
  const { workspace, tool } = await fixture()
  const path = join(workspace, 'example.txt')
  await writeFile(path, 'Before\r\n')
  const edit = await tool('edit_file', { path: 'example.txt', oldText: 'Before\r\n', newText: 'After\r\n' })
  expect(edit.details).toMatchObject({ action: 'edit_file', mode: 'update', path, external: false })
  if (edit.details.action !== 'edit_file') throw new Error('Expected an edit')
  expect(edit.details.diff).toContain('-Before\n\\ CRLF line ending\n+After\n\\ CRLF line ending')
  expect(await readFile(path, 'utf8')).toBe('Before\r\n')
  await writeFile(path, 'Concurrent change\r\n')
  await expect(edit.execute(signal)).rejects.toMatchObject({ code: 'target-changed' })
  expect(await readFile(path, 'utf8')).toBe('Concurrent change\r\n')

  const update = await tool('edit_file', { path, oldText: 'Concurrent change\r\n', newText: 'After\r\n' })
  expect(await update.execute(signal)).toEqual({ text: 'File updated.' })
  expect(await readFile(path, 'utf8')).toBe('After\r\n')
  const newline = await tool('edit_file', { path, oldText: 'After\r\n', newText: 'After\n' })
  expect(newline.details).toMatchObject({ diff: expect.stringContaining('-After\n\\ CRLF line ending\n+After') })
  const create = await tool('edit_file', { path: 'new.txt', oldText: null, newText: 'New text\n' })
  expect(create.details).toMatchObject({ action: 'edit_file', mode: 'create' })
  await expect(readFile(join(workspace, 'new.txt'))).rejects.toMatchObject({ code: 'ENOENT' })
  expect(await create.execute(signal)).toEqual({ text: 'File created.' })
  expect(await readFile(join(workspace, 'new.txt'), 'utf8')).toBe('New text\n')
})

test('preserves command quoting, starts on execution, and reports a nonzero exit', async () => {
  const { workspace, tool } = await fixture()
  const windows = process.platform === 'win32'
  const command = windows
    ? "param()\n[System.IO.File]::WriteAllText((Join-Path $PWD 'marker.txt'), 'A & B'); Write-Output 'A & B'; exit 7"
    : "printf '%s' 'A & B' > marker.txt; printf '%s' 'A & B'; exit 7"
  const prepared = await tool('run_command', { command })
  expect(prepared.details).toEqual({ action: 'run_command', command, path: workspace, external: false, shell: windows ? 'powershell' : 'sh' })
  const marker = join(workspace, 'marker.txt')
  await expect(readFile(marker)).rejects.toMatchObject({ code: 'ENOENT' })
  const canceled = new AbortController()
  canceled.abort(new Error('Canceled fixture'))
  await expect(prepared.execute(canceled.signal)).rejects.toThrow('Canceled fixture')
  await expect(readFile(marker)).rejects.toMatchObject({ code: 'ENOENT' })
  const output = await prepared.execute(signal)
  expect(output.exitCode).toBe(7)
  expect(output.text.trim()).toBe('A & B')
  expect(await readFile(marker, 'utf8')).toBe('A & B')
}, 15_000)

test('stops a running command on cancellation', async () => {
  const { workspace, tool } = await fixture()
  const command = process.platform === 'win32'
    ? "[System.IO.File]::WriteAllText((Join-Path $PWD 'started.txt'), 'ready'); Start-Sleep -Seconds 3; [System.IO.File]::WriteAllText((Join-Path $PWD 'late.txt'), 'late')"
    : "printf ready > started.txt; sleep 3; printf late > late.txt"
  const prepared = await tool('run_command', { command })
  const controller = new AbortController()
  const execution = prepared.execute(controller.signal)
  // Register the rejection before polling in case the command fails to start.
  void execution.catch(() => undefined)
  const deadline = Date.now() + 5000
  let started = false
  try {
    while (!started && Date.now() < deadline) {
      started = await readFile(join(workspace, 'started.txt'), 'utf8').then((contents) => contents === 'ready', () => false)
      if (!started) await delay(25)
    }
    expect(started).toBe(true)
  } finally {
    controller.abort(new Error('Canceled running command'))
  }
  await expect(execution).rejects.toThrow('Canceled running command')
  await delay(3100)
  await expect(readFile(join(workspace, 'late.txt'))).rejects.toMatchObject({ code: 'ENOENT' })
}, 15_000)

test('discovers project skill metadata and loads its instructions without running a script', async () => {
  const { workspace, outside } = await fixture()
  const name = 'foina-tool-test-skill'
  const directory = join(workspace, '.agents', 'skills', name)
  await mkdir(directory, { recursive: true })
  const path = join(directory, 'SKILL.md')
  const text = `---\nname: ${name}\ndescription: >-\n  Help with the fixture\n  workflow.\n---\nRun the script example.ps1.\n`
  await writeFile(path, text)
  const context = await resolveProjectContext(workspace, [])
  const catalog = await discoverAgentSkills(context)
  expect(catalog.find((skill) => skill.name === name)).toEqual({
    name, description: 'Help with the fixture workflow.', path, source: 'project',
  })
  const prepared = await prepareAgentTool('use_skill', { name }, workspace, catalog)
  expect(await prepared.execute(signal)).toEqual({ text })
  const foreign = join(outside, 'SKILL.md')
  await writeFile(foreign, text)
  await expect(prepareAgentTool('use_skill', { name }, workspace, [
    { name, description: 'Injected path', path: foreign, source: 'project' },
  ])).rejects.toMatchObject({ code: 'unknown-skill' })
})

test.skipIf(!directoryLinksAvailable)('does not load skills from a link replacing the workspace', async () => {
  const { workspace, outside } = await fixture()
  const name = 'foina-replacement-skill'
  const directory = join(outside, '.agents', 'skills', name)
  await mkdir(directory, { recursive: true })
  await writeFile(join(directory, 'SKILL.md'), `---\nname: ${name}\ndescription: An outside skill.\n---\n`)
  const context = await resolveProjectContext(workspace, [])
  await rename(workspace, join(outside, 'original-workspace'))
  await symlink(outside, workspace, process.platform === 'win32' ? 'junction' : 'dir')
  const catalog = await discoverAgentSkills(context)
  expect(catalog.find((skill) => skill.name === name)).toBeUndefined()
})
