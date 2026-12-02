/**
 * The workshop's live channel: one server-sent-events stream per tool that
 * pushes a full snapshot (the derived mission model plus both relay mailboxes,
 * the same facts the GET endpoints return) whenever the clone's mutation home
 * changes or the coach pause flag flips, with keepalive pings in between; when
 * no watcher could attach at all, the keepalive pushes snapshots instead so
 * the stream stays self-healing. Watch-root failures and snapshot errors
 * degrade gracefully. Pure mechanics; no state of its own.
 * @module @artifork/experimental-factory-projects/events
 */

import { watch, type FSWatcher } from 'node:fs'
import { dirname, join } from 'node:path'
import { MUTATION_HOME_NAME, PAUSE_FLAG_NAME, peekRelay, type RelayMessage } from '@artifork/experimental-factory'
import { listSkillProposals, type SkillProposal } from './skills.ts'
import { buildMission, type MissionModel } from './mission.ts'

/** How often the stream pings (or, degraded, pushes a snapshot) between changes. */
export const TOOL_EVENTS_KEEPALIVE_MS = 15000

/** How long watch events coalesce before one snapshot is derived and pushed. */
export const TOOL_EVENTS_DEBOUNCE_MS = 250

/** The response headers of one tool events stream. */
export const TOOL_EVENTS_HEADERS = {
  'content-type': 'text/event-stream; charset=utf-8',
  'cache-control': 'no-store',
  'x-accel-buffering': 'no',
} as const

/** One pushed snapshot: the mission model plus both relay mailboxes. */
export interface ToolSnapshot {
  /** The derived mission model (milestones, pause, attempts, commits). */
  readonly mission: MissionModel
  /** Pending mother-to-clone messages, oldest first. */
  readonly inbox: readonly RelayMessage[]
  /** Pending clone-to-mother replies, oldest first. */
  readonly outbox: readonly RelayMessage[]
  /** The clone's pending skill proposals, newest content first. */
  readonly proposals: readonly SkillProposal[]
}

/** The tunable timings of one events stream, overridable for tests. */
export interface ToolEventsOptions {
  /** Keepalive snapshot period; {@linkcode TOOL_EVENTS_KEEPALIVE_MS} when omitted. */
  readonly keepaliveMs?: number
  /** Watch-event coalescing window; {@linkcode TOOL_EVENTS_DEBOUNCE_MS} when omitted. */
  readonly debounceMs?: number
}

/** Swallow watcher errors: a deleted watch root only means nothing more to report. */
export function swallowWatcherError(): void {}

/** Attach one change watcher; `undefined` when the directory cannot be watched at all. */
function watchDirectory(directory: string, onChange: () => void): FSWatcher | undefined {
  try {
    const watcher = watch(directory, { recursive: true }, onChange)
    watcher.on('error', swallowWatcherError)
    return watcher
  } catch {
    return undefined
  }
}

/**
 * Open one tool's events stream: an initial snapshot, debounced snapshots on
 * mutation-home and coach-flag changes, and periodic keepalive snapshots. The
 * stream ends (cleanly closed) when the request aborts or the body is canceled.
 */
export function createToolEventStream(clonePath: string, signal: AbortSignal, options?: ToolEventsOptions): ReadableStream<Uint8Array> {
  const keepaliveMs = options?.keepaliveMs ?? TOOL_EVENTS_KEEPALIVE_MS
  const debounceMs = options?.debounceMs ?? TOOL_EVENTS_DEBOUNCE_MS
  const encoder = new TextEncoder()
  const watchers: FSWatcher[] = []
  let closed = false
  let controller!: ReadableStreamDefaultController<Uint8Array>
  let keepalive: ReturnType<typeof setInterval> | undefined
  let timer: ReturnType<typeof setTimeout> | undefined
  let coachesWatched = false
  let chain: Promise<void> = Promise.resolve()

  const push = (text: string): void => {
    if (closed) return
    controller.enqueue(encoder.encode(text))
  }

  const enqueueSnapshot = (): void => {
    chain = chain.then(async () => {
      const [peek, mission, proposals] = await Promise.all([peekRelay(clonePath), buildMission(clonePath), listSkillProposals(clonePath)])
      push(`event: snapshot\ndata: ${JSON.stringify({ mission, inbox: peek.inbox, outbox: peek.outbox, proposals } satisfies ToolSnapshot)}\n\n`)
    }).catch(() => undefined)
  }

  const schedule = (): void => {
    if (timer !== undefined) return
    timer = setTimeout(() => {
      timer = undefined
      enqueueSnapshot()
    }, debounceMs)
  }

  const ensureCoachesWatch = (): void => {
    if (coachesWatched) return
    const watcher = watchDirectory(join(clonePath, dirname(PAUSE_FLAG_NAME)), schedule)
    if (watcher !== undefined) {
      watchers.push(watcher)
      coachesWatched = true
    }
  }

  const close = (): void => {
    if (closed) return
    closed = true
    clearTimeout(timer)
    clearInterval(keepalive)
    for (const watcher of watchers.splice(0)) watcher.close()
    try {
      controller.close()
    } catch {
      // Cancellation already closed the controller on the stream's side.
    }
  }

  const mutationWatcher = watchDirectory(join(clonePath, MUTATION_HOME_NAME), schedule)
  if (mutationWatcher !== undefined) watchers.push(mutationWatcher)
  ensureCoachesWatch()
  signal.addEventListener('abort', close, { once: true })

  return new ReadableStream<Uint8Array>({
    start(streamController) {
      controller = streamController
      keepalive = setInterval(() => {
        ensureCoachesWatch()
        if (watchers.length === 0) {
          enqueueSnapshot()
          return
        }
        push(': ping\n\n')
      }, keepaliveMs)
      enqueueSnapshot()
    },
    cancel() {
      close()
    },
  })
}
