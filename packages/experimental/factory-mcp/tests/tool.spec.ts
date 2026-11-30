import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { Context } from '@deepseek-ai/cordis'
import { SPAWN_RECORD_NAME } from '@deepseek-ai/dsh-experimental-factory'
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import { apply, Config, inject, name, registerFactoryMcp, registryFor, resolveConfig } from '../src/index.ts'
import { MCP_ROUTE_PATH } from '../src/protocol.ts'

let workspace: string

beforeAll(async () => {
  workspace = await mkdtemp(join(tmpdir(), 'dsh-factory-mcp-tool-'))
})

afterAll(async () => {
  await rm(workspace, { recursive: true, force: true })
})

describe('plugin identity', () => {
  it('declares a bare web plugin', () => {
    expect(name).toBe('factory-mcp')
    expect(inject).toEqual([])
    expect(Config).toBeDefined()
  })
})

describe('resolveConfig', () => {
  it('defaults to the process working directory, the apps subdirectory, and the factory scope', () => {
    const resolved = resolveConfig({})
    expect(resolved.repositoryPath).toBe(process.cwd())
    expect(resolved.appsDir).toBe(join(process.cwd(), 'apps'))
    expect(resolved.scope).toEqual({ appsDir: join(process.cwd(), 'apps') })
    expect(resolveConfig({ repositoryPath: `  ${workspace}  `, appsDir: ' gallery ' }).scope)
      .toEqual({ appsDir: join(workspace, 'gallery') })
  })

  it('pins a single-app scope when the config names one', () => {
    expect(resolveConfig({ repositoryPath: workspace, scope: ' piano ' }).scope)
      .toEqual({ appsDir: join(workspace, 'apps'), app: 'piano' })
  })

  it('pins a project scope with the project: prefix', () => {
    expect(resolveConfig({ repositoryPath: workspace, scope: ' project:gadgets ' }).scope)
      .toEqual({ appsDir: join(workspace, 'apps'), project: 'gadgets' })
    expect(() => resolveConfig({ repositoryPath: workspace, scope: 'project:' })).toThrow('requires a project name')
    expect(() => resolveConfig({ repositoryPath: workspace, scope: 'project:../x' })).toThrow('not a safe spawned-application name')
  })

  it('refuses empty paths and unsafe scopes', () => {
    expect(() => resolveConfig({ repositoryPath: '   ' })).toThrow('repositoryPath must not be empty')
    expect(() => resolveConfig({ appsDir: '   ' })).toThrow('appsDir must not be empty')
    expect(() => resolveConfig({ scope: '../escape' })).toThrow('not a safe spawned-application name')
  })
})

describe('registryFor', () => {
  it('exposes the artifork server identity', async () => {
    const registry = registryFor(resolveConfig({ repositoryPath: workspace }))
    expect(registry.serverInfo).toEqual({ name: 'artifork', version: '0.2.2-alpha.2' })
    expect((await registry.tools(new AbortController().signal)).length).toBeGreaterThan(0)
  })
})

describe('registerFactoryMcp', () => {
  it('registers the endpoint behind the connection fence and disposes it', async () => {
    const routes = new Map<string, () => void>()
    const webServer = { register: vi.fn((route: { path: string }) => {
      routes.set(route.path, () => routes.delete(route.path))
      return () => routes.get(route.path)?.()
    }) }
    const connection = { requestRejection: vi.fn(() => undefined) }
    const ctx = { webServer, connection } as unknown as Context
    const registry = registryFor(resolveConfig({ repositoryPath: workspace }))
    const dispose = registerFactoryMcp(ctx, registry)
    expect(webServer.register).toHaveBeenCalledWith(expect.objectContaining({ kind: 'exact', path: MCP_ROUTE_PATH }))
    const resource = webServer.register.mock.calls[0][0].resource as (request: Request) => Promise<Response>
    const ok = await resource(new Request('http://localhost/factory/mcp', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'ping' }),
    }))
    expect(ok.status).toBe(200)
    expect(await ok.json()).toEqual({ jsonrpc: '2.0', id: 1, result: {} })
    dispose()
    expect(routes.size).toBe(0)
  })

  it('rejects unauthenticated requests with the connection status', async () => {
    const webServer = { register: vi.fn((route: { resource: (request: Request) => Promise<Response> }) => route.resource) }
    const connection = { requestRejection: vi.fn(() => 403) }
    const registry = registryFor(resolveConfig({ repositoryPath: workspace }))
    const resource = registerFactoryMcp({ webServer, connection } as unknown as Context, registry) as unknown as (request: Request) => Promise<Response>
    const rejected = await resource(new Request('http://localhost/factory/mcp', { method: 'POST' }))
    expect(rejected.status).toBe(403)
  })
})

describe('apply', () => {
  it('wires the endpoint when the web server and connection services exist', () => {
    const inject = vi.fn()
    const ctx = { inject } as unknown as Context
    apply(ctx, { repositoryPath: workspace })
    expect(inject).toHaveBeenCalledWith(['webServer', 'connection'], expect.any(Function))
    const callback = inject.mock.calls[0][1] as (webCtx: unknown) => void
    const register = vi.fn()
    callback({ webServer: { register }, connection: { requestRejection: () => undefined } })
    expect(register).toHaveBeenCalledWith(expect.objectContaining({ path: MCP_ROUTE_PATH }))
  })

  it('is inert inside a clone', async () => {
    const cloneRoot = join(workspace, 'clone-root')
    await mkdir(cloneRoot, { recursive: true })
    await writeFile(join(cloneRoot, SPAWN_RECORD_NAME), '{}\n')
    const inject = vi.fn()
    apply({ inject } as unknown as Context, { repositoryPath: cloneRoot })
    expect(inject).not.toHaveBeenCalled()
  })
})
