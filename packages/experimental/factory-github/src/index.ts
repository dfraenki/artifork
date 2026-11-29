/**
 * Model-facing GitHub publishing tool for the factory mother:
 * `factory_github_push` pushes a complete application's checkout to its own
 * private GitHub repository through the environment's authenticated `gh` CLI
 * — creating the repository when needed — so every factory product has a
 * versioned home outside the factory checkout. Factory side only: a clone
 * never pushes itself anywhere.
 * @module @deepseek-ai/dsh-experimental-factory-github
 */

import { existsSync } from 'node:fs'
import { join } from 'node:path'
import type { Context } from '@deepseek-ai/cordis'
import z from '@deepseek-ai/schemastery'
import type { ContentBlock } from '@deepseek-ai/dsh-llm'
import { defineTool } from '@deepseek-ai/dsh-tools'
import { SPAWN_RECORD_NAME } from '@deepseek-ai/dsh-experimental-factory'
import type { CommandRunner, GithubPushOptions, GithubPushReport } from './publish.ts'
import { githubPush } from './publish.ts'

export const name = 'factory-github'
export const inject = ['tools', 'systemPrompt']

/** GitHub publishing policy for the tool. */
export interface Config {
  /** The factory checkout the tool serves; defaults to the process working directory. */
  repositoryPath?: string
}

/** Schemastery configuration for the GitHub publishing tool. */
export const Config: z<Config> = z.object({
  repositoryPath: z.string(),
})

/** Validate defaults even when a caller invokes apply() without Loader normalization. */
export function resolveConfig(config: Config): string {
  const repositoryPath = config.repositoryPath?.trim() ?? process.cwd()
  if (repositoryPath.length === 0) throw new Error('factory-github repositoryPath must not be empty')
  return repositoryPath
}

const PUSH_OUTPUT_PROPERTIES = {
  app: { type: 'string', description: 'The application that was pushed.' },
  repo: { type: 'string', description: 'The owner/repo the checkout was pushed to.' },
  url: { type: 'string', description: 'The GitHub URL of the repository.' },
  branch: { type: 'string', description: 'The branch that was pushed.' },
  created: { type: 'boolean', description: 'Whether the repository had to be created first.' },
} as const

/** Render one push report; the token-free, human-readable outcome. */
export function renderPushReport(report: GithubPushReport): ContentBlock[] {
  const created = report.created ? ' (repository created)' : ''
  return [{
    type: 'text',
    text: `Pushed ${report.app} to ${report.repo} (branch ${report.branch})${created}: ${report.url}`,
  }]
}

/** Validate factory_github_push arguments: appPath plus optional owner/repo. */
export function parsePushArgs(args: unknown): { appPath: string; owner?: string; repo?: string } {
  if (args === null || typeof args !== 'object' || Array.isArray(args)) {
    throw new Error('factory_github_push arguments must be an object')
  }
  const record = args as Record<string, unknown>
  const appPath = record.appPath
  if (typeof appPath !== 'string' || appPath.trim().length === 0) {
    throw new Error('factory_github_push requires a non-empty appPath string')
  }
  const owner = record.owner
  if (owner !== undefined && (typeof owner !== 'string' || owner.trim().length === 0)) {
    throw new Error('factory_github_push owner must be a non-empty string when provided')
  }
  const repo = record.repo
  if (repo !== undefined && (typeof repo !== 'string' || repo.trim().length === 0)) {
    throw new Error('factory_github_push repo must be a non-empty string when provided')
  }
  return {
    appPath,
    ...(owner === undefined ? {} : { owner }),
    ...(repo === undefined ? {} : { repo }),
  }
}

/** Register the factory-side GitHub policy and tool; inert inside a clone. */
export function apply(ctx: Context, config: Config, run?: CommandRunner): void {
  const repositoryPath = resolveConfig(config)
  if (existsSync(join(repositoryPath, SPAWN_RECORD_NAME))) return
  ctx.systemPrompt.section({
    name: 'github:policy',
    order: ctx.systemPrompt.getSectionOrder('TOOL_FACTORY_GITHUB'),
    text: 'The factory_github_push tool publishes a complete application\u2019s checkout to its own private GitHub repository through the environment\u2019s authenticated `gh` CLI \u2014 the owner defaults to the CLI\u2019s login, the name to the sanitized app name, and the repository is created private when it does not exist. Call it only after the application is complete and its live verification is green, and only when the human asked for a GitHub home. Never store, echo, or commit any token: the connection is the environment\u2019s own.',
  })
  ctx.tools.register(defineTool({
    name: 'factory_github_push',
    description: 'Push a complete application\u2019s checkout to its own private GitHub repository through the authenticated `gh` CLI, creating the repository when needed.',
    parameters: {
      appPath: { type: 'string', required: true, description: 'Path of the spawned application directory; it must be complete and a clean checkout.' },
      owner: { type: 'string', description: 'GitHub owner override; defaults to the `gh` CLI\u2019s authenticated login.' },
      repo: { type: 'string', description: 'Repository name override; defaults to the sanitized application name.' },
    },
    output: {
      schema: { type: 'object', additionalProperties: false, properties: PUSH_OUTPUT_PROPERTIES },
      render: (_args, value) => renderPushReport(value as unknown as GithubPushReport),
    },
    async execute(args, exec) {
      const parsed = parsePushArgs(args)
      const options: GithubPushOptions = {
        appPath: parsed.appPath,
        signal: exec.signal,
        ...(parsed.owner === undefined ? {} : { owner: parsed.owner }),
        ...(parsed.repo === undefined ? {} : { repo: parsed.repo }),
        ...(run === undefined ? {} : { run }),
      }
      const report = await githubPush(options)
      return {
        app: report.app,
        repo: report.repo,
        url: report.url,
        branch: report.branch,
        created: report.created,
      }
    },
  }))
}
