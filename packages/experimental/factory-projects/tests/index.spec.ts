import { mkdir, mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { Context } from '@artifork/cordis'
import { PROJECTS_JSON_PATH, PROJECTS_PAGE_PATH, WORKSHOP_NEW_PATH, WORKSHOP_PREFIX_PATH } from '../src/web.ts'
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import * as plugin from '../src/index.ts'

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
