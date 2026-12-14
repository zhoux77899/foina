import { afterEach, expect, test } from 'bun:test'
import { link, mkdir, mkdtemp, readFile, realpath, rename, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { discoverAgentSkills, prepareAgentTool } from '../src/agent-tools'
import { loadProjectRules, resolveProjectContext } from '../src/project-context'

const directories: string[] = []
const signal = new AbortController().signal

afterEach(async () => {
  for (const directory of directories.splice(0)) await rm(directory, { recursive: true, force: true })
})

async function fixture() {
  const directory = await realpath(await mkdtemp(join(tmpdir(), 'foina-project-')))
  directories.push(directory)
  const root = join(directory, 'project')
  const outside = join(directory, 'outside')
  const nested = join(root, 'packages')
  const workspace = join(nested, 'app')
  await Promise.all([mkdir(workspace, { recursive: true }), mkdir(join(root, '.git'), { recursive: true }), mkdir(outside)])
  await writeFile(join(root, '.git', 'HEAD'), 'ref: refs/heads/main\n')
  return { directory, root, outside, nested, workspace }
}

test('loads one rule per level from the repository root toward the workspace', async () => {
  const { directory, root, nested, workspace } = await fixture()
  await Promise.all([
    writeFile(join(directory, 'AGENTS.md'), 'Outside the repository.'),
    writeFile(join(root, 'AGENTS.override.md'), 'Root override.'),
    writeFile(join(root, 'AGENTS.md'), 'Root base.'),
    writeFile(join(nested, 'AGENTS.override.md'), Uint8Array.of(0xff)),
    writeFile(join(nested, 'AGENTS.md'), '\n  '),
    writeFile(join(nested, 'CLAUDE.md'), 'Nested fallback.'),
    writeFile(join(workspace, 'AGENTS.md'), 'Workspace rule.'),
  ])

  const context = await resolveProjectContext(workspace, [])
  expect(context.workspacePath).toBe(workspace)
  expect(context.projectRoot).toBe(root)
  expect(await loadProjectRules(context)).toEqual([
    { path: 'AGENTS.override.md', text: 'Root override.' },
    { path: 'packages/CLAUDE.md', text: 'Nested fallback.' },
    { path: 'packages/app/AGENTS.md', text: 'Workspace rule.' },
  ])

  const nearRule = 'é'.repeat(16_380)
  await writeFile(join(workspace, 'AGENTS.md'), nearRule)
  expect(await loadProjectRules(await resolveProjectContext(workspace, []))).toEqual([
    { path: 'packages/app/AGENTS.md', text: nearRule },
  ])
})

test('uses the nearest worktree marker while keeping its metadata path outside tool scope', async () => {
  const { root, nested, workspace, outside } = await fixture()
  const hidden = join(outside, 'metadata.txt')
  await Promise.all([
    writeFile(join(nested, '.git'), `gitdir: ${outside}\n`),
    writeFile(join(root, 'AGENTS.md'), 'Outer repository.'),
    writeFile(join(nested, 'AGENTS.md'), 'Worktree.'),
    writeFile(hidden, 'Outside.'),
  ])
  const context = await resolveProjectContext(workspace, [])
  expect(context.projectRoot).toBe(nested)
  expect(await loadProjectRules(context)).toEqual([{ path: 'AGENTS.md', text: 'Worktree.' }])
  const read = await prepareAgentTool('read_file', { path: hidden }, workspace, [], context)
  expect(read).toMatchObject({ approvalRequired: true, details: { external: true, path: hidden } })
})

test.each(['a malformed worktree marker', 'a Git directory missing HEAD'])('keeps the opened folder as project scope behind %s', async (marker) => {
  const { root, nested, workspace } = await fixture()
  const sibling = join(root, 'sibling.txt')
  const nestedGit = join(nested, '.git')
  await Promise.all([
    marker === 'a malformed worktree marker' ? writeFile(nestedGit, 'Invalid marker.\n') : mkdir(nestedGit),
    writeFile(join(root, 'AGENTS.md'), 'Outer repository.'),
    writeFile(join(workspace, 'AGENTS.md'), 'Opened workspace.'),
    writeFile(sibling, 'Outside the opened workspace.'),
  ])

  const context = await resolveProjectContext(workspace, [])
  expect(context.projectRoot).toBe(workspace)
  expect(await loadProjectRules(context)).toEqual([{ path: 'AGENTS.md', text: 'Opened workspace.' }])
  const read = await prepareAgentTool('read_file', { path: sibling }, workspace, [], context)
  expect(read).toMatchObject({ approvalRequired: true, details: { external: true, path: sibling } })
})

test('keeps the opened folder as cwd, permits native repository tools, and gates external edits and shell', async () => {
  const { root, workspace, outside } = await fixture()
  const local = join(workspace, 'local.txt')
  const sibling = join(root, 'sibling.txt')
  const external = join(outside, 'external.txt')
  await Promise.all([writeFile(local, 'Workspace marker'), writeFile(sibling, 'Root marker'), writeFile(external, 'Outside marker')])
  const context = await resolveProjectContext(workspace, [])
  const tool = (name: string, args: Record<string, unknown>) => prepareAgentTool(name, args, workspace, [], context)
  const read = await tool('read_file', { path: sibling })
  expect(read).toMatchObject({ approvalRequired: false, details: { path: sibling, external: false } })
  expect(await read.execute(signal)).toEqual({ text: 'Root marker' })
  await expect(tool('read_file', { path: '../../sibling.txt' })).rejects.toMatchObject({ code: 'invalid-target' })

  const list = await tool('list_directory', {})
  expect(list).toMatchObject({ approvalRequired: false, details: { path: workspace } })
  expect(await list.execute(signal)).toEqual({ text: 'local.txt' })
  const search = await tool('search_files', { query: 'marker' })
  expect(search.approvalRequired).toBe(false)
  expect(await search.execute(signal)).toEqual({ text: 'local.txt:1: Workspace marker' })

  expect((await tool('read_file', { path: external })).approvalRequired).toBe(true)
  const externalEdit = await tool('edit_file', { path: external, oldText: 'Outside marker', newText: 'After' })
  expect(externalEdit.approvalRequired).toBe(true)
  expect(await readFile(external, 'utf8')).toBe('Outside marker')
  const edit = await tool('edit_file', { path: sibling, oldText: 'Root marker', newText: 'After' })
  expect(edit.approvalRequired).toBe(false)
  await writeFile(sibling, 'Changed in parallel')
  await expect(edit.execute(signal)).rejects.toMatchObject({ code: 'target-changed' })
  expect(await readFile(sibling, 'utf8')).toBe('Changed in parallel')
  const shell = await tool('run_command', { command: 'echo foo' })
  expect(shell).toMatchObject({ approvalRequired: true, details: { path: workspace } })
})

test('personal roots are read-only and automatic tools omit private Runtime paths', async () => {
  const { root, workspace, outside } = await fixture()
  const agentsRoot = join(outside, '.agents')
  const foinaRoot = join(outside, '.foina')
  const runtime = join(root, 'private-runtime')
  const personalRuntime = join(agentsRoot, 'private-runtime')
  const context = {
    ...await resolveProjectContext(workspace, [runtime, personalRuntime]),
    personalReadRoots: [agentsRoot, foinaRoot],
  }
  const tool = (name: string, args: Record<string, unknown>) => prepareAgentTool(name, args, workspace, [], context)

  await Promise.all([mkdir(foinaRoot), mkdir(runtime), mkdir(personalRuntime, { recursive: true })])
  await Promise.all([agentsRoot, foinaRoot, runtime, personalRuntime].map((directory) =>
    writeFile(join(directory, 'example.txt'), 'marker')))
  for (const directory of [agentsRoot, foinaRoot]) {
    const path = join(directory, 'example.txt')
    expect((await tool('read_file', { path })).approvalRequired).toBe(false)
    expect((await tool('edit_file', { path, oldText: 'marker', newText: 'After' })).approvalRequired).toBe(true)
  }
  for (const directory of [runtime, personalRuntime]) {
    expect((await tool('read_file', { path: join(directory, 'example.txt') })).approvalRequired).toBe(true)
    expect((await tool('list_directory', { path: directory })).approvalRequired).toBe(true)
  }
  for (const directory of [root, agentsRoot]) {
    const list = await tool('list_directory', { path: directory })
    expect(list.approvalRequired).toBe(false)
    expect((await list.execute(signal)).text).not.toContain('private-runtime')
    const search = await tool('search_files', { path: directory, query: 'marker' })
    expect(search.approvalRequired).toBe(false)
    expect((await search.execute(signal)).text).not.toContain('private-runtime')
  }

  const alias = join(agentsRoot, 'linked-secret.txt')
  const linked = await link(join(runtime, 'example.txt'), alias).then(() => true, (error: NodeJS.ErrnoException) => {
    if (['EACCES', 'EPERM', 'ENOTSUP'].includes(error.code ?? '')) return false
    throw error
  })
  if (linked) {
    const read = await tool('read_file', { path: alias })
    expect(read.approvalRequired).toBe(false)
    await expect(read.execute(signal)).rejects.toMatchObject({ code: 'invalid-target' })
  }
})

test('workspace replacement invalidates prepared automatic access and missing workspaces load no project context', async () => {
  const { root, workspace } = await fixture()
  const sibling = join(root, 'sibling.txt')
  await writeFile(sibling, 'Stable sibling.')
  const context = await resolveProjectContext(workspace, [])
  const prepared = await prepareAgentTool('read_file', { path: sibling }, workspace, [], context)
  expect(prepared.approvalRequired).toBe(false)
  await rename(workspace, join(root, 'moved'))
  const missingContext = await resolveProjectContext(workspace, [])
  expect(missingContext.hierarchy).toEqual([])
  expect(await loadProjectRules(missingContext)).toEqual([])
  await mkdir(workspace)
  await expect(prepared.execute(signal)).rejects.toMatchObject({ code: 'target-changed' })
})

test('opening a folder inside private Runtime data loads no rules or project skills', async () => {
  const { root, workspace } = await fixture()
  const skill = join(workspace, '.agents', 'skills', 'private-workspace-test')
  await mkdir(skill, { recursive: true })
  await Promise.all([
    writeFile(join(workspace, 'AGENTS.md'), 'Private workspace.'),
    writeFile(join(skill, 'SKILL.md'), '---\nname: private-workspace-test\ndescription: Private skill.\n---\n'),
  ])
  const context = await resolveProjectContext(workspace, [root])
  expect(await loadProjectRules(context)).toEqual([])
  expect((await discoverAgentSkills(context)).some(({ name }) => name === 'private-workspace-test')).toBe(false)
  const read = await prepareAgentTool('read_file', { path: 'AGENTS.md' }, workspace, [], context)
  expect(read.approvalRequired).toBe(true)
})

test('discovers layered skills with precedence and reloads root skills within their actual scope', async () => {
  const { root, workspace, outside } = await fixture()
  const personalRoot = join(outside, '.agents')
  const rootSkills = join(root, '.agents', 'skills')
  const workspaceSkills = join(workspace, '.agents', 'skills')
  const manifest = async (directory: string, name: string, description: string) => {
    const skill = join(directory, name)
    await mkdir(skill, { recursive: true })
    await writeFile(join(skill, 'SKILL.md'), `---\nname: ${name}\ndescription: ${description}\n---\nSkill body.\n`)
  }
  await Promise.all([
    manifest(join(personalRoot, 'skills'), 'shared-test', 'Personal skill.'),
    manifest(rootSkills, 'shared-test', 'Root skill.'),
    manifest(rootSkills, 'root-test', 'Root only skill.'),
    manifest(workspaceSkills, 'shared-test', 'Workspace skill.'),
    manifest(workspaceSkills, 'private-test', 'Private skill.'),
  ])
  const context = {
    ...await resolveProjectContext(workspace, [join(workspaceSkills, 'private-test')]),
    personalAgentsRoot: personalRoot, personalReadRoots: [personalRoot],
  }

  const skills = await discoverAgentSkills(context)
  expect(skills).toEqual([
    { name: 'root-test', description: 'Root only skill.', source: 'project', path: join(rootSkills, 'root-test', 'SKILL.md') },
    { name: 'shared-test', description: 'Workspace skill.', source: 'project', path: join(workspaceSkills, 'shared-test', 'SKILL.md') },
  ])
  const rootSkill = await prepareAgentTool('use_skill', { name: 'root-test' }, workspace, skills, context)
  expect(rootSkill.approvalRequired).toBe(false)
  expect((await rootSkill.execute(signal)).text).toContain('Skill body.')
})
