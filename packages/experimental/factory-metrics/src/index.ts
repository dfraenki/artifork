/**
 * Model-facing metrics tool for the factory mother: `factory_metrics` reports
 * every spawned application's loop telemetry — milestone progress, red-attempt
 * streak, commit count, age, time-to-green — and the factory-wide aggregate,
 * plus a `/factory/metrics.json` snapshot when the web server runs. Factory
 * side only: a clone never reports its own telemetry to itself.
 * @module @deepseek-ai/dsh-experimental-factory-metrics
 */

import { existsSync } from 'node:fs'
import { join } from 'node:path'
import type { Context } from '@deepseek-ai/cordis'
import z from '@deepseek-ai/schemastery'
import type { ContentBlock } from '@deepseek-ai/dsh-llm'
import { defineTool } from '@deepseek-ai/dsh-tools'
import { SPAWN_RECORD_NAME } from '@deepseek-ai/dsh-experimental-factory'
import type { AppMetrics, MetricsReport } from './metrics.ts'
import { aggregate, scanMetrics } from './metrics.ts'
import { registerMetricsWeb } from './web.ts'

export const name = 'factory-metrics'
export const inject = ['tools', 'systemPrompt']

/** Telemetry policy for the metrics tool. */
export interface Config {
  /** The factory checkout the tool serves; defaults to the process working directory. */
  repositoryPath?: string
  /** Directory whose subdirectories are spawned applications; relative to repositoryPath. */
  appsDir?: string
}

/** Schemastery configuration for the metrics tool. */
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
  if (repositoryPath.length === 0) throw new Error('factory-metrics repositoryPath must not be empty')
  const appsDir = (config.appsDir?.trim() ?? 'apps')
  if (appsDir.length === 0) throw new Error('factory-metrics appsDir must not be empty')
  return { repositoryPath, appsDir: join(repositoryPath, appsDir) }
}

const METRICS_OUTPUT_PROPERTIES = {
  entries: { type: 'array', description: 'Per-app loop telemetry: progress, attempt streak, commits, age, time-to-green.' },
  skipped: { type: 'array', description: 'App directories that could not be read, with reasons.' },
  aggregate: {
    type: 'object',
    additionalProperties: false,
    description: 'The factory-wide aggregate: counts per status and average time-to-green.',
    properties: {
      apps: { type: 'number', description: 'Applications scanned successfully.' },
      complete: { type: 'number', description: 'Applications whose goal is complete.' },
      inProgress: { type: 'number', description: 'Applications mid-loop.' },
      paused: { type: 'number', description: 'Applications paused by a coach.' },
      avgTimeToGreenMs: { type: 'number', description: 'Mean time from spawn to the newest Mutation commit, when any app has one.' },
    },
  },
} as const

/** Render one metrics report as plain text lines. */
export function renderMetrics(report: MetricsReport): ContentBlock[] {
  if (report.entries.length === 0 && report.skipped.length === 0) {
    return [{ type: 'text', text: 'No metrics yet: no spawned applications under the configured apps directory.' }]
  }
  const lines = report.entries.map(entry =>
    `- ${entry.name}: ${entry.status}, M${entry.milestonesCompleted}/${entry.milestonesTotal} done, streak ${entry.attemptStreak}, ${entry.commits} commits, ${entry.ageDays}d old${entry.timeToGreenMs === undefined ? '' : `, green in ${Math.round(entry.timeToGreenMs / 1000)}s`}`)
  for (const item of report.skipped) lines.push(`- ${item.name}: SKIPPED (${item.reason})`)
  const total = aggregate(report.entries)
  lines.push(`- TOTAL: ${total.apps} apps (${total.complete} complete, ${total.inProgress} in progress, ${total.paused} paused)${total.avgTimeToGreenMs === undefined ? '' : `, avg green ${Math.round(total.avgTimeToGreenMs / 1000)}s`}`)
  return [{ type: 'text', text: `Artifork factory metrics:\n${lines.join('\n')}` }]
}

/** Render one app's metrics row; shared by tests and the tool path. */
export function renderAppMetrics(entry: AppMetrics): string {
  return `${entry.name}: ${entry.status}, M${entry.milestonesCompleted}/${entry.milestonesTotal}`
}

/** Register the factory-side metrics policy and tool; inert inside a clone. */
export function apply(ctx: Context, config: Config): void {
  const resolved = resolveConfig(config)
  if (existsSync(join(resolved.repositoryPath, SPAWN_RECORD_NAME))) return
  ctx.systemPrompt.section({
    name: 'metrics:policy',
    order: ctx.systemPrompt.getSectionOrder('TOOL_FACTORY_METRICS'),
    text: 'The factory_metrics tool reports loop telemetry the catalog does not carry: per-application milestone progress, red-attempt streak, commit count, age, and time-to-green, plus the factory-wide aggregate. Consult it before spawning (is the factory healthy?), before coaching decisions (a high streak means the loop is stuck), and when the human asks how the factory is doing. Never fabricate numbers: only the tool output counts.',
  })
  ctx.tools.register(defineTool({
    name: 'factory_metrics',
    description: 'Report loop telemetry for every spawned application: progress, attempt streak, commits, age, time-to-green, and the factory-wide aggregate.',
    parameters: {},
    output: {
      schema: {
        type: 'object',
        additionalProperties: false,
        properties: METRICS_OUTPUT_PROPERTIES,
      },
      render: (_args, value) => renderMetrics(value as unknown as MetricsReport),
    },
    async execute(_args, exec) {
      const report = await scanMetrics(resolved.appsDir, exec.signal)
      return {
        entries: report.entries.map(entry => ({ ...entry })),
        skipped: report.skipped.map(item => ({ ...item })),
        aggregate: aggregate(report.entries),
      }
    },
  }))
  ctx.inject(['webServer', 'connection'], (webCtx) => {
    registerMetricsWeb(webCtx, resolved.appsDir)
  })
}
