import { execFile } from 'node:child_process'
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { promisify } from 'node:util'
import { GOAL_FILE_NAME, SPAWN_RECORD_NAME } from '@artifork/experimental-factory'
import { PUBLISH_RECORD_NAME } from '@artifork/experimental-factory-catalog'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { previewHref, projectsView } from '../src/projects.ts'

const run = promisify(execFile)

const GOAL = '## Milestones\n\n- M1: Engine\n\n- M2: Interface\n\n## Acceptance criteria\n\n- M1: `echo core > core.ts` builds\n\n- M2: `echo ui > ui.ts` builds\n'

let workspace: string

beforeAll(async () => {
  workspace = await mkdtemp(join(tmpdir(), 'artifork-factory-projects-'))
})

afterAll(async () => {
  await rm(workspace, { recursive: true, force: true })
})

async function git(cwd: string, args: string[]): Promise<string> {
  return run('git', args, { cwd }).then(({ stdout }) => stdout.trim())
}

interface RecordSeed {
  readonly project?: string
  readonly port?: number
}

/** Create a spawned-app fixture with the goal committed as the spawn baseline. */
async function appFixture(root: string, name: string, seed: RecordSeed = {}): Promise<string> {
  const app = join(root, name)
  await mkdir(app, { recursive: true })
  const record = {
    version: 1,
    sourceCommit: 'a'.repeat(40),
    createdAt: '2026-01-01T00:00:00.000Z',
    goalSha256: 'b'.repeat(64),
    homePath: '.mutation-home',
    ...(seed.port === undefined ? {} : { port: seed.port }),
    ...(seed.project === undefined ? {} : { project: seed.project }),
  }
  await writeFile(join(app, SPAWN_RECORD_NAME), `${JSON.stringify(record, null, 2)}\n`)
  await writeFile(join(app, GOAL_FILE_NAME), GOAL)
  await git(app, ['init'])
  await git(app, ['config', 'user.name', 'Fixture'])
  await git(app, ['config', 'user.email', 'fixture@example.test'])
  await git(app, ['add', '-A'])
  await git(app, ['commit', '-m', 'Spawn mutation baseline'])
  return app
}

/** Drive the fixture to a completed run: green commit for the last milestone, clean tree. */
async function completeApp(app: string): Promise<void> {
  await writeFile(join(app, 'ui.ts'), 'ui\n')
  await git(app, ['add', '-A'])
  await git(app, ['commit', '-m', 'Mutation: M2 Interface'])
}

describe('previewHref', () => {
  it('swaps the port onto the web server origin and refuses unparseable origins', () => {
    expect(previewHref('http://localhost:8080/', 34567)).toBe('http://localhost:34567')
    expect(previewHref(undefined, 34567)).toBeUndefined()
    expect(previewHref('::::', 34567)).toBeUndefined()
  })
})

describe('projectsView', () => {
  it('returns an empty view for a missing apps directory', async () => {
    const view = await projectsView(join(workspace, 'missing'))
    expect(view.projects).toEqual([])
    expect(view.skipped).toEqual([])
  })

  it('groups tools by their spawn-record project and sorts projects and tools by name', async () => {
    await appFixture(workspace, 'tool-b', { project: 'suite' })
    await appFixture(workspace, 'tool-a', { project: 'suite' })
    await appFixture(workspace, 'lone-tool')
    const view = await projectsView(workspace)
    expect(view.projects.map(project => project.name)).toEqual(['lone-tool', 'suite'])
    const suite = view.projects.find(project => project.name === 'suite')
    expect(suite?.tools.map(tool => tool.name)).toEqual(['tool-a', 'tool-b'])
    const lone = view.projects.find(project => project.name === 'lone-tool')
    expect(lone?.tools.map(tool => tool.name)).toEqual(['lone-tool'])
  })

  it('carries status, publish, and the preview link with the spawn port', async () => {
    const app = await appFixture(workspace, 'featured-tool', { port: 34567 })
    await completeApp(app)
    await writeFile(join(app, PUBLISH_RECORD_NAME), `${JSON.stringify({
      version: 1,
      app: 'featured-tool',
      decision: 'catalog-only',
      target: 'catalog-only',
      surface: 'headless',
      commit: 'c'.repeat(40),
      createdAt: '2026-01-02T00:00:00.000Z',
    }, null, 2)}\n`)
    await git(app, ['add', '-A'])
    await git(app, ['commit', '-m', 'Publish: catalog-only (catalog-only)'])
    const view = await projectsView(workspace, 'http://localhost:8080')
    const tool = view.projects.flatMap(project => project.tools).find(candidate => candidate.name === 'featured-tool')
    expect(tool).toMatchObject({
      project: 'featured-tool',
      status: 'complete',
      previewPort: 34567,
      previewHref: 'http://localhost:34567',
      publish: { decision: 'catalog-only', target: 'catalog-only' },
    })
  })

  it('omits the preview link when the spawn record carries no port or the origin is unknown', async () => {
    await appFixture(workspace, 'quiet-tool', { port: 34568 })
    const withoutOrigin = await projectsView(workspace)
    const tool = withoutOrigin.projects.flatMap(project => project.tools).find(candidate => candidate.name === 'quiet-tool')
    expect(tool?.previewPort).toBe(34568)
    expect(tool?.previewHref).toBeUndefined()
    const withoutPort = await projectsView(join(workspace), undefined)
    expect(withoutPort.projects.flatMap(project => project.tools).find(candidate => candidate.name === 'quiet-tool')?.previewPort).toBe(34568)
    await appFixture(workspace, 'portless-tool')
    const view = await projectsView(workspace, 'http://localhost:8080')
    const portless = view.projects.flatMap(project => project.tools).find(candidate => candidate.name === 'portless-tool')
    expect(portless?.previewPort).toBeUndefined()
    expect(portless?.previewHref).toBeUndefined()
  })

  it('reports unreadable app directories as skipped', async () => {
    const broken = join(workspace, 'broken-tool')
    await mkdir(broken, { recursive: true })
    await writeFile(join(broken, SPAWN_RECORD_NAME), '{}\n')
    const view = await projectsView(workspace)
    expect(view.skipped.map(item => item.name)).toContain('broken-tool')
  })
})
