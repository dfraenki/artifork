/**
 * Event-driven triggers: a watched drop directory where any file named
 * `<tool>.trigger` wakes exactly that tool with an ordinary mother-to-clone
 * relay message — the same tick delivery the interval scheduler uses, fired
 * by an event (a CI failure, a new issue, an external change) instead of a
 * timer. One trigger file is one wake: it is consumed after processing, so a
 * trigger can never refire. Pure file, directory, and relay operations.
 * @module @artifork/experimental-factory-schedule/triggers
 */

import { mkdirSync, watch, type FSWatcher } from 'node:fs'
import { readdir, readFile, rm } from 'node:fs/promises'
import { join } from 'node:path'
import { sendMotherMessage } from '@artifork/experimental-factory'
import { scanApps, type CatalogEntry } from '@artifork/experimental-factory-catalog'
import type { TickSender } from './scheduler.ts'

/** The watched drop directory, relative to the factory checkout. */
export const TRIGGERS_DIR = '.factory/triggers'

/** Suffix that marks a drop file as a wake request for the named tool. */
export const TRIGGER_SUFFIX = '.trigger'

/** Characters of trigger reason text carried into the relay message. */
export const TRIGGER_REASON_MAX_CHARS = 2000

/** How long drop events coalesce before one consuming sweep runs. */
export const TRIGGER_DEBOUNCE_MS = 100

/** The tool directory-name rule a trigger file's stem must satisfy. */
const TRIGGER_NAME_PATTERN = /^[A-Za-z0-9][A-Za-z0-9._-]*$/

/** One parsed trigger request: the tool to wake and its optional reason. */
export interface TriggerRequest {
  /** The tool's spawned directory name (the trigger file's stem). */
  readonly name: string
  /** The trigger file's content, trimmed and capped; empty when absent. */
  readonly reason: string
}

/** What one consuming sweep did with each trigger file it saw; non-trigger files are ignored. */
export type TriggerOutcome = 'delivered' | 'skipped' | 'invalid'

/** Parse one drop file's name and content; `undefined` when it is not a trigger. */
export function parseTriggerRequest(fileName: string, content: string): TriggerRequest | undefined {
  if (!fileName.endsWith(TRIGGER_SUFFIX)) return undefined
  const name = fileName.slice(0, -TRIGGER_SUFFIX.length)
  if (!TRIGGER_NAME_PATTERN.test(name)) return undefined
  return { name, reason: content.trim().slice(0, TRIGGER_REASON_MAX_CHARS) }
}

/** Compose the event-trigger tick: an ordinary mother-to-clone steering message. */
export function triggerMessage(name: string, milestone: number, milestonesTotal: number, reason: string): string {
  const lines = [
    `EVENT TRIGGER TICK for ${name}: the factory's watcher woke you on an external trigger.`,
    `You are on M${String(milestone)}/${String(milestonesTotal)}.`,
  ]
  if (reason.length > 0) lines.push(`Trigger reason: ${reason}`)
  lines.push('Read any pending mother steering first, then continue your mutation: run the next checkpoint rounds (mutation_run) toward the current milestone.')
  return lines.join(' ')
}

/** Consume one trigger file so its wake can never refire; a vanished file is already consumed. */
async function consumeTrigger(triggersDir: string, fileName: string): Promise<void> {
  await rm(join(triggersDir, fileName), { force: true }).catch(() => undefined)
}

/**
 * Process one trigger file: deliver the wake to the named in-progress tool and
 * consume the file whatever happened — unknown tools, non-mutating tools,
 * broken relays, and malformed names are consumed silently, so a stale or
 * broken trigger never wedges the watcher.
 */
export async function processTriggerFile(triggersDir: string, fileName: string, appsDir: string, send: TickSender, signal?: AbortSignal): Promise<TriggerOutcome | undefined> {
  if (!fileName.endsWith(TRIGGER_SUFFIX)) return undefined
  let content = ''
  try {
    content = await readFile(join(triggersDir, fileName), 'utf8')
  } catch {
    return 'invalid'
  }
  const request = parseTriggerRequest(fileName, content)
  if (request === undefined) {
    await consumeTrigger(triggersDir, fileName)
    return 'invalid'
  }
  const report = await scanApps(appsDir, signal)
  const entry = report.entries.find((candidate: CatalogEntry) => candidate.name === request.name)
  if (entry === undefined || entry.status !== 'in-progress') {
    await consumeTrigger(triggersDir, fileName)
    return 'skipped'
  }
  await send(entry.appPath, triggerMessage(entry.name, entry.milestone, entry.milestonesTotal, request.reason)).catch(() => undefined)
  await consumeTrigger(triggersDir, fileName)
  return 'delivered'
}

/** Run one consuming sweep over the drop directory; a missing directory is an empty sweep. */
export async function sweepTriggers(triggersDir: string, appsDir: string, send: TickSender, signal?: AbortSignal): Promise<readonly TriggerOutcome[]> {
  const files = await readdir(triggersDir).catch(() => [] as string[])
  const outcomes: TriggerOutcome[] = []
  for (const fileName of files) {
    const outcome = await processTriggerFile(triggersDir, fileName, appsDir, send, signal)
    if (outcome !== undefined) outcomes.push(outcome)
  }
  return outcomes
}

/** One running trigger watcher: call {@link TriggerWatcherHandle.stop} to dispose it. */
export interface TriggerWatcherHandle {
  /** Stop watching; the consuming sweep already in flight finishes. */
  readonly stop: () => void
}

/** Options for one trigger watcher, overridable for tests. */
export interface TriggerWatcherOptions {
  /** The watched drop directory; created when missing. */
  readonly triggersDir: string
  /** Directory whose subdirectories are spawned tools. */
  readonly appsDir: string
  /** Overridable for tests; production always writes real relay messages. */
  readonly send?: TickSender
  /** Drop-event coalescing window; {@linkcode TRIGGER_DEBOUNCE_MS} when omitted. */
  readonly debounceMs?: number
}

/** Start the trigger watcher: one consuming sweep, then one per debounced drop event. */
export function startTriggerWatcher(options: TriggerWatcherOptions): TriggerWatcherHandle {
  const send = options.send ?? sendMotherMessage
  const debounceMs = options.debounceMs ?? TRIGGER_DEBOUNCE_MS
  let timer: ReturnType<typeof setTimeout> | undefined
  let watcher: FSWatcher | undefined
  try {
    mkdirSync(options.triggersDir, { recursive: true })
    watcher = watch(options.triggersDir, { recursive: false }, () => {
      if (timer !== undefined) return
      timer = setTimeout(() => {
        timer = undefined
        void sweepTriggers(options.triggersDir, options.appsDir, send)
      }, debounceMs)
    })
    watcher.on('error', () => undefined)
  } catch {
    watcher = undefined
  }
  void sweepTriggers(options.triggersDir, options.appsDir, send)
  return {
    stop: () => {
      if (timer !== undefined) {
        clearTimeout(timer)
        timer = undefined
      }
      watcher?.close()
      watcher = undefined
    },
  }
}
