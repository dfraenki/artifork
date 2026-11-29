/**
 * Model-facing Cloudflare tools for the factory mother: `cloudflare_connect`
 * stores and verifies the deployment connection in the harness home (never in
 * a checkout), `cloudflare_deploy` natively executes the recorded Cloudflare
 * manifest of a completed application, and `factory_remix` restructures a
 * completed application into a proper Cloudflare Workers project. Factory
 * side only: a clone never connects, deploys, or remixes itself.
 * @module @deepseek-ai/dsh-experimental-factory-cloudflare
 */

import { existsSync } from 'node:fs'
import { join } from 'node:path'
import type { Context } from '@deepseek-ai/cordis'
import z from '@deepseek-ai/schemastery'
import type { ContentBlock } from '@deepseek-ai/dsh-llm'
import { defineTool } from '@deepseek-ai/dsh-tools'
import { SPAWN_RECORD_NAME } from '@deepseek-ai/dsh-experimental-factory'
import type { CloudflareAccount, CloudflareApiOptions } from './connect.ts'
import type { CommandRunner } from './deploy.ts'
import { loadConnection, resolveConnectionHome, saveConnection, verifyConnection } from './connect.ts'
import type { DeployReport } from './deploy.ts'
import { deployToCloudflare } from './deploy.ts'
import type { RemixReport } from './remix.ts'
import { remixServerless } from './remix.ts'

export const name = 'factory-cloudflare'
export const inject = ['tools', 'systemPrompt']

/** Deployment policy for the Cloudflare tools. */
export interface Config {
  /** The factory checkout the tools serve; defaults to the process working directory. */
  repositoryPath?: string
  /** Directory whose subdirectories are spawned applications; relative to repositoryPath. */
  appsDir?: string
}

/** Schemastery configuration for the Cloudflare tools. */
export const Config: z<Config> = z.object({
  repositoryPath: z.string(),
  appsDir: z.string(),
})

interface ResolvedConfig {
  readonly repositoryPath: string
  readonly appsDir: string
}

/** Validate defaults even when a caller invokes apply() without Loader normalization. */
export function resolveConfig(config: Config): ResolvedConfig {
  const repositoryPath = config.repositoryPath?.trim() ?? process.cwd()
  if (repositoryPath.length === 0) throw new Error('factory-cloudflare repositoryPath must not be empty')
  const appsDir = (config.appsDir?.trim() ?? 'apps')
  if (appsDir.length === 0) throw new Error('factory-cloudflare appsDir must not be empty')
  return { repositoryPath, appsDir: join(repositoryPath, appsDir) }
}

const CONNECT_OUTPUT_PROPERTIES = {
  account: { type: 'string', description: 'The Cloudflare account name the token resolved to.' },
  accountId: { type: 'string', description: 'The Cloudflare account ID the connection deploys into.' },
  connectionPath: { type: 'string', description: 'Path of the stored connection document inside the harness home.' },
} as const

const DEPLOY_OUTPUT_PROPERTIES = {
  app: { type: 'string', description: 'The application that was deployed.' },
  project: { type: 'string', description: 'The Cloudflare Pages project the deployment targeted.' },
  commit: { type: 'string', description: 'The commit the deployment ran at.' },
  url: { type: 'string', description: 'The preview URL the deploy printed, when detected.' },
} as const

const REMIX_OUTPUT_PROPERTIES = {
  app: { type: 'string', description: 'The application that was remixed.' },
  workerDir: { type: 'string', description: 'The directory holding the generated Workers project.' },
  entry: { type: 'string', description: 'The generated worker entry module.' },
  commit: { type: 'string', description: 'The commit the remix was recorded at.' },
} as const

/** Validate cloudflare_connect arguments: a non-empty token and account ID. */
export function parseConnectArgs(args: unknown): { apiToken: string; accountId: string } {
  if (args === null || typeof args !== 'object' || Array.isArray(args)) {
    throw new Error('cloudflare_connect arguments must be an object')
  }
  const record = args as Record<string, unknown>
  const apiToken = record.apiToken
  const accountId = record.accountId
  if (typeof apiToken !== 'string' || apiToken.trim().length === 0) {
    throw new Error('cloudflare_connect requires a non-empty apiToken string')
  }
  if (typeof accountId !== 'string' || accountId.trim().length === 0) {
    throw new Error('cloudflare_connect requires a non-empty accountId string')
  }
  return { apiToken, accountId }
}

/** Validate the shared appPath argument every app-scoped tool takes. */
export function parseAppPathArgs(args: unknown, tool: string): { appPath: string } {
  if (args === null || typeof args !== 'object' || Array.isArray(args)) {
    throw new Error(`${tool} arguments must be an object`)
  }
  const record = args as Record<string, unknown>
  const appPath = record.appPath
  if (typeof appPath !== 'string' || appPath.trim().length === 0) {
    throw new Error(`${tool} requires a non-empty appPath string`)
  }
  return { appPath }
}

/** Render one connection report; the token is never echoed. */
export function renderConnect(connectionPath: string, account: CloudflareAccount): ContentBlock[] {
  return [{
    type: 'text',
    text: `Verified the Cloudflare connection: token active, account "${account.name}" (${account.id}). Stored in the harness home at ${connectionPath}; never inside a checkout.`,
  }]
}

/** Render one deployment report. */
export function renderDeploy(report: DeployReport): ContentBlock[] {
  return [{
    type: 'text',
    text: report.url === undefined
      ? `Deployed ${report.app} to Cloudflare Pages project ${report.project} at commit ${report.commit.slice(0, 12)}.`
      : `Deployed ${report.app} to Cloudflare Pages project ${report.project} at commit ${report.commit.slice(0, 12)}: ${report.url}`,
  }]
}

/** Render one remix report. */
export function renderRemix(report: RemixReport): ContentBlock[] {
  return [{
    type: 'text',
    text: `Remixed ${report.app} into the serverless structure at ${report.workerDir} (entry ${report.entry}), committed at ${report.commit.slice(0, 12)}.`,
  }]
}

/** Register the factory-side Cloudflare policy and tools; inert inside a clone. */
export function apply(ctx: Context, config: Config, apiOptions: CloudflareApiOptions = {}, run?: CommandRunner): void {
  const resolved = resolveConfig(config)
  if (existsSync(join(resolved.repositoryPath, SPAWN_RECORD_NAME))) return
  ctx.systemPrompt.section({
    name: 'cloudflare:policy',
    order: ctx.systemPrompt.getSectionOrder('TOOL_FACTORY_CLOUDFLARE'),
    text: 'The factory can deploy natively to Cloudflare. When a completed application targets cloudflare, ask the human for an API token and account ID, store them with cloudflare_connect (the connection lives in the harness home, never in a checkout), then run cloudflare_deploy to execute the recorded manifest for real, or factory_remix to restructure the application into a proper Cloudflare Workers project first. Never echo or commit the API token, and never claim a deployment happened without cloudflare_deploy reporting its URL.',
  })
  ctx.tools.register(defineTool({
    name: 'cloudflare_connect',
    description: 'Store and verify the Cloudflare connection (API token + account ID) in the harness home.',
    parameters: {
      apiToken: { type: 'string', required: true, description: 'A Cloudflare API token with Workers/Pages deploy permissions.' },
      accountId: { type: 'string', required: true, description: 'The Cloudflare account ID to deploy into.' },
    },
    output: {
      schema: { type: 'object', additionalProperties: false, properties: CONNECT_OUTPUT_PROPERTIES },
      render: (_args, value) => {
        const report = value as unknown as { account: string; accountId: string; connectionPath: string }
        return renderConnect(report.connectionPath, { id: report.accountId, name: report.account })
      },
    },
    async execute(args, exec) {
      const parsed = parseConnectArgs(args)
      const connection = { accountId: parsed.accountId, apiToken: parsed.apiToken }
      const account = await verifyConnection(connection, { signal: exec.signal, ...apiOptions })
      const home = resolveConnectionHome()
      const path = await saveConnection(home, connection, exec.signal)
      return { account: account.name, accountId: account.id, connectionPath: path }
    },
  }))
  ctx.tools.register(defineTool({
    name: 'cloudflare_deploy',
    description: 'Natively deploy a completed application to Cloudflare Pages: verify the connection, build, and run wrangler pages deploy with the stored credentials.',
    parameters: {
      appPath: { type: 'string', required: true, description: 'Path of the spawned application directory; it must be complete and published to the cloudflare target.' },
    },
    output: {
      schema: { type: 'object', additionalProperties: false, properties: DEPLOY_OUTPUT_PROPERTIES },
      render: (_args, value) => renderDeploy(value as unknown as DeployReport),
    },
    async execute(args, exec) {
      const parsed = parseAppPathArgs(args, 'cloudflare_deploy')
      const home = resolveConnectionHome()
      const connection = await loadConnection(home, exec.signal)
      if (connection === undefined) {
        throw new Error(`no stored Cloudflare connection in ${home}; call cloudflare_connect first`)
      }
      const report = await deployToCloudflare({
        appPath: parsed.appPath,
        connection,
        ...(run === undefined ? {} : { run }),
        signal: exec.signal,
      })
      return {
        app: report.app,
        project: report.project,
        commit: report.commit,
        ...(report.url === undefined ? {} : { url: report.url }),
      }
    },
  }))
  ctx.tools.register(defineTool({
    name: 'factory_remix',
    description: 'Remix a completed application into a proper Cloudflare Workers project (wrangler manifest, typed fetch handler, assets binding), committed as one factory commit.',
    parameters: {
      appPath: { type: 'string', required: true, description: 'Path of the spawned application directory; it must be complete.' },
    },
    output: {
      schema: { type: 'object', additionalProperties: false, properties: REMIX_OUTPUT_PROPERTIES },
      render: (_args, value) => renderRemix(value as unknown as RemixReport),
    },
    async execute(args, exec) {
      const parsed = parseAppPathArgs(args, 'factory_remix')
      const report = await remixServerless({ appPath: parsed.appPath, signal: exec.signal })
      return { app: report.app, workerDir: report.workerDir, entry: report.entry, commit: report.commit }
    },
  }))
}
