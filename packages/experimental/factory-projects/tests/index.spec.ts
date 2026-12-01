import { execFile } from 'node:child_process'
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { promisify } from 'node:util'
import type { Context } from '@artifork/cordis'
import { GOAL_FILE_NAME, MUTATION_HOME_NAME, SPAWN_RECORD_NAME } from '@artifork/experimental-factory'
import { PROJECTS_JSON_PATH, PROJECTS_PAGE_PATH, WORKSHOP_NEW_PATH, WORKSHOP_PREFIX_PATH } from '../src/web.ts'
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import * as plugin from '../src/index.ts'

const run = promisify(execFile)

const GOAL = '## Milestones\n\n- M1: Engine\n\n## Acceptance criteria\n\n- M1: `echo core > core.ts` builds\n'

let workspace: string

beforeAll(async () => {
  workspace = await mkdtemp(join(tmpdir(), 'artifork-factory-projects-index-'))
})

afterAll(async () => {
  await rm(workspace, { recursive: true, force: true })
})

interface RegisteredRoute {
  kind: 'exact' | 'prefix'
  path: string
  resource: (request: Request) => Promise<Response>
}

function fakeWebServer(origin = 'http://localhost:8080'): { routes: Map<string, RegisteredRoute>; service: unknown } {
  const routes = new Map<string, RegisteredRoute>()
  const service = {
    getOrigin: () => origin,
    register: (route: RegisteredRoute) => {
      routes.set(route.path, route)
      return () => {
        routes.delete(route.path)
      }
    },
  }
  return { routes, service }
}

describe('plugin metadata', () => {
  it('names itself and injects the system prompt', () => {
    expect(plugin.name).toBe('factory-projects')
    expect(plugin.inject).toEqual(['systemPrompt'])
    expect(plugin.PROJECTS_PAGE_PATH).toBe('/factory/projects')
  })
})

describe('resolveConfig', () => {
  it('defaults to the working directory and the apps subdirectory', () => {
    expect(plugin.resolveConfig({})).toEqual({ repositoryPath: process.cwd(), appsDir: join(process.cwd(), 'apps') })
    expect(plugin.resolveConfig({ repositoryPath: '/srv/factory', appsDir: 'tools' })).toEqual({
      repositoryPath: '/srv/factory',
      appsDir: '/srv/factory/tools',
    })
  })

  it('refuses empty keys', () => {
    expect(() => plugin.resolveConfig({ repositoryPath: '  ' })).toThrow('repositoryPath')
    expect(() => plugin.resolveConfig({ appsDir: '  ' })).toThrow('appsDir')
  })
})

describe('apply with a session controller', () => {
  it('hands the host session controller to the web surface', async () => {
    const apps = join(workspace, 'session-apps')
    const { routes, service } = fakeWebServer()
    const ctx = {
      systemPrompt: { section: vi.fn(), getSectionOrder: () => 2650 },
      inject: (_services: string[], callback: () => void) => {
        callback()
        return () => undefined
      },
      webServer: service,
      connection: { requestRejection: () => undefined },
      sessionController: {
        create: async () => ({ sessionId: 'sess-apply' }),
        rename: async () => undefined,
      },
    } as unknown as Context
    await mkdir(join(apps, 'served-tool', MUTATION_HOME_NAME), { recursive: true })
    await writeFile(join(apps, 'served-tool', SPAWN_RECORD_NAME), `${JSON.stringify({
      version: 1,
      sourceCommit: 'a'.repeat(40),
      createdAt: '2026-01-01T00:00:00.000Z',
      goalSha256: 'b'.repeat(64),
      homePath: MUTATION_HOME_NAME,
      port: 34567,
      project: 'served-tool',
    }, null, 2)}\n`)
    await writeFile(join(apps, 'served-tool', GOAL_FILE_NAME), GOAL)
    await run('git', ['init'], { cwd: join(apps, 'served-tool') })
    await run('git', ['config', 'user.name', 'Fixture'], { cwd: join(apps, 'served-tool') })
    await run('git', ['config', 'user.email', 'fixture@example.test'], { cwd: join(apps, 'served-tool') })
    await run('git', ['add', '-A'], { cwd: join(apps, 'served-tool') })
    await run('git', ['commit', '-m', 'Spawn mutation baseline'], { cwd: join(apps, 'served-tool') })
    plugin.apply(ctx, { repositoryPath: workspace, appsDir: 'session-apps' })
    const workshop = await routes.get(WORKSHOP_PREFIX_PATH)!.resource(new Request(`http://localhost${WORKSHOP_PREFIX_PATH}served-tool`))
    expect(await workshop.text()).toContain('src="/?session=sess-apply"')
  })
})

describe('apply', () => {
  it('registers the policy section and defers the web surface to the web server service', async () => {
    const { routes, service } = fakeWebServer()
    const section = vi.fn()
    const ctx = {
      systemPrompt: { section, getSectionOrder: (name: string) => (name === 'TOOL_SPAWN' ? 2650 : 0) },
      inject: (_services: string[], callback: () => void) => {
        callback()
        return () => undefined
      },
      webServer: service,
      connection: { requestRejection: () => undefined },
    } as unknown as Context
    const apps = join(workspace, 'apps')
    await mkdir(apps, { recursive: true })
    plugin.apply(ctx, { repositoryPath: workspace, appsDir: 'apps' })
    expect(section).toHaveBeenCalledTimes(1)
    expect(section.mock.calls[0]?.[0]).toMatchObject({ name: 'factory:projects', order: 2651 })
    expect([...routes.keys()]).toEqual([PROJECTS_JSON_PATH, PROJECTS_PAGE_PATH, WORKSHOP_NEW_PATH, WORKSHOP_PREFIX_PATH])
    const page = await routes.get(PROJECTS_PAGE_PATH)!.resource(new Request(`http://localhost${PROJECTS_PAGE_PATH}`))
    expect(page.status).toBe(200)
  })
})
