/**
 * Model-facing projects plugin: it wires the human-facing projects surface
 * (the two-level home at /factory/projects and the per-tool workshop with the
 * Code/Preview toggle) into the composition's web server, and tells the model
 * the surface exists so it can point the human at it. Factory-side only: the
 * birth form refuses to spawn from a clone checkout.
 * @module @artifork/experimental-factory-projects
 */

import { join } from 'node:path'
import type { Context } from '@artifork/cordis'
import z from '@artifork/schemastery'
import type {} from '@artifork/system-prompt'
import { registerProjectsWeb } from './web.ts'

export { PROJECTS_JSON_PATH, PROJECTS_PAGE_PATH, WORKSHOP_NEW_PATH, WORKSHOP_PREFIX_PATH } from './web.ts'
export type { ProjectView, ProjectsViewModel, ToolView } from './projects.ts'
export { projectsView } from './projects.ts'

export const name = 'factory-projects'
export const inject = ['systemPrompt']

/** Deployment policy for the projects surface. */
export interface Config {
  /** The factory checkout the surface serves; defaults to the process working directory. */
  repositoryPath?: string
  /** Directory whose subdirectories are spawned tools; relative to repositoryPath. */
  appsDir?: string
}

/** Schemastery configuration for the projects surface. */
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
  if (repositoryPath.length === 0) throw new Error('factory-projects repositoryPath must not be empty')
  const appsDir = config.appsDir?.trim() ?? 'apps'
  if (appsDir.length === 0) throw new Error('factory-projects appsDir must not be empty')
  return { repositoryPath, appsDir: join(repositoryPath, appsDir) }
}

/** Register the projects web surface and the model-facing pointer to it. */
export function apply(ctx: Context, config: Config): void {
  const resolved = resolveConfig(config)
  ctx.systemPrompt.section({
    name: 'factory:projects',
    order: ctx.systemPrompt.getSectionOrder('TOOL_SPAWN') + 1,
    text: 'The human-facing projects surface lives at /factory/projects on the web GUI origin: every project (factory) groups the tools (clones) born inside it, each tool opens a workshop whose chat is that tool\'s dedicated mother session beside a Code/Preview stage, and the birth form POSTs to /factory/tools. When the human asks where to see or open the tools, point there instead of describing paths.',
  })
  ctx.inject(['webServer', 'connection'], () => {
    const sessions = Reflect.get(ctx, 'sessionController') as Parameters<typeof registerProjectsWeb>[1]['sessions']
    registerProjectsWeb(ctx, {
      repositoryPath: resolved.repositoryPath,
      appsDir: resolved.appsDir,
      ...(sessions === undefined ? {} : { sessions }),
    })
  })
}
