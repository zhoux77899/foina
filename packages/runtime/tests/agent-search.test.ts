import { afterEach, expect, test } from 'bun:test'
import { link, mkdir, mkdtemp, realpath, rename, rm, symlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { prepareAgentTool } from '../src/agent-tools'
import { resolveProjectContext } from '../src/project-context'

const signal = new AbortController().signal
const directories: string[] = []

afterEach(async () => {
  for (const path of directories.splice(0)) await rm(path, { recursive: true, force: true, maxRetries: 5 })
})

async function fixture() {
  const base = await realpath(await mkdtemp(join(tmpdir(), 'foina-search-')))
  directories.push(base)
  const root = join(base, 'project')
  const workspace = join(root, 'work')
  const outside = join(base, 'external')
  const personal = join(base, '.agents')
  const privatePath = join(workspace, 'runtime')
  const write = async (path: string, data: string | Uint8Array = 'marker') => {
    await mkdir(dirname(path), { recursive: true })
    await writeFile(path, data)
  }
  await Promise.all([
    mkdir(workspace, { recursive: true }), mkdir(outside), mkdir(personal),
    write(join(root, '.git', 'HEAD'), 'ref: refs/heads/main\n'),
  ])
  const context = { ...await resolveProjectContext(workspace, [privatePath]), personalReadRoots: [personal] }
  const tool = (name: string, args: Record<string, unknown>) => prepareAgentTool(name, args, workspace, [], context)
  const glob = async (pattern: string, args = {}) => (await tool('glob_files', { pattern, ...args })).execute(signal)
  const search = async (query: string, args = {}) => (await tool('search_files', { query, ...args })).execute(signal)
  return { base, root, workspace, outside, personal, privatePath, write, tool, glob, search }
}

test('matches complete relative paths, including dotfiles, in lexical order', async () => {
  const { root, workspace, write, glob } = await fixture()
  await Promise.all([
    write(join(root, 'sibling.ts')), write(join(workspace, '.dot.ts')), write(join(workspace, 'b.ts')),
    write(join(workspace, 'src', 'a1.tsx')), write(join(workspace, '.hidden', 'a7.ts')),
    write(join(workspace, 'src', 'a2.js')), write(join(workspace, 'src', 'a123.ts')),
    write(join(workspace, '.git', 'internal.ts')), write(join(workspace, 'src', 'a1.tsx.bak')),
  ])
  expect(await glob('*.ts')).toEqual({ text: '.dot.ts\nb.ts' })
  expect(await glob('**/*.{ts,tsx}')).toEqual({ text: '.dot.ts\n.hidden/a7.ts\nb.ts\nsrc/a1.tsx\nsrc/a123.ts' })
  expect(await glob('**/a[0-6].{js,tsx}')).toEqual({ text: 'src/a1.tsx\nsrc/a2.js' })
  expect(await glob('a?.[!t]*', { path: 'src' })).toEqual({ text: 'a2.js' })
  expect(await glob('**/*.ts', { path: root, includeIgnored: true })).toEqual({
    text: 'sibling.ts\nwork/.dot.ts\nwork/.hidden/a7.ts\nwork/b.ts\nwork/src/a123.ts',
  })
  expect(await glob('**', { path: '.git', includeIgnored: true })).toEqual({ text: '' })
})

test('inherits project rules, applies nested exceptions and preserves the legacy literal search', async () => {
  const { root, workspace, write, glob, search } = await fixture()
  await Promise.all([
    write(join(root, '.gitignore'), '/work/generated/\n*.log\n'),
    write(join(workspace, '.gitignore'), 'omit.txt\n'),
    write(join(workspace, 'src', '.gitignore'), '!keep.log\n!omit.txt\n'),
    write(join(workspace, 'src', 'keep.log')), write(join(workspace, 'src', 'drop.log')),
    write(join(workspace, 'src', 'omit.txt')), write(join(workspace, 'omit.txt'), 'legacy.*'),
    write(join(workspace, 'generated', '.gitignore'), '!output.log\n'),
    write(join(workspace, 'generated', 'output.log')),
  ])
  expect(await glob('**/*.{txt,log}')).toEqual({ text: 'src/keep.log\nsrc/omit.txt' })
  expect(await glob('**/*.log', { path: 'src' })).toEqual({ text: 'keep.log' })
  expect(await glob('**/*.log', { path: 'generated' })).toEqual({ text: '' })
  expect(await glob('**/*.log', { includeIgnored: true })).toEqual({ text: 'generated/output.log\nsrc/drop.log\nsrc/keep.log' })
  expect(await search('marker', { glob: '**/*.log' })).toEqual({ text: 'src/keep.log:1: marker' })
  expect(await search('legacy.*')).toEqual({ text: 'omit.txt:1: legacy.*' })
  expect(await search('legacy.*', { mode: 'literal' })).toEqual({ text: '' })
  expect(await search('legacy.*', { includeIgnored: true })).toEqual({ text: 'omit.txt:1: legacy.*' })
})

test('keeps ancestor file rules when a nested exception reopens a directory', async () => {
  const { root, workspace, write, glob, search } = await fixture()
  await Promise.all([
    write(join(root, '.gitignore'), '/work/sub/\n/work/hidden/\n*.secret\n'),
    write(join(workspace, '.gitignore'), '!sub/\n'),
    write(join(workspace, 'sub', 'visible.txt')), write(join(workspace, 'sub', 'private.secret')),
    write(join(workspace, 'hidden', 'other.txt')),
  ])
  expect(await glob('**/*.{txt,secret}')).toEqual({ text: 'sub/visible.txt' })
  expect(await search('marker', { mode: 'literal', path: 'sub' })).toEqual({ text: 'visible.txt:1: marker' })
})

test('reads ignore files beyond the result size limit', async () => {
  const { root, workspace, write, glob } = await fixture()
  await write(join(root, '.gitignore'), '#' + 'x'.repeat(70_000) + '\n*.secret\n')
  await write(join(workspace, 'private.secret'))
  await write(join(workspace, 'visible.txt'))
  expect(await glob('**')).toEqual({ text: 'visible.txt' })
})

test('treats a leading hyphen in a negated glob set as a literal', async () => {
  const { workspace, write, glob } = await fixture()
  await Promise.all(['-', '0', 'a'].map((name) => write(join(workspace, name + '.ts'))))
  expect(await glob('[!-a].ts')).toEqual({ text: '0.ts' })
})

test('uses RE2 on individual logical lines and clips neither Unicode nor CRLF line numbers', async () => {
  const { workspace, write, search } = await fixture()
  await Promise.all([
    write(join(workspace, 'a.ts'), 'first\r\nFOO-123 🦦\rfoo-77 🦦\nend\n'),
    write(join(workspace, 'b.ts'), 'foo-4 🦦'), write(join(workspace, 'b.js'), 'foo-6 🦦'),
    write(join(workspace, 'binary.ts'), Uint8Array.of(0, 0xff)),
  ])
  const query = '^foo-\\d+ 🦦$'
  const filter = { mode: 'regex', glob: '**/*.ts' }
  expect(await search(query, filter)).toEqual({ text: 'a.ts:3: foo-77 🦦\nb.ts:1: foo-4 🦦' })
  expect(await search(query, { ...filter, caseSensitive: false })).toEqual({
    text: 'a.ts:2: FOO-123 🦦\na.ts:3: foo-77 🦦\nb.ts:1: foo-4 🦦',
  })
  expect(await search(query, { glob: '**/*.ts' })).toEqual({ text: '' })
  expect(await search('first\\s+FOO', filter)).toEqual({ text: '' })
})

test('rejects malformed, absolute, traversing and overly complex patterns during preparation', async () => {
  const { tool, outside } = await fixture()
  const failure = { code: 'invalid-arguments' }
  for (const pattern of [
    '', '../**', 'a/{..,b}/c', '/abs', 'C:/etc/*', 'D:\\test', 'a//b', '[bad', '[z-a]', '[]', '[.-0]',
    '{a,}', '{ab}', '{a,b'.repeat(3), '{0,1}'.repeat(6), 'é'.repeat(513),
  ]) {
    await expect(tool('glob_files', { pattern })).rejects.toMatchObject(failure)
    await expect(tool('search_files', { query: 'x', glob: pattern })).rejects.toMatchObject(failure)
  }
  for (const query of ['(', 'x(?=a)', '(abc)\\1', '(abcd){500}', 'é'.repeat(513)]) {
    await expect(tool('search_files', { path: outside, mode: 'regex', query })).rejects.toMatchObject(failure)
  }
  await expect(tool('search_files', { mode: 'js', query: 'x' })).rejects.toMatchObject(failure)
  await expect(tool('glob_files', { pattern: '*', includeIgnored: 1 })).rejects.toMatchObject(failure)
  await expect(tool('glob_files', { pattern: '*', path: '../external' })).rejects.toMatchObject({ code: 'invalid-target' })
  if (process.platform === 'win32') {
    for (const path of ['C:dir', '\\\\server\\dir', '\\root', 'NUL', 'file:stream']) {
      await expect(tool('glob_files', { pattern: '*', path })).rejects.toMatchObject({ code: 'invalid-target' })
    }
  }
})

test('checks scope at execution, excludes private files and does not inherit from an unapproved parent', async () => {
  const { tool, base, outside, personal, privatePath, write, glob, search } = await fixture()
  await Promise.all([
    write(join(base, '.gitignore'), '*.txt\n'), write(join(outside, 'found.txt')),
    write(join(personal, 'skill.txt')), write(join(privatePath, 'secret.txt')),
  ])
  expect((await tool('glob_files', { pattern: '**' })).approvalRequired).toBe(false)
  expect((await tool('glob_files', { pattern: '**', path: privatePath })).approvalRequired).toBe(true)
  expect(await glob('**', { includeIgnored: true })).toEqual({ text: '' })
  expect(await search('marker', { mode: 'regex', includeIgnored: true })).toEqual({ text: '' })
  const personalCall = await tool('glob_files', { path: personal, pattern: '*.txt' })
  expect(personalCall.approvalRequired).toBe(false)
  expect(await personalCall.execute(signal)).toEqual({ text: 'skill.txt' })
  const args = { path: outside, mode: 'regex', query: '^marker$', glob: '*.txt', caseSensitive: false }
  const external = await tool('search_files', args)
  expect(external.approvalRequired).toBe(true)
  expect(external.details).toEqual({ action: 'search_files', external: true, includeIgnored: false, ...args })
  expect(await external.execute(signal)).toEqual({ text: 'found.txt:1: marker' })
  const prepared = await tool('glob_files', { path: outside, pattern: '*.txt' })
  expect(prepared.approvalRequired).toBe(true)
  await write(join(outside, '.gitignore'), '*.txt')
  expect(await prepared.execute(signal)).toEqual({ text: '' })
  await rename(outside, join(base, 'moved'))
  await mkdir(outside)
  await expect(prepared.execute(signal)).rejects.toMatchObject({ code: 'target-changed' })
  await expect(external.execute(signal)).rejects.toMatchObject({ code: 'target-changed' })
})

test('does not traverse linked directories or read hardlinked results and ignore rules', async () => {
  const { workspace, outside, write, glob, search } = await fixture()
  await Promise.all([
    write(join(workspace, 'visible.txt')), write(join(outside, 'secret.txt')), write(join(outside, 'rules'), '*.txt'),
  ])
  await link(join(outside, 'secret.txt'), join(workspace, 'alias.txt'))
  await link(join(outside, 'rules'), join(workspace, '.gitignore'))
  try {
    await symlink(outside, join(workspace, 'escape'), process.platform === 'win32' ? 'junction' : 'dir')
  } catch (error) {
    if (!['EPERM', 'ENOTSUP', 'EACCES'].includes((error as NodeJS.ErrnoException).code ?? '')) throw error
  }
  expect(await glob('**')).toEqual({ text: 'visible.txt' })
  expect(await search('marker', { mode: 'regex' })).toEqual({ text: 'visible.txt:1: marker' })
})

test('reads complete files through 1 MiB and reports output and match limits', async () => {
  const { workspace, write, search } = await fixture()
  const prefix = 'x'.repeat(1024 * 1024 - 7)
  await write(join(workspace, 'large.txt'), prefix + '\nmarker')
  expect(await search('marker')).toEqual({ text: '' })
  expect(await search('^marker$', { mode: 'regex' })).toEqual({ text: 'large.txt:2: marker' })
  expect(await search('x', { mode: 'literal' })).toEqual({ text: '', truncated: true })
  await write(join(workspace, 'large.txt'), prefix + '\nmarker\n')
  expect(await search('marker', { mode: 'literal' })).toEqual({ text: '', truncated: true })
  await write(join(workspace, 'many.txt'), 'marker\n'.repeat(201))
  const matches = await search('marker', { glob: 'many.txt' })
  expect(matches.truncated).toBe(true)
  expect(matches.text.split('\n')).toHaveLength(200)
  expect(matches.text.endsWith('many.txt:200: marker')).toBe(true)
})

test('bounds cumulative content scans and does not read files excluded by the path filter', async () => {
  const { workspace, write, search } = await fixture()
  const megabyte = 'a'.repeat(1024 * 1024)
  await Promise.all(Array.from({ length: 16 }, (_, i) => write(join(workspace, i + '.data'), megabyte)))
  await write(join(workspace, 'last.txt'))
  expect(await search('marker', { mode: 'literal' })).toEqual({ text: '', truncated: true })
  expect(await search('marker', { glob: '*.txt' })).toEqual({ text: 'last.txt:1: marker' })
})

test('limits traversal even when no visited file matches the glob', async () => {
  const { workspace, glob } = await fixture()
  for (let batch = 0; batch < 40; batch++) {
    await Promise.all(Array.from({ length: 50 }, (_, i) => writeFile(join(workspace, String(batch * 50 + i)), '')))
  }
  expect(await glob('*.txt')).toEqual({ text: '' })
  await writeFile(join(workspace, 'extra'), '')
  expect(await glob('*.txt')).toEqual({ text: '', truncated: true })
}, 15_000)

test('cancels traversal before and during a scan', async () => {
  const { workspace, write, tool } = await fixture()
  await write(join(workspace, 'many.txt'), '\n'.repeat(1024 * 1024))
  const files = await tool('glob_files', { pattern: '**' })
  const search = await tool('search_files', { mode: 'regex', query: '^marker$' })
  const controller = new AbortController()
  const pending = search.execute(controller.signal)
  setTimeout(() => controller.abort(new Error('Canceled scan')), 1)
  await expect(pending).rejects.toThrow('Canceled scan')
  await expect(files.execute(controller.signal)).rejects.toThrow('Canceled scan')
})
