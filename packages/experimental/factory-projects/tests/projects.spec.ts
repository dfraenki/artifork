import { execFile } from 'node:child_process'
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { promisify } from 'node:util'
import { GOAL_FILE_NAME, LOOP_STATE_NAME, MUTATION_HOME_NAME, SPAWN_RECORD_NAME } from '@artifork/experimental-factory'
import { PUBLISH_RECORD_NAME } from '@artifork/experimental-factory-catalog'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { previewHref, projectsView, readCloneSkills } from '../src/projects.ts'
import { SKILL_PROPOSALS_DIR_NAME } from '../src/skills.ts'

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

  it('reads the clone\'s birth skills from its own .agents/skills directory', async () => {
    const app = await appFixture(workspace, 'skilled-tool')
    await mkdir(join(app, '.agents', 'skills', 'vitest-lane'), { recursive: true })
    await writeFile(join(app, '.agents', 'skills', 'vitest-lane', 'SKILL.md'), '---\nname: vitest-lane\n---\n')
    await mkdir(join(app, '.agents', 'skills', '.hidden'), { recursive: true })
    await mkdir(join(app, '.agents', 'skills', 'git-discipline'), { recursive: true })
    await writeFile(join(app, '.agents', 'skills', 'git-discipline', 'SKILL.md'), '---\nname: git-discipline\n---\n')
    const view = await projectsView(workspace)
    const tool = view.projects.flatMap(project => project.tools).find(entry => entry.name === 'skilled-tool')
    expect(tool?.skills).toEqual(['git-discipline', 'vitest-lane'])
  })

  it('answers no skills for a clone without a skills directory', async () => {
    const app = await appFixture(workspace, 'bare-tool')
    expect(await readCloneSkills(app)).toBeUndefined()
    await mkdir(join(app, '.agents', 'skills'), { recursive: true })
    expect(await readCloneSkills(app)).toBeUndefined()
  })

  it('rethrows unexpected skills-directory failures', async () => {
    await expect(readCloneSkills(join(workspace, 'skilled-tool', SPAWN_RECORD_NAME))).rejects.toThrow()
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

  it('ranks a litter of same-goal siblings by milestone, name as the tiebreak', async () => {
    for (const name of ['widget-1', 'widget-2', 'widget-3']) {
      const app = await appFixture(workspace, name, { project: 'litter-suite' })
      await mkdir(join(app, MUTATION_HOME_NAME), { recursive: true })
      await writeFile(join(app, LOOP_STATE_NAME), `${JSON.stringify({ version: 1, currentMilestone: 1, attempts: 1 })}\n`)
    }
    await completeApp(join(workspace, 'widget-3'))
    await writeFile(join(workspace, 'widget-3', LOOP_STATE_NAME), `${JSON.stringify({ version: 1, currentMilestone: 2, attempts: 2 })}\n`)
    const view = await projectsView(workspace)
    const suite = view.projects.find(project => project.name === 'litter-suite')
    expect(suite?.tools.find(tool => tool.name === 'widget-3')?.litter).toEqual({ base: 'widget', rank: 1, size: 3 })
    expect(suite?.tools.find(tool => tool.name === 'widget-1')?.litter).toEqual({ base: 'widget', rank: 2, size: 3 })
    expect(suite?.tools.find(tool => tool.name === 'widget-2')?.litter).toEqual({ base: 'widget', rank: 3, size: 3 })
  })

  it('leaves lone and cross-project same-suffix tools without a litter', async () => {
    await appFixture(workspace, 'solo-1', { project: 'alone' })
    await appFixture(workspace, 'other-1', { project: 'elsewhere' })
    const view = await projectsView(workspace)
    const tools = view.projects.flatMap(project => project.tools)
    expect(tools.find(tool => tool.name === 'solo-1')?.litter).toBeUndefined()
    expect(tools.find(tool => tool.name === 'other-1')?.litter).toBeUndefined()
  })

  it('probes the reserved port and reports the preview health', async () => {
    await appFixture(workspace, 'probed-tool', { port: 34569 })
    await appFixture(workspace, 'unprobed-tool')
    const view = await projectsView(workspace)
    const tools = view.projects.flatMap(project => project.tools)
    expect(tools.find(tool => tool.name === 'probed-tool')?.health).toBe('down')
    expect(tools.find(tool => tool.name === 'unprobed-tool')?.health).toBeUndefined()
  })

  it('skips the health probe when the feature switch is off', async () => {
    const view = await projectsView(workspace, undefined, undefined, { healthProbe: false })
    const tools = view.projects.flatMap(project => project.tools)
    expect(tools.find(tool => tool.name === 'probed-tool')?.health).toBeUndefined()
  })

  it('counts the clone\'s pending skill proposals on the view', async () => {
    const app = await appFixture(workspace, 'proposing-tool')
    await mkdir(join(app, SKILL_PROPOSALS_DIR_NAME), { recursive: true })
    await writeFile(join(app, SKILL_PROPOSALS_DIR_NAME, 'retry-backoff.md'), 'name: retry-backoff\n')
    await writeFile(join(app, SKILL_PROPOSALS_DIR_NAME, 'port-picking.md'), 'name: port-picking\n')
    const view = await projectsView(workspace)
    const tool = view.projects.flatMap(project => project.tools).find(entry => entry.name === 'proposing-tool')
    expect(tool?.pendingProposals).toBe(2)
  })
})
