import { execFile } from 'node:child_process'
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { promisify } from 'node:util'
import type { Context } from '@deepseek-ai/cordis'
import { GOAL_FILE_NAME, SPAWN_RECORD_NAME } from '@deepseek-ai/dsh-experimental-factory'
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import * as metrics from '../src/index.ts'
import { METRICS_JSON_PATH, metricsView } from '../src/web.ts'

const run = promisify(execFile)

const GOAL = '## Milestones\n\n- M1: Engine\n\n- M2: Interface\n\n## Acceptance criteria\n\n- M1: `echo core > core.ts` builds\n\n- M2: `echo ui > ui.ts` builds\n'

async function git(cwd: string, args: string[]): Promise<string> {
  return run('git', args, { cwd }).then(({ stdout }) => stdout.trim())
}

async function writeApp(root: string, name: string): Promise<string> {
  const app = join(root, name)
  await mkdir(join(app, 'apps', 'web'), { recursive: true })
  await writeFile(join(app, SPAWN_RECORD_NAME), `${JSON.stringify({ version: 1, sourceCommit: 's0', createdAt: '2026-01-01T00:00:00.000Z', goalSha256: 'g', homePath: '.mutation-home', port: 4001 }, null, 2)}\n`)
  await writeFile(join(app, GOAL_FILE_NAME), GOAL)
  await git(app, ['init'])
  await git(app, ['config', 'user.name', 'Fixture'])
  await git(app, ['config', 'user.email', 'fixture@example.test'])
  await writeFile(join(app, 'ui.ts'), 'ui\n')
  await git(app, ['add', '-A'])
  await git(app, ['commit', '-m', 'Mutation: M2 Interface'])
  return app
}

interface SetupResult {
  section: ReturnType<typeof vi.fn>
  getSectionOrder: ReturnType<typeof vi.fn>
  register: ReturnType<typeof vi.fn>
  inject: ReturnType<typeof vi.fn>
}

function setup(config: metrics.Config = {}): SetupResult {
  const section = vi.fn()
  const getSectionOrder = vi.fn((key: string) => (key === 'TOOL_FACTORY_METRICS' ? 2682 : 0))
  const register = vi.fn()
  const inject = vi.fn()
  const ctx = {
    systemPrompt: { section, getSectionOrder },
    tools: { register },
    inject,
  } as unknown as Context
  metrics.apply(ctx, config)
  return { section, getSectionOrder, register, inject }
}

let workspace: string

beforeAll(async () => {
  workspace = await mkdtemp(join(tmpdir(), 'dsh-factory-metrics-tool-'))
})

afterAll(async () => {
  await rm(workspace, { recursive: true, force: true })
})

describe('resolveConfig', () => {
  it('defaults and refuses empties', () => {
    expect(metrics.resolveConfig({})).toEqual({ repositoryPath: process.cwd(), appsDir: join(process.cwd(), 'apps') })
    expect(() => metrics.resolveConfig({ repositoryPath: '  ' })).toThrow('repositoryPath must not be empty')
    expect(() => metrics.resolveConfig({ appsDir: '  ' })).toThrow('appsDir must not be empty')
  })
})

describe('renderMetrics', () => {
  it('renders the empty state, per-app lines, and the total', () => {
    expect(String(metrics.renderMetrics({ entries: [], skipped: [] })[0].text)).toContain('No metrics yet')
    const report = {
      entries: [{
        name: 'a', appPath: '/a', status: 'complete' as const, milestonesCompleted: 2, milestonesTotal: 2,
        attemptStreak: 0, commits: 3, spawnedAt: '2026-01-01T00:00:00.000Z', ageDays: 2, lastGreenAt: '2026-01-02T00:00:00.000Z', timeToGreenMs: 86_400_000,
      }],
      skipped: [{ name: 'b', reason: 'broken' }],
    }
    const text = String(metrics.renderMetrics(report)[0].text)
    expect(text).toContain('a: complete, M2/2 done, streak 0, 3 commits, 2d old, green in 86400s')
    expect(text).toContain('b: SKIPPED (broken)')
    expect(text).toContain('TOTAL: 1 apps (1 complete, 0 in progress, 0 paused)')
    expect(text).toContain('avg green 86400s')
    expect(metrics.renderAppMetrics(report.entries[0])).toBe('a: complete, M2/2')
    const pending = {
      entries: [{
        name: 'p', appPath: '/p', status: 'paused' as const, milestonesCompleted: 0, milestonesTotal: 2,
        attemptStreak: 1, commits: 1, spawnedAt: '2026-01-01T00:00:00.000Z', ageDays: 1,
      }],
      skipped: [],
    }
    const pendingText = String(metrics.renderMetrics(pending)[0].text)
    expect(pendingText).toContain('p: paused, M0/2 done')
    expect(pendingText).not.toContain('green in')
    expect(pendingText).not.toContain('avg green')
  })
})

describe('apply', () => {
  it('registers the policy, the tool, and the web route in a factory checkout', async () => {
    const { section, getSectionOrder, register, inject } = setup({ repositoryPath: workspace })
    expect(getSectionOrder).toHaveBeenCalledWith('TOOL_FACTORY_METRICS')
    expect(section).toHaveBeenCalledWith(expect.objectContaining({ name: 'metrics:policy', order: 2682 }))
    expect(register).toHaveBeenCalledTimes(1)
    expect(inject).toHaveBeenCalledWith(['webServer', 'connection'], expect.any(Function))
    const handler = inject.mock.calls[0][1] as (webCtx: Record<string, unknown>) => void
    const webRegister = vi.fn(() => () => {})
    handler({ webServer: { register: webRegister }, connection: { requestRejection: () => undefined } })
    expect(webRegister).toHaveBeenCalledWith(expect.objectContaining({ path: METRICS_JSON_PATH }))
    const route = webRegister.mock.calls[0][0] as { resource: (request: Request) => Promise<Response> }
    const served = await route.resource(new Request('http://localhost/factory/metrics.json'))
    expect(served.status).toBe(200)
    expect(served.headers.get('cache-control')).toBe('no-store')
    const fenced = vi.fn(() => () => {})
    handler({ webServer: { register: fenced }, connection: { requestRejection: () => 401 } })
    const fencedRoute = fenced.mock.calls[0][0] as { resource: (request: Request) => Promise<Response> }
    expect((await fencedRoute.resource(new Request('http://localhost/factory/metrics.json'))).status).toBe(401)
  })

  it('registers nothing inside a spawned clone', async () => {
    const clone = join(workspace, 'metrics-clone')
    await mkdir(clone, { recursive: true })
    await writeFile(join(clone, SPAWN_RECORD_NAME), '{}\n')
    const { section, register, inject } = setup({ repositoryPath: clone })
    expect(section).not.toHaveBeenCalled()
    expect(register).not.toHaveBeenCalled()
    expect(inject).not.toHaveBeenCalled()
  })
})

describe('tool execution and web view', () => {
  it('reports telemetry for every spawned app and serves the JSON snapshot', async () => {
    await writeApp(join(workspace, 'apps'), 'tool-app')
    await mkdir(join(workspace, 'apps', 'not-an-app'), { recursive: true })
    const { register } = setup({ repositoryPath: workspace })
    const tool = register.mock.calls.map(call => call[0] as {
      execute: (args: unknown, exec: { signal: AbortSignal }) => Promise<Record<string, unknown>>
      output: { render: (args: unknown, value: unknown) => unknown }
    })[0]
    const value = await tool.execute({}, { signal: new AbortController().signal })
    expect(value.entries).toHaveLength(1)
    expect(value.skipped).toHaveLength(1)
    const text = String((tool.output.render({}, value) as { text: string }[])[0].text)
    expect(text).toContain('tool-app: complete, M1/2 done')
    expect(text).toContain('not-an-app: SKIPPED')
    const view = await metricsView(join(workspace, 'apps'))
    expect(view.aggregate.apps).toBe(1)
    expect(view.skipped).toHaveLength(1)
    expect(view.generatedAt).not.toBe('')
    void git
  })
})
