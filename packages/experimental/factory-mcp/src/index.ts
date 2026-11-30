/**
 * The factory MCP plugin: exposes Artifork itself — and through it, every
 * project and every spawned application — over the Model Context Protocol.
 * A project is one factory of clones, and every clone is exposed as its own
 * usable `clone_<app>` tool: an external agent connecting to the full factory
 * receives all of them; a project- or app-scoped endpoint only exposes that
 * slice. Factory-side only: a clone never serves the factory's own MCP
 * endpoint.
 * @module @deepseek-ai/dsh-experimental-factory-mcp
 */

import { existsSync } from 'node:fs'
import { join } from 'node:path'
import type { Context } from '@deepseek-ai/cordis'
import z from '@deepseek-ai/schemastery'
import { SPAWN_RECORD_NAME } from '@deepseek-ai/dsh-experimental-factory'
import { assertSafeAppName } from '@deepseek-ai/dsh-experimental-factory-link'
import { MCP_ROUTE_PATH, handleMcpRequest } from './protocol.ts'
import { buildRegistry, type McpRegistry, type McpScope } from './mcp.ts'

export { MCP_ROUTE_PATH, handleMcpRequest } from './protocol.ts'
export { buildRegistry, buildTools, RESOURCE_ROOT, type McpRegistry, type McpResource, type McpScope, type McpTool } from './mcp.ts'

export const name = 'factory-mcp'
export const inject = []

/** Exposure policy for the factory MCP endpoint. */
export interface Config {
  /** The factory checkout the endpoint serves; defaults to the process working directory. */
  repositoryPath?: string
  /** Directory whose subdirectories are spawned applications; relative to repositoryPath. */
  appsDir?: string
  /**
   * What the endpoint exposes: the whole factory (default, every project and
   * every clone), `project:<name>` for one project's clones, or a spawned
   * application's name for just that one clone-tool.
   */
  scope?: string
}

/** Schemastery configuration for the factory MCP endpoint. */
export const Config: z<Config> = z.object({
  repositoryPath: z.string(),
  appsDir: z.string(),
  scope: z.string(),
})

interface ResolvedConfig {
  readonly repositoryPath: string
  readonly appsDir: string
  readonly scope: McpScope
}

/** Validate defaults even when a caller invokes apply() without Loader normalization. */
export function resolveConfig(config: Config): ResolvedConfig {
  const repositoryPath = config.repositoryPath?.trim() ?? process.cwd()
  if (repositoryPath.length === 0) throw new Error('factory-mcp repositoryPath must not be empty')
  const appsDir = (config.appsDir?.trim() ?? 'apps')
  if (appsDir.length === 0) throw new Error('factory-mcp appsDir must not be empty')
  const scope = config.scope?.trim() ?? ''
  if (scope.length === 0) {
    return { repositoryPath, appsDir: join(repositoryPath, appsDir), scope: { appsDir: join(repositoryPath, appsDir) } }
  }
  if (scope.startsWith('project:')) {
    const project = scope.slice('project:'.length)
    if (project.length === 0) throw new Error('factory-mcp scope project:<name> requires a project name')
    return { repositoryPath, appsDir: join(repositoryPath, appsDir), scope: { appsDir: join(repositoryPath, appsDir), project: assertSafeAppName(project) } }
  }
  return { repositoryPath, appsDir: join(repositoryPath, appsDir), scope: { appsDir: join(repositoryPath, appsDir), app: assertSafeAppName(scope) } }
}

/** The registry exposed on the MCP endpoint; the version matches the package. */
export function registryFor(resolved: ResolvedConfig): McpRegistry {
  return buildRegistry(resolved.scope, { name: 'artifork', version: '0.2.2-alpha.2' })
}

/** The trust surface consumed here; the browser-side connection package owns the full type. */
interface McpConnection {
  requestRejection(request: { readonly headers: Record<string, string> }): 401 | 403 | undefined
}

/** The web server surface consumed here: exact route registration. */
interface McpWebServer {
  register(route: { kind: 'exact'; path: string; resource: (request: Request) => Promise<Response> }): () => void
}

/** Register the MCP endpoint on the composition's web server, behind the connection fence. */
export function registerFactoryMcp(ctx: Context, registry: McpRegistry): () => void {
  const webServer = Reflect.get(ctx, 'webServer') as McpWebServer
  const connection = Reflect.get(ctx, 'connection') as McpConnection
  return webServer.register({
    kind: 'exact',
    path: MCP_ROUTE_PATH,
    resource: async request => {
      const rejection = connection.requestRejection({ headers: Object.fromEntries(request.headers) })
      if (rejection !== undefined) return new Response(null, { status: rejection })
      return handleMcpRequest(request, registry)
    },
  })
}

/** Register the factory-side MCP endpoint; inert inside a clone. */
export function apply(ctx: Context, config: Config): void {
  const resolved = resolveConfig(config)
  if (existsSync(join(resolved.repositoryPath, SPAWN_RECORD_NAME))) return
  ctx.inject(['webServer', 'connection'], (webCtx) => {
    registerFactoryMcp(webCtx, registryFor(resolved))
  })
}
