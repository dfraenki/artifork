import { execFile } from 'node:child_process'
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { promisify } from 'node:util'
import { appendLinkMessage } from '@deepseek-ai/dsh-experimental-factory-link'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { buildRegistry, buildTools, RESOURCE_ROOT, resolveApp } from '../src/mcp.ts'

const run = promisify(execFile)

const GOAL = '## Milestones\n\n- M1: Engine\n\n- M2: Interface\n\n## Acceptance criteria\n\n- M1: `echo core > core.ts` builds\n\n- M2: `echo ui > ui.ts` builds\n'

let workspace: string

beforeAll(async () => {
  workspace = await mkdtemp(join(tmpdir(), 'dsh-factory-mcp-'))
})

afterAll(async () => {
  await rm(workspace, { recursive: true, force: true })
})

async function git(cwd: string, args: string[]): Promise<string> {
  return run('git', args, { cwd }).then(({ stdout }) => stdout.trim())
}

async function appFixture(name: string, withPort = false): Promise<string> {
  const app = join(workspace, name)
  await mkdir(app, { recursive: true })
  const record = {
    version: 1, sourceCommit: 'a'.repeat(40), createdAt: '2026-01-01T00:00:00.000Z',
    goalSha256: 'b'.repeat(64), homePath: '.mutation-home',
    ...(withPort ? { port: 34678 } : {}),
  }
  await writeFile(join(app, 'MUTATION_SPAWN.json'), `${JSON.stringify(record, null, 2)}\n`)
  await writeFile(join(app, 'MUTATION_GOAL.md'), GOAL)
  await git(app, ['init'])
  await git(app, ['config', 'user.name', 'Fixture'])
  await git(app, ['config', 'user.email', 'fixture@example.test'])
  await git(app, ['add', '-A'])
  await git(app, ['commit', '-m', 'Spawn mutation baseline'])
  return app
}

const signal = new AbortController().signal

describe('resolveApp', () => {
  it('resolves the pinned app in single-app scope and refuses foreign names', () => {
    const scoped = { appsDir: workspace, app: 'piano' }
    expect(resolveApp(scoped, {})).toBe('piano')
    expect(resolveApp(scoped, { app: 'piano' })).toBe('piano')
    expect(() => resolveApp(scoped, { app: 'tienda' })).toThrow('outside it')
    expect(() => resolveApp({ appsDir: workspace }, {})).toThrow('app must be a string')
    expect(() => resolveApp({ appsDir: workspace }, { app: '../x' })).toThrow('not a safe spawned-application name')
  })
})

describe('factory-scope tools', () => {
  const tools = () => buildTools({ appsDir: workspace })

  function tool(name: string): ReturnType<typeof buildTools>[number] {
    const found = tools().find(candidate => candidate.name === name)
    if (found === undefined) throw new Error(`tool ${name} missing`)
    return found
  }

  it('exposes the six factory tools with object schemas', () => {
    expect(tools().map(candidate => candidate.name)).toEqual([
      'artifork_apps', 'artifork_clone_status', 'artifork_message_clone',
      'artifork_clone_messages', 'artifork_edit_clone_file', 'artifork_pause_clone',
    ])
    for (const candidate of tools()) {
      expect(candidate.inputSchema).toMatchObject({ type: 'object', additionalProperties: false })
    }
    expect(tool('artifork_message_clone').inputSchema.required).toEqual(['app', 'text'])
  })

  it('artifork_apps lists every spawned app and reports the empty state', async () => {
    await appFixture('piano', true)
    await appFixture('tienda', false)
    const listing = await tool('artifork_apps').run({}, signal)
    expect(listing).toContain('- piano: M1/2, running, preview port 34678')
    expect(listing).toContain('- tienda: M1/2, running')
    const empty = buildTools({ appsDir: join(workspace, 'missing') })
    await expect(empty[0].run({}, signal)).resolves.toContain('no spawned applications')
  })

  it('artifork_clone_status reports an app and fails loud on unknown names', async () => {
    const status = await tool('artifork_clone_status').run({ app: 'piano' }, signal)
    expect(status).toContain('piano: M1/2, running, preview port 34678')
    await expect(tool('artifork_clone_status').run({ app: 'ghost' }, signal)).rejects.toThrow('no spawned app named')
  })

  it('artifork_message_clone queues and artifork_clone_messages reads with optional clear', async () => {
    const queued = await tool('artifork_message_clone').run({ app: 'piano', text: ' focus M2 ' }, signal)
    expect(queued).toContain('Queued for piano at')
    const unread = await tool('artifork_clone_messages').run({ app: 'piano' }, signal)
    expect(unread).toBe('no messages yet')
    await appendLinkMessage(join(workspace, 'piano'), 'outbox', 'clone', 'M1 green, report follows')
    const kept = await tool('artifork_clone_messages').run({ app: 'piano', clear: true }, signal)
    expect(kept).toContain('clone: M1 green, report follows')
    const cleared = await tool('artifork_clone_messages').run({ app: 'piano', clear: true }, signal)
    expect(cleared).toBe('no messages yet')
    await expect(tool('artifork_message_clone').run({ app: 'piano', text: '  ' }, signal)).rejects.toThrow('text must be a non-empty string')
    await expect(tool('artifork_message_clone').run({ app: 'piano' }, signal)).rejects.toThrow('text must be a non-empty string')
  })

  it('artifork_edit_clone_file writes and refuses protected roots', async () => {
    const written = await tool('artifork_edit_clone_file').run({ app: 'piano', path: 'src/new.ts', content: 'export {}\n' }, signal)
    expect(written).toContain('Wrote')
    expect(written).toContain('uncommitted')
    await expect(tool('artifork_edit_clone_file').run({ app: 'piano', path: '.git/config', content: 'x' }, signal))
      .rejects.toThrow('must not touch .git')
    await expect(tool('artifork_edit_clone_file').run({ app: 'piano', path: 'src/x.ts' }, signal))
      .rejects.toThrow('content must be a non-empty string')
  })

  it('artifork_pause_clone writes and clears the flag and validates the flag type', async () => {
    expect(await tool('artifork_pause_clone').run({ app: 'piano', paused: true }, signal)).toContain('now paused')
    expect(await tool('artifork_clone_status').run({ app: 'piano' }, signal)).toContain('piano: M1/2, paused')
    expect(await tool('artifork_apps').run({}, signal)).toContain('piano: M1/2, paused, preview port 34678')
    expect(await tool('artifork_pause_clone').run({ app: 'piano', paused: false }, signal)).toContain('now running')
    const noPort = await tool('artifork_clone_status').run({ app: 'tienda' }, signal)
    expect(noPort).toContain('tienda: M1/2, running')
    expect(noPort).not.toContain('preview port')
    await expect(tool('artifork_pause_clone').run({ app: 'piano', paused: 'yes' }, signal)).rejects.toThrow('paused must be a boolean')
  })
})

describe('single-app scope tools', () => {
  const tools = () => buildTools({ appsDir: workspace, app: 'piano' })

  function tool(name: string): ReturnType<typeof buildTools>[number] {
    const found = tools().find(candidate => candidate.name === name)
    if (found === undefined) throw new Error(`tool ${name} missing`)
    return found
  }

  it('defaults the app argument and keeps the same tool names', () => {
    expect(tool('artifork_message_clone').inputSchema.required).toEqual(['text'])
    expect(tool('artifork_clone_status').inputSchema.required).toEqual([])
  })

  it('runs without the app argument and still reports the name', async () => {
    expect(await tool('artifork_clone_status').run({}, signal)).toContain('piano: M1/2')
    expect(await tool('artifork_apps').run({}, signal)).toContain('- piano:')
  })

  it('refuses messages to foreign apps', async () => {
    await expect(tool('artifork_message_clone').run({ app: 'tienda', text: 'hi' }, signal)).rejects.toThrow('outside it')
  })
})

describe('resources', () => {
  it('lists goal, thread, and status for every spawned app', async () => {
    const registry = buildRegistry({ appsDir: workspace }, { name: 'artifork', version: 'test' })
    const resources = await registry.resources(signal)
    expect(resources.map(resource => resource.uri).sort()).toEqual([
      `${RESOURCE_ROOT}/piano/goal`,
      `${RESOURCE_ROOT}/piano/status`,
      `${RESOURCE_ROOT}/piano/thread`,
      `${RESOURCE_ROOT}/tienda/goal`,
      `${RESOURCE_ROOT}/tienda/status`,
      `${RESOURCE_ROOT}/tienda/thread`,
    ].sort())
  })

  it('reads goal, thread, and status documents', async () => {
    await appendLinkMessage(join(workspace, 'piano'), 'outbox', 'clone', 'M1 green')
    const registry = buildRegistry({ appsDir: workspace }, { name: 'artifork', version: 'test' })
    const goal = await registry.readResource(`${RESOURCE_ROOT}/piano/goal`, signal)
    expect(goal.mimeType).toBe('text/markdown')
    expect(goal.text).toContain('M2: Interface')
    const thread = await registry.readResource(`${RESOURCE_ROOT}/piano/thread`, signal)
    expect(thread.text).toContain('clone: M1 green')
    const status = await registry.readResource(`${RESOURCE_ROOT}/piano/status`, signal)
    const parsed = JSON.parse(status.text) as Record<string, unknown>
    expect(parsed).toMatchObject({ app: 'piano', milestone: 1, milestonesTotal: 2, paused: false, previewPort: 34678 })
    const noPort = JSON.parse(await registry.readResource(`${RESOURCE_ROOT}/tienda/status`, signal).then(doc => doc.text)) as Record<string, unknown>
    expect(noPort).toMatchObject({ app: 'tienda', paused: false })
    expect(noPort).not.toHaveProperty('previewPort')
  })

  it('fails loud on unknown URIs, unknown apps, and foreign scopes', async () => {
    const registry = buildRegistry({ appsDir: workspace }, { name: 'artifork', version: 'test' })
    await expect(registry.readResource('artifork://other/x', signal)).rejects.toThrow('unknown resource URI')
    await expect(registry.readResource(`${RESOURCE_ROOT}/ghost/goal`, signal)).rejects.toThrow('no spawned app named')
    const scoped = buildRegistry({ appsDir: workspace, app: 'piano' }, { name: 'artifork', version: 'test' })
    await expect(scoped.readResource(`${RESOURCE_ROOT}/tienda/goal`, signal)).rejects.toThrow('outside it')
  })
})
