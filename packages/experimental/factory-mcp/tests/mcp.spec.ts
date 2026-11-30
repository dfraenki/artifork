import { execFile } from 'node:child_process'
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { promisify } from 'node:util'
import { appendLinkMessage } from '@deepseek-ai/dsh-experimental-factory-link'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { buildRegistry, buildTools, capabilityName, goalDescription, RESOURCE_ROOT, resolveApp, scanClones } from '../src/mcp.ts'

const run = promisify(execFile)

const GOAL = '## Milestones\n\n- M1: Engine\n\n- M2: Interface\n\n## Acceptance criteria\n\n- M1: `echo core > core.ts` builds\n\n- M2: `echo ui > ui.ts` builds\n'

let workspace: string
let apps2: string

beforeAll(async () => {
  workspace = await mkdtemp(join(tmpdir(), 'dsh-factory-mcp-'))
  apps2 = join(workspace, 'apps2')
  await mkdir(apps2, { recursive: true })
  await mkdir(join(apps2, 'plain'), { recursive: true })
  await writeFile(join(apps2, 'notes.txt'), 'not a clone\n')
  await hollowFixture('hollow')
  await appFixture('a.b', { root: apps2 })
  await appFixture('a_b', { root: apps2 })
})

afterAll(async () => {
  await rm(workspace, { recursive: true, force: true })
})

async function git(cwd: string, args: string[]): Promise<string> {
  return run('git', args, { cwd }).then(({ stdout }) => stdout.trim())
}

async function appFixture(name: string, options: { withPort?: boolean; project?: string; root?: string } = {}): Promise<string> {
  const root = options.root ?? workspace
  const app = join(root, name)
  await mkdir(app, { recursive: true })
  const record = {
    version: 1, sourceCommit: 'a'.repeat(40), createdAt: '2026-01-01T00:00:00.000Z',
    goalSha256: 'b'.repeat(64), homePath: '.mutation-home',
    ...(options.withPort === true ? { port: 34678 } : {}),
    ...(options.project === undefined ? {} : { project: options.project }),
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

/** A directory with a spawn record but no goal file: the scan skips it. */
async function hollowFixture(name: string): Promise<void> {
  const app = join(apps2, name)
  await mkdir(app, { recursive: true })
  const record = {
    version: 1, sourceCommit: 'a'.repeat(40), createdAt: '2026-01-01T00:00:00.000Z',
    goalSha256: 'b'.repeat(64), homePath: '.mutation-home',
  }
  await writeFile(join(app, 'MUTATION_SPAWN.json'), `${JSON.stringify(record, null, 2)}\n`)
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

describe('scanClones', () => {
  it('scans only clone directories into project facts', async () => {
    await appFixture('piano', { withPort: true, project: 'gadget' })
    await appFixture('tienda', { project: 'gadget' })
    await appFixture('solo')
    const facts = await scanClones(workspace, signal)
    expect(facts.map(fact => fact.name)).toEqual(['piano', 'solo', 'tienda'])
    expect(facts[0]).toMatchObject({ name: 'piano', project: 'gadget', paused: false, port: 34678 })
    expect(facts[1]).toMatchObject({ name: 'solo', project: 'solo' })
    expect(facts[2]).not.toHaveProperty('port')
  })

  it('skips plain directories, stray files, and goal-less records', async () => {
    const facts = await scanClones(apps2, signal)
    expect(facts.map(fact => fact.name)).toEqual(['a_b', 'a.b'])
  })

  it('rethrows scan failures that are not missing directories', async () => {
    const filePath = join(workspace, 'scan-bomb.txt')
    await writeFile(filePath, 'not a directory\n')
    await expect(scanClones(filePath, signal)).rejects.toThrow()
  })
})

describe('capability naming and goal descriptions', () => {
  it('maps unsafe characters and truncates long goals', () => {
    expect(capabilityName('web.cli/v2')).toBe('web_cli_v2')
    expect(goalDescription('short goal')).toBe('short goal')
    expect(goalDescription('g'.repeat(301))).toBe(`${'g'.repeat(300)}\u2026`)
  })
})

describe('factory-scope tools', () => {
  const tools = () => buildTools({ appsDir: workspace }, signal)

  async function tool(name: string) {
    const found = (await tools()).find(candidate => candidate.name === name)
    if (found === undefined) throw new Error(`tool ${name} missing`)
    return found
  }

  it('exposes the management tools, the projects tool, and one capability tool per clone', async () => {
    expect((await tools()).map(candidate => candidate.name)).toEqual([
      'artifork_apps', 'artifork_projects', 'artifork_clone_status', 'artifork_message_clone',
      'artifork_clone_messages', 'artifork_edit_clone_file', 'artifork_pause_clone',
      'clone_piano', 'clone_solo', 'clone_tienda',
    ])
    for (const candidate of await tools()) {
      expect(candidate.inputSchema).toMatchObject({ type: 'object', additionalProperties: false })
    }
    expect((await tool('artifork_message_clone')).inputSchema.required).toEqual(['app', 'text'])
  })

  it('artifork_apps lists every spawned app and reports the empty state', async () => {
    const listing = await (await tool('artifork_apps')).run({}, signal)
    expect(listing).toContain('- piano: M1/2, running, preview port 34678')
    expect(listing).toContain('- tienda: M1/2, running')
    expect(listing).toContain('- solo: M1/2, running')
    const empty = await buildTools({ appsDir: join(workspace, 'missing') }, signal)
    await expect(empty[0].run({}, signal)).resolves.toContain('no spawned applications')
  })

  it('artifork_projects groups the clones by project', async () => {
    const listing = await (await tool('artifork_projects')).run({}, signal)
    expect(listing).toBe('- gadget: 2 clones (piano, tienda)\n- solo: 1 clone (solo)')
    const empty = await buildTools({ appsDir: join(workspace, 'missing') }, signal)
    await expect(empty[1].run({}, signal)).resolves.toContain('no spawned clones yet')
  })

  it('artifork_clone_status reports an app and fails loud on unknown names', async () => {
    const status = await (await tool('artifork_clone_status')).run({ app: 'piano' }, signal)
    expect(status).toContain('piano: M1/2, running, preview port 34678')
    await expect((await tool('artifork_clone_status')).run({ app: 'ghost' }, signal)).rejects.toThrow('no spawned app named')
  })

  it('artifork_message_clone queues and artifork_clone_messages reads with optional clear', async () => {
    const queued = await (await tool('artifork_message_clone')).run({ app: 'piano', text: ' focus M2 ' }, signal)
    expect(queued).toContain('Queued for piano at')
    const unread = await (await tool('artifork_clone_messages')).run({ app: 'piano' }, signal)
    expect(unread).toBe('no messages yet')
    await appendLinkMessage(join(workspace, 'piano'), 'outbox', 'clone', 'M1 green, report follows')
    const kept = await (await tool('artifork_clone_messages')).run({ app: 'piano', clear: true }, signal)
    expect(kept).toContain('clone: M1 green, report follows')
    const cleared = await (await tool('artifork_clone_messages')).run({ app: 'piano', clear: true }, signal)
    expect(cleared).toBe('no messages yet')
    await expect((await tool('artifork_message_clone')).run({ app: 'piano', text: '  ' }, signal)).rejects.toThrow('text must be a non-empty string')
    await expect((await tool('artifork_message_clone')).run({ app: 'piano' }, signal)).rejects.toThrow('text must be a non-empty string')
  })

  it('artifork_edit_clone_file writes and refuses protected roots', async () => {
    const written = await (await tool('artifork_edit_clone_file')).run({ app: 'piano', path: 'src/new.ts', content: 'export {}\n' }, signal)
    expect(written).toContain('Wrote')
    expect(written).toContain('uncommitted')
    await expect((await tool('artifork_edit_clone_file')).run({ app: 'piano', path: '.git/config', content: 'x' }, signal))
      .rejects.toThrow('must not touch .git')
    await expect((await tool('artifork_edit_clone_file')).run({ app: 'piano', path: 'src/x.ts' }, signal))
      .rejects.toThrow('content must be a non-empty string')
  })

  it('artifork_pause_clone writes and clears the flag and validates the flag type', async () => {
    expect(await (await tool('artifork_pause_clone')).run({ app: 'piano', paused: true }, signal)).toContain('now paused')
    expect(await (await tool('artifork_clone_status')).run({ app: 'piano' }, signal)).toContain('piano: M1/2, paused')
    expect(await (await tool('artifork_apps')).run({}, signal)).toContain('piano: M1/2, paused, preview port 34678')
    expect(await (await tool('artifork_pause_clone')).run({ app: 'piano', paused: false }, signal)).toContain('now running')
    const noPort = await (await tool('artifork_clone_status')).run({ app: 'tienda' }, signal)
    expect(noPort).toContain('tienda: M1/2, running')
    expect(noPort).not.toContain('preview port')
    await expect((await tool('artifork_pause_clone')).run({ app: 'piano', paused: 'yes' }, signal)).rejects.toThrow('paused must be a boolean')
  })
})

describe('capability tools', () => {
  const tools = () => buildTools({ appsDir: workspace }, signal)

  async function tool(name: string) {
    const found = (await tools()).find(candidate => candidate.name === name)
    if (found === undefined) throw new Error(`tool ${name} missing`)
    return found
  }

  it('describes each clone tool with its project and goal', async () => {
    const piano = await tool('clone_piano')
    expect(piano.description).toContain('Clone tool for piano (project gadget). Goal: ## Milestones')
    expect(piano.inputSchema.required).toEqual(['message'])
  })

  it('sends a task and returns the clone report that follows it', async () => {
    await appendLinkMessage(join(workspace, 'piano'), 'outbox', 'clone', 'older round report')
    const pending = (await tool('clone_piano')).run({ message: 'focus M2', timeoutMs: 2000 }, signal)
    await new Promise(resolve => setTimeout(resolve, 60))
    await appendLinkMessage(join(workspace, 'piano'), 'outbox', 'clone', 'M2 sliced green')
    await expect(pending).resolves.toBe('[piano reports]\nM2 sliced green')
  })

  it('skips the wait on demand and times out loud otherwise', async () => {
    const queued = await (await tool('clone_tienda')).run({ message: 'focus M1', wait: false }, signal)
    expect(queued).toContain('Queued for tienda at')
    expect(queued).toContain('artifork_clone_messages')
    const timedOut = await (await tool('clone_tienda')).run({ message: 'again', timeoutMs: 1 }, signal)
    expect(timedOut).toContain('no report within 1ms')
    expect(timedOut).toContain('poll artifork_clone_messages')
  })

  it('validates its arguments', async () => {
    await expect((await tool('clone_piano')).run({}, signal)).rejects.toThrow('message must be a non-empty string')
    await expect((await tool('clone_piano')).run({ message: 'x', wait: 'soon' }, signal)).rejects.toThrow('wait must be a boolean')
    await expect((await tool('clone_piano')).run({ message: 'x', timeoutMs: 0 }, signal)).rejects.toThrow('timeoutMs must be a positive number')
    await expect((await tool('clone_piano')).run({ message: 'x', timeoutMs: 'soon' }, signal)).rejects.toThrow('timeoutMs must be a positive number')
  })

  it('refuses capability tool name collisions', async () => {
    await expect(buildTools({ appsDir: apps2 }, signal)).rejects.toThrow('capability tool name collision')
  })
})

describe('single-app scope tools', () => {
  const tools = () => buildTools({ appsDir: workspace, app: 'piano' }, signal)

  async function tool(name: string) {
    const found = (await tools()).find(candidate => candidate.name === name)
    if (found === undefined) throw new Error(`tool ${name} missing`)
    return found
  }

  it('defaults the app argument in the schemas', async () => {
    const message = (await tools()).find(candidate => candidate.name === 'artifork_message_clone')
    expect(message?.inputSchema.required).toEqual(['text'])
    expect((await tool('artifork_clone_status')).inputSchema.required).toEqual([])
  })

  it('runs without the app argument, lists only its own clone, and keeps one capability tool', async () => {
    expect(await (await tool('artifork_clone_status')).run({}, signal)).toContain('piano: M1/2')
    const listing = await (await tool('artifork_apps')).run({}, signal)
    expect(listing).toContain('- piano:')
    expect(listing).not.toContain('tienda')
    const names = (await tools()).map(candidate => candidate.name)
    expect(names).toContain('clone_piano')
    expect(names).not.toContain('clone_tienda')
  })

  it('refuses messages to foreign apps', async () => {
    await expect((await tool('artifork_message_clone')).run({ app: 'tienda', text: 'hi' }, signal)).rejects.toThrow('outside it')
  })
})

describe('project scope tools', () => {
  const tools = () => buildTools({ appsDir: workspace, project: 'gadget' }, signal)

  async function tool(name: string) {
    const found = (await tools()).find(candidate => candidate.name === name)
    if (found === undefined) throw new Error(`tool ${name} missing`)
    return found
  }

  it('exposes only the project clones and lists only them', async () => {
    const names = (await tools()).map(candidate => candidate.name)
    expect(names).toContain('clone_piano')
    expect(names).toContain('clone_tienda')
    expect(names).not.toContain('clone_solo')
    const listing = await (await tool('artifork_apps')).run({}, signal)
    expect(listing).not.toContain('solo')
    expect(await (await tool('artifork_clone_status')).run({ app: 'piano' }, signal)).toContain('piano: M1/2')
    expect(await (await tool('artifork_projects')).run({}, signal)).toBe('- gadget: 2 clones (piano, tienda)')
  })

  it('refuses management calls and resources outside the project', async () => {
    await expect((await tool('artifork_message_clone')).run({ app: 'solo', text: 'hi' }, signal)).rejects.toThrow('outside it')
    await expect((await tool('artifork_clone_status')).run({ app: 'solo' }, signal)).rejects.toThrow('outside it')
    const registry = buildRegistry({ appsDir: workspace, project: 'gadget' }, { name: 'artifork', version: 'test' })
    await expect(registry.readResource(`${RESOURCE_ROOT}/solo/goal`, signal)).rejects.toThrow('outside it')
    const uris = (await registry.resources(signal)).map(resource => resource.uri)
    expect(uris).not.toContain(`${RESOURCE_ROOT}/solo/goal`)
    expect(uris).toContain(`${RESOURCE_ROOT}/piano/goal`)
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
      `${RESOURCE_ROOT}/solo/goal`,
      `${RESOURCE_ROOT}/solo/status`,
      `${RESOURCE_ROOT}/solo/thread`,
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
