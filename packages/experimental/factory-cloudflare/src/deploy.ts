/**
 * Native Cloudflare deployment: the factory mother executes the hosting
 * manifest it previously recorded for a completed application. The build and
 * the `wrangler pages deploy` run inside the application checkout with the
 * stored connection injected as environment variables, so no secret is ever
 * written to the checkout or any command line.
 * @module @deepseek-ai/dsh-experimental-factory-cloudflare/deploy
 */

import { execFile } from 'node:child_process'
import { access, constants, readFile } from 'node:fs/promises'
import { basename, join } from 'node:path'
import {
  GOAL_FILE_NAME,
  SPAWN_RECORD_NAME,
  parseGoal,
  readSpawnRecord,
  requireCleanCheckout,
} from '@deepseek-ai/dsh-experimental-factory'
import {
  PUBLISH_RECORD_NAME,
  deriveStatus,
  detectSurface,
  type PublishRecord,
} from '@deepseek-ai/dsh-experimental-factory-catalog'
import type { CloudflareConnection } from './connect.ts'
import { verifyConnection } from './connect.ts'

/** The result of one external command the deploy pipeline runs. */
export interface CommandResult {
  /** The command's standard output. */
  readonly stdout: string
  /** The command's standard error. */
  readonly stderr: string
  /** The process exit code; 0 means success. */
  readonly code: number
}

/** One external command run, injectable for tests. */
export type CommandRunner = (
  command: string,
  args: readonly string[],
  cwd: string,
  env: NodeJS.ProcessEnv,
) => Promise<CommandResult>

/** The default runner: an `execFile` that resolves failures as results. */
export const defaultRunner: CommandRunner = (command, args, cwd, env) =>
  new Promise((resolve, reject) => {
    execFile(command, [...args], { cwd, env, maxBuffer: 16 * 1024 * 1024 }, (error, stdout, stderr) => {
      if (error === null) {
        resolve({ stdout: String(stdout), stderr: String(stderr), code: 0 })
        return
      }
      if (typeof error.code === 'number') {
        resolve({ stdout: String(stdout), stderr: String(stderr), code: error.code })
        return
      }
      reject(error)
    })
  })

/** Options for one native Cloudflare deployment. */
export interface CloudflareDeployOptions {
  /** The completed application checkout to deploy. */
  readonly appPath: string
  /** The stored, verified Cloudflare connection. */
  readonly connection: CloudflareConnection
  /** Command runner override; defaults to {@link defaultRunner}. */
  readonly run?: CommandRunner
  /** Fetch implementation override passed to connection verification. */
  readonly fetchImpl?: typeof fetch
  /** API root override passed to connection verification. */
  readonly apiBase?: string
  /** Abort signal propagated to every step. */
  readonly signal?: AbortSignal
}

/** What one native deployment produced. */
export interface DeployReport {
  /** The application that was deployed. */
  readonly app: string
  /** The Cloudflare Pages project the deployment targeted. */
  readonly project: string
  /** The commit the deployment ran at. */
  readonly commit: string
  /** The preview URL the deploy printed, when one was detected. */
  readonly url?: string
}

/** Fold an application directory name into a valid Cloudflare project name. */
export function sanitizeProjectName(app: string): string {
  return app.toLowerCase().replace(/[^a-z0-9-]+/g, '-').replace(/^-+|-+$/g, '') || 'artifork-app'
}

/** Read one app's committed publish record, or undefined when none exists. */
export async function readPublishRecord(appPath: string, signal?: AbortSignal): Promise<PublishRecord | undefined> {
  const raw = await readFile(join(appPath, PUBLISH_RECORD_NAME), { encoding: 'utf8', signal }).catch(
    (error: unknown): string | null => {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') return null
      throw error
    },
  )
  return raw === null ? undefined : (JSON.parse(raw) as PublishRecord)
}

/** Extract the first Cloudflare Pages URL in a deploy output. */
export function detectDeployUrl(output: string): string | undefined {
  const match = /https:\/\/[a-zA-Z0-9.-]+\.pages\.dev\S*/.exec(output)
  return match === null ? undefined : match[0]
}

/** Validate the same preconditions factory_publish enforced, then deploy natively. */
export async function deployToCloudflare(options: CloudflareDeployOptions): Promise<DeployReport> {
  const { appPath, connection, signal } = options
  const run = options.run ?? defaultRunner
  const spawnRecord = await readSpawnRecord(appPath, signal)
  if (spawnRecord === null) {
    throw new Error(`not a spawned factory app: no ${SPAWN_RECORD_NAME} in ${appPath}`)
  }
  const app = basename(appPath)
  const goal = parseGoal(await readFile(join(appPath, GOAL_FILE_NAME), { encoding: 'utf8', signal }))
  const last = goal.milestones.reduce((_, milestone) => milestone)
  const status = await deriveStatus(appPath, `M${last.id} ${last.title}`, signal)
  if (status !== 'complete') {
    throw new Error(`app ${app} is not complete (status ${status}); only complete applications deploy`)
  }
  const publish = await readPublishRecord(appPath, signal)
  if (publish === undefined) {
    throw new Error(`app ${app} has no committed publish decision; run factory_publish first`)
  }
  if (publish.target !== 'cloudflare') {
    throw new Error(`app ${app} was published to ${publish.target}; only the cloudflare target deploys natively`)
  }
  const commit = await requireCleanCheckout(appPath, signal)
  const surface = await detectSurface(appPath)
  if (surface === 'headless') {
    throw new Error(`app ${app} is a headless app; native deployment serves web applications`)
  }
  await verifyConnection(connection, {
    ...(options.fetchImpl === undefined ? {} : { fetchImpl: options.fetchImpl }),
    ...(options.apiBase === undefined ? {} : { apiBase: options.apiBase }),
    ...(signal === undefined ? {} : { signal }),
  })
  const env: NodeJS.ProcessEnv = {
    ...process.env,
    CLOUDFLARE_API_TOKEN: connection.apiToken,
    CLOUDFLARE_ACCOUNT_ID: connection.accountId,
  }
  const build = await run('pnpm', ['install', '--frozen-lockfile'], appPath, env)
  if (build.code !== 0) throw new Error(`installing ${app} failed (exit ${build.code}): ${build.stderr.slice(-2000)}`)
  const bundle = await run('pnpm', ['--filter', '@deepseek-ai/dsh-web', 'run', 'build'], appPath, env)
  if (bundle.code !== 0) throw new Error(`building ${app} failed (exit ${bundle.code}): ${bundle.stderr.slice(-2000)}`)
  const dist = join(appPath, 'apps', 'web', 'dist')
  await access(dist, constants.F_OK).catch(() => {
    throw new Error(`app ${app} produced no web build at ${dist}; the deploy cannot continue`)
  })
  const project = sanitizeProjectName(app)
  const upload = await run(
    'npx',
    ['wrangler', 'pages', 'deploy', join('apps', 'web', 'dist'), '--project-name', project, '--branch', 'main'],
    appPath,
    env,
  )
  if (upload.code !== 0) throw new Error(`deploying ${app} failed (exit ${upload.code}): ${upload.stderr.slice(-2000)}`)
  const url = detectDeployUrl(upload.stdout)
  return { app, project, commit, ...(url === undefined ? {} : { url }) }
}
