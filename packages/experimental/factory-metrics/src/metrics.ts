/**
 * Factory metrics: every spawned application's loop telemetry derived from
 * its own committed files and git history — milestone progress, red-attempt
 * streak, commit count, age, and time-to-green — plus the aggregate over the
 * whole factory. The metrics layer keeps no state of its own.
 * @module @deepseek-ai/dsh-experimental-factory-metrics/metrics
 */

import type { Dirent } from 'node:fs'
import { readFile, readdir } from 'node:fs/promises'
import { basename, join } from 'node:path'
import {
  GOAL_FILE_NAME,
  LOOP_STATE_NAME,
  SPAWN_RECORD_NAME,
  parseGoal,
  runGit,
  type GoalMilestone,
  type ParsedGoal,
} from '@deepseek-ai/dsh-experimental-factory'
import { deriveStatus, type AppStatus, type SkippedApp } from '@deepseek-ai/dsh-experimental-factory-catalog'

export type { AppStatus, SkippedApp }

/** A JSON-parsed spawn record as the metrics layer reads it. */
export interface MetricsSpawnRecord {
  /** ISO timestamp of the spawn. */
  readonly createdAt: string
  /** Reserved localhost port for the clone's web profile. */
  readonly port?: number
}

/** One spawned application's derived loop telemetry. */
export interface AppMetrics {
  /** The app's directory name. */
  readonly name: string
  /** Absolute path of the app directory. */
  readonly appPath: string
  /** Derived lifecycle status. */
  readonly status: AppStatus
  /** Milestones whose Mutation commit exists in history. */
  readonly milestonesCompleted: number
  /** Total milestones the goal defines. */
  readonly milestonesTotal: number
  /** Consecutive red gate attempts on the current milestone. */
  readonly attemptStreak: number
  /** Commits since the spawn baseline, inclusive. */
  readonly commits: number
  /** ISO timestamp of the spawn. */
  readonly spawnedAt: string
  /** ISO timestamp of the newest Mutation commit, when one exists. */
  readonly lastGreenAt?: string
  /** Whole days since the spawn, at least 0. */
  readonly ageDays: number
  /** Milliseconds from spawn to the newest Mutation commit, when one exists. */
  readonly timeToGreenMs?: number
}

/** What one metrics scan produced. */
export interface MetricsReport {
  /** Readable spawned applications, sorted by name. */
  readonly entries: readonly AppMetrics[]
  /** App directories that could not be read, with reasons. */
  readonly skipped: readonly SkippedApp[]
}

/** The aggregate over one scan: the factory's health at a glance. */
export interface MetricsAggregate {
  /** Applications scanned successfully. */
  readonly apps: number
  /** Applications whose goal is complete. */
  readonly complete: number
  /** Applications mid-loop. */
  readonly inProgress: number
  /** Applications paused by a coach. */
  readonly paused: number
  /** Mean time from spawn to the newest Mutation commit, when any app has one. */
  readonly avgTimeToGreenMs?: number
}

/** The goal's final milestone; parseGoal guarantees the tuple is non-empty. */
function lastMilestone(goal: ParsedGoal): GoalMilestone {
  return goal.milestones.reduce((_, milestone) => milestone)
}

/** Read and parse the spawn record; undefined when absent or unreadable. */
async function readRecord(appPath: string, signal?: AbortSignal): Promise<MetricsSpawnRecord | undefined> {
  const raw = await readFile(join(appPath, SPAWN_RECORD_NAME), { encoding: 'utf8', signal }).catch(
    () => undefined,
  )
  if (raw === undefined) return undefined
  return JSON.parse(raw) as MetricsSpawnRecord
}

/** Milestone numbers whose `Mutation: M<n>` commit exists in history. */
export async function completedMilestones(appPath: string, signal?: AbortSignal): Promise<number[]> {
  const subjects = await runGit(appPath, ['log', '--format=%s'], signal)
  const ids = new Set<number>()
  for (const match of subjects.matchAll(/^Mutation: M(\d+)/gm)) ids.add(Number(match[1]))
  return [...ids].sort((a, b) => a - b)
}

/** ISO timestamp of the newest Mutation commit, or undefined when none exists. */
export async function lastGreenAt(appPath: string, signal?: AbortSignal): Promise<string | undefined> {
  const found = await runGit(appPath, ['log', '--grep', 'Mutation:', '--format=%cI', '-1'], signal).catch(
    (error: unknown): string | null => {
      // An unborn branch (no commits yet) has no green timestamp, not an error.
      if (String(error).includes('does not have any commits yet')) return null
      throw error
    },
  )
  if (found === null) return undefined
  const stamp = found.trim()
  return stamp.length === 0 ? undefined : stamp
}

/** Whole days between two ISO timestamps, at least 0. */
export function ageDays(spawnedAt: string, now: string): number {
  const spawned = Date.parse(spawnedAt)
  if (Number.isNaN(spawned)) return 0
  return Math.max(0, Math.floor((Date.parse(now) - spawned) / 86_400_000))
}

/** Derive one app's loop telemetry from its own files and git history. */
export async function deriveAppMetrics(appPath: string, signal?: AbortSignal): Promise<AppMetrics> {
  const record = await readRecord(appPath, signal)
  if (record === undefined) {
    throw new Error(`not a spawned factory app: no ${SPAWN_RECORD_NAME} in ${appPath}`)
  }
  const goal = parseGoal(await readFile(join(appPath, GOAL_FILE_NAME), { encoding: 'utf8', signal }))
  const rawState = await readFile(join(appPath, LOOP_STATE_NAME), { encoding: 'utf8', signal }).catch(
    () => null,
  )
  const state = rawState === null
    ? { attempts: 0, lastGreenCommit: '' }
    : (JSON.parse(rawState) as { attempts: number; lastGreenCommit: string })
  const last = lastMilestone(goal)
  const status = await deriveStatus(appPath, `M${last.id} ${last.title}`, signal)
  const done = await completedMilestones(appPath, signal)
  const commits = await runGit(appPath, ['rev-list', '--count', 'HEAD'], signal)
  const green = await lastGreenAt(appPath, signal)
  return {
    name: basename(appPath),
    appPath,
    status,
    milestonesCompleted: done.length,
    milestonesTotal: goal.milestones.length,
    attemptStreak: state.attempts,
    commits: Number.parseInt(commits, 10),
    spawnedAt: record.createdAt,
    ...(green === undefined ? {} : { lastGreenAt: green }),
    ageDays: ageDays(record.createdAt, new Date().toISOString()),
    ...(green === undefined ? {} : { timeToGreenMs: Math.max(0, Date.parse(green) - Date.parse(record.createdAt)) }),
  }
}

/** Aggregate one scan into the factory's health at a glance. */
export function aggregate(entries: readonly AppMetrics[]): MetricsAggregate {
  const timings = entries
    .map(entry => entry.timeToGreenMs)
    .filter((value): value is number => value !== undefined)
  return {
    apps: entries.length,
    complete: entries.filter(entry => entry.status === 'complete').length,
    inProgress: entries.filter(entry => entry.status === 'in-progress').length,
    paused: entries.filter(entry => entry.status === 'paused').length,
    ...(timings.length === 0 ? {} : { avgTimeToGreenMs: Math.round(timings.reduce((sum, value) => sum + value, 0) / timings.length) }),
  }
}

/** Scan the apps root and derive every spawned application's metrics. */
export async function scanMetrics(appsDir: string, signal?: AbortSignal): Promise<MetricsReport> {
  const dirents = await readdir(appsDir, { withFileTypes: true }).catch((): Dirent[] => [])
  const entries: AppMetrics[] = []
  const skipped: SkippedApp[] = []
  for (const dirent of dirents.filter(item => item.isDirectory()).sort((a, b) => a.name.localeCompare(b.name))) {
    try {
      entries.push(await deriveAppMetrics(join(appsDir, dirent.name), signal))
    } catch (error) {
      skipped.push({ name: dirent.name, reason: String(error) })
    }
  }
  return { entries, skipped }
}
