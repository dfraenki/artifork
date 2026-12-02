/**
 * The scheduler's engine: on a fixed interval, derive the in-progress tools
 * and drop one tick message into each tool's relay inbox through an injected
 * sender. The sender defaults to the factory's own `sendMotherMessage`, so a
 * tick is an ordinary mother-to-clone message every rule of the relay
 * applies to; per-tool failures never break the sweep.
 * @module @artifork/experimental-factory-schedule/scheduler
 */

import { sendMotherMessage } from '@artifork/experimental-factory'
import { tickMessage, tickTargets, type TickTarget } from './tick.ts'

/** Injected delivery: write one mother-to-clone message into the clone's inbox. */
export type TickSender = (clonePath: string, text: string) => Promise<unknown>

/** Options for one scheduler instance. */
export interface SchedulerOptions {
  /** Directory whose subdirectories are spawned tools. */
  readonly appsDir: string
  /** Interval between sweeps in milliseconds; one sweep also runs immediately. */
  readonly intervalMs: number
  /** Overridable for tests; production always writes real relay messages. */
  readonly send?: TickSender
}

/** One running scheduler: call {@link SchedulerHandle.stop} to dispose it. */
export interface SchedulerHandle {
  /** Stop the interval; the immediate sweep already in flight finishes. */
  readonly stop: () => void
}

/** Run one sweep: tick every in-progress tool, never throwing on a failed send. */
export async function sweep(options: { appsDir: string; send: TickSender; signal?: AbortSignal }): Promise<readonly TickTarget[]> {
  const targets = await tickTargets(options.appsDir, options.signal)
  for (const target of targets) {
    await options.send(target.appPath, tickMessage(target)).catch(() => undefined)
  }
  return targets
}

/** Start the scheduler: one immediate sweep, then one per interval. */
export function startScheduler(options: SchedulerOptions): SchedulerHandle {
  const send = options.send ?? sendMotherMessage
  void sweep({ appsDir: options.appsDir, send })
  const timer = setInterval(() => {
    void sweep({ appsDir: options.appsDir, send })
  }, options.intervalMs)
  return {
    stop: () => {
      clearInterval(timer)
    },
  }
}
