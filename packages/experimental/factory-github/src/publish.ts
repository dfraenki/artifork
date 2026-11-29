/**
 * Native GitHub publishing for the factory mother: a complete application's
 * checkout is pushed to its own private GitHub repository through the
 * authenticated `gh` CLI of the host environment. No token is ever stored,
 * echoed, or committed: the connection is the environment's own.
 * @module @deepseek-ai/dsh-experimental-factory-github/publish
 */

import { execFile } from 'node:child_process'
import { basename } from 'node:path'
import { SPAWN_RECORD_NAME, readSpawnRecord, requireCleanCheckout } from '@deepseek-ai/dsh-experimental-factory'

/** The result of one external command run. */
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

/** Options for one native GitHub push. */
export interface GithubPushOptions {
  /** The complete application checkout to publish. */
  readonly appPath: string
  /** The GitHub owner (user or organization); defaults to the `gh` CLI's authenticated login. */
  readonly owner?: string
  /** The repository name; defaults to the sanitized application name. */
  readonly repo?: string
  /** Command runner override; defaults to {@link defaultRunner}. */
  readonly run?: CommandRunner
  /** Abort signal propagated to the preconditions and any commit. */
  readonly signal?: AbortSignal
}

/** What one native GitHub push produced. */
export interface GithubPushReport {
  /** The application that was pushed. */
  readonly app: string
  /** The `owner/repo` the checkout was pushed to. */
  readonly repo: string
  /** The GitHub URL of the new repository. */
  readonly url: string
  /** The branch that was pushed. */
  readonly branch: string
  /** Whether the repository had to be created first. */
  readonly created: boolean
}

/** Fold an application directory name into a valid GitHub repository name. */
export function sanitizeRepoName(app: string): string {
  return app.toLowerCase().replace(/[^a-z0-9-]+/g, '-').replace(/^-+|-+$/g, '') || 'artifork-app'
}

/** Run one external command through the runner and fail loud on a non-zero exit. */
async function runRequired(
  run: CommandRunner,
  command: string,
  args: readonly string[],
  cwd: string,
  env: NodeJS.ProcessEnv,
  what: string,
): Promise<CommandResult> {
  const result = await run(command, args, cwd, env)
  if (result.code !== 0) {
    throw new Error(`${what} failed (exit ${result.code}): ${result.stderr.slice(-2000)}`)
  }
  return result
}

/** Run one external command and report whether it exited zero. */
async function runProbe(run: CommandRunner, command: string, args: readonly string[], cwd: string, env: NodeJS.ProcessEnv): Promise<boolean> {
  const result = await run(command, args, cwd, env)
  return result.code === 0
}

/**
 * Push a complete application's checkout to its own private GitHub repository
 * through the environment's authenticated `gh` CLI: detect the owner, create
 * the repository when it does not exist yet, wire the `origin` remote, and
 * push the current branch.
 */
export async function githubPush(options: GithubPushOptions): Promise<GithubPushReport> {
  const { appPath, signal } = options
  const run = options.run ?? defaultRunner
  const spawnRecord = await readSpawnRecord(appPath, signal)
  if (spawnRecord === null) {
    throw new Error(`not a spawned factory app: no ${SPAWN_RECORD_NAME} in ${appPath}`)
  }
  const app = basename(appPath)
  await requireCleanCheckout(appPath, signal)
  const env: NodeJS.ProcessEnv = { ...process.env }
  const owner = (options.owner?.trim() || (await runRequired(run, 'gh', ['api', 'user', '--jq', '.login'], appPath, env, 'resolving the GitHub owner')).stdout.trim())
  if (owner.length === 0) throw new Error('resolving the GitHub owner failed: the `gh` CLI returned an empty login')
  const repo = options.repo?.trim() || sanitizeRepoName(app)
  const full = `${owner}/${repo}`
  const exists = await runProbe(run, 'gh', ['repo', 'view', full, '--json', 'name', '--jq', '.name'], appPath, env)
  if (!exists) {
    await runRequired(run, 'gh', ['repo', 'create', full, '--private'], appPath, env, `creating ${full}`)
  }
  const branch = (await runRequired(run, 'git', ['rev-parse', '--abbrev-ref', 'HEAD'], appPath, env, 'resolving the current branch')).stdout.trim()
  const hasOrigin = await runProbe(run, 'git', ['remote', 'get-url', 'origin'], appPath, env)
  if (!hasOrigin) {
    await runRequired(run, 'git', ['remote', 'add', 'origin', `https://github.com/${full}.git`], appPath, env, `adding the origin remote for ${full}`)
  }
  await runRequired(run, 'git', ['push', '-u', 'origin', 'HEAD'], appPath, env, `pushing ${full}`)
  return {
    app,
    repo: full,
    url: `https://github.com/${full}`,
    branch,
    created: !exists,
  }
}
