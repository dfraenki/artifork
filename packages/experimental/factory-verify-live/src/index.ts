/**
 * Model-facing live-verification tool for the factory mother:
 * `factory_verify_live` probes a clone's running preview on its reserved
 * port, and a green probe is committed as evidence in the app's checkout so
 * the catalog and humans can trust "the app serves", not just "it compiles".
 * Factory side only: a clone never verifies its own preview.
 * @module @deepseek-ai/dsh-experimental-factory-verify-live
 */

import { existsSync } from 'node:fs'
import { join } from 'node:path'
import type { Context } from '@deepseek-ai/cordis'
import z from '@deepseek-ai/schemastery'
import type { ContentBlock } from '@deepseek-ai/dsh-llm'
import { defineTool } from '@deepseek-ai/dsh-tools'
import { SPAWN_RECORD_NAME } from '@deepseek-ai/dsh-experimental-factory'
import type { LiveVerification, VerifyLiveOptions, VerifyLiveReport } from './verify.ts'
import { verifyAndRecord } from './verify.ts'

export const name = 'factory-verify-live'
export const inject = ['tools', 'systemPrompt']

/** Live-verification policy for the tool. */
export interface Config {
  /** The factory checkout the tool serves; defaults to the process working directory. */
  repositoryPath?: string
}

/** Schemastery configuration for the live-verification tool. */
export const Config: z<Config> = z.object({
  repositoryPath: z.string(),
})

/** Validate defaults even when a caller invokes apply() without Loader normalization. */
export function resolveConfig(config: Config): string {
  const repositoryPath = config.repositoryPath?.trim() ?? process.cwd()
  if (repositoryPath.length === 0) throw new Error('factory-verify-live repositoryPath must not be empty')
  return repositoryPath
}

const VERIFY_OUTPUT_PROPERTIES = {
  app: { type: 'string', description: 'The app that was verified.' },
  url: { type: 'string', description: 'The preview URL the probe hit.' },
  httpStatus: { type: 'number', description: 'HTTP status of the main surface; 0 when it never answered.' },
  healthStatus: { type: 'number', description: 'HTTP status of the health endpoint, when the app exposes one.' },
  durationMs: { type: 'number', description: 'Probe round-trip in milliseconds.' },
  ok: { type: 'boolean', description: 'Whether the surface answers green.' },
  error: { type: 'string', description: 'Why the probe failed, when it did.' },
  commit: { type: 'string', description: 'The commit the green evidence was recorded at.' },
  recordPath: { type: 'string', description: 'Path of the committed evidence document, when the probe was green.' },
} as const

/** Render one verification report; the token-free, human-readable outcome. */
export function renderVerification(report: VerifyLiveReport): ContentBlock[] {
  const v = report.verification
  const verdict = v.ok
    ? `GREEN: ${v.app} serves HTTP ${v.httpStatus} at ${v.url} in ${v.durationMs}ms${v.healthStatus === undefined ? '' : ` (health ${v.healthStatus})`}`
    : `RED: ${v.error}`
  const evidence = report.commit === undefined
    ? ''
    : ` Evidence committed at ${report.commit.slice(0, 12)} (${String(report.recordPath)}).`
  return [{ type: 'text', text: `${verdict}${evidence}` }]
}

/** Validate factory_verify_live arguments: appPath plus an optional timeout. */
export function parseVerifyArgs(args: unknown): { appPath: string; timeoutMs?: number } {
  if (args === null || typeof args !== 'object' || Array.isArray(args)) {
    throw new Error('factory_verify_live arguments must be an object')
  }
  const record = args as Record<string, unknown>
  const appPath = record.appPath
  if (typeof appPath !== 'string' || appPath.trim().length === 0) {
    throw new Error('factory_verify_live requires a non-empty appPath string')
  }
  if (record.timeoutMs === undefined) return { appPath }
  if (typeof record.timeoutMs !== 'number' || !Number.isFinite(record.timeoutMs) || record.timeoutMs <= 0) {
    throw new Error('factory_verify_live timeoutMs must be a positive number')
  }
  return { appPath, timeoutMs: record.timeoutMs }
}

/** Register the factory-side policy and tool; inert inside a clone. */
export function apply(ctx: Context, config: Config): void {
  const repositoryPath = resolveConfig(config)
  if (existsSync(join(repositoryPath, SPAWN_RECORD_NAME))) return
  ctx.systemPrompt.section({
    name: 'verify-live:policy',
    order: ctx.systemPrompt.getSectionOrder('TOOL_FACTORY_VERIFY_LIVE'),
    text: 'The factory_verify_live tool checks a clone\u2019s running preview for real: it probes the spawn record\u2019s reserved port and, when the surface answers HTTP 200 with content, commits LIVE_VERIFICATION.json as evidence in the app\u2019s checkout. Call it after a milestone goes green and before publishing: green means the app serves, red means the loop must fix it \u2014 a red probe is reported, never committed. Never claim an app works without this probe passing.',
  })
  ctx.tools.register(defineTool({
    name: 'factory_verify_live',
    description: 'Probe a clone\u2019s running preview on its reserved port; a green probe is committed as LIVE_VERIFICATION.json evidence.',
    parameters: {
      appPath: { type: 'string', required: true, description: 'Path of the spawned application directory; its preview must be running for a green probe.' },
      timeoutMs: { type: 'number', description: 'Probe budget in milliseconds; defaults to 5000.' },
    },
    output: {
      schema: { type: 'object', additionalProperties: false, properties: VERIFY_OUTPUT_PROPERTIES },
      render: (_args, value) => {
        const flat = value as unknown as LiveVerification & { commit?: string; recordPath?: string }
        return renderVerification({
          verification: flat,
          ...(flat.commit === undefined ? {} : { commit: flat.commit }),
          ...(flat.recordPath === undefined ? {} : { recordPath: flat.recordPath }),
        })
      },
    },
    async execute(args, exec) {
      const parsed = parseVerifyArgs(args)
      const options: VerifyLiveOptions = {
        appPath: parsed.appPath,
        signal: exec.signal,
        ...(parsed.timeoutMs === undefined ? {} : { timeoutMs: parsed.timeoutMs }),
      }
      const report = await verifyAndRecord(options)
      return {
        app: report.verification.app,
        url: report.verification.url,
        httpStatus: report.verification.httpStatus,
        ...(report.verification.healthStatus === undefined ? {} : { healthStatus: report.verification.healthStatus }),
        durationMs: report.verification.durationMs,
        ok: report.verification.ok,
        ...(report.verification.error === undefined ? {} : { error: report.verification.error }),
        ...(report.commit === undefined ? {} : { commit: report.commit }),
        ...(report.recordPath === undefined ? {} : { recordPath: report.recordPath }),
      }
    },
  }))
}
