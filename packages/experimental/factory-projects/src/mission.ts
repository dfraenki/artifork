/**
 * The workshop's mission panel data, derived read-only from each clone's own
 * files and git history: the parsed goal's milestones positioned against the
 * loop state, the human pause flag, the recent commit story, and the working
 * diff against the last green commit. Pure derivation; no state of its own.
 * @module @artifork/experimental-factory-projects/mission
 */

import { mkdir, readFile, rm, writeFile } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import {
  GOAL_FILE_NAME,
  LOOP_STATE_NAME,
  MUTATION_HOME_NAME,
  PAUSE_FLAG_NAME,
  loadLoopState,
  parseGoal,
  runGit,
} from '@artifork/experimental-factory'

/** How many recent commits the mission panel shows. */
export const COMMITS_MAX = 12

/** Maximum diff lines the changes pane carries before it truncates visibly. */
export const DIFF_MAX_LINES = 600

/** One goal milestone positioned against the loop state. */
export interface MissionMilestone {
  /** Milestone number from the goal file. */
  readonly id: number
  /** Milestone title from the goal file. */
  readonly title: string
  /** `done` (behind the loop position), `current`, or `pending`. */
  readonly status: 'done' | 'current' | 'pending'
}

/** One recent clone commit, for the changes pane's story. */
export interface MissionCommit {
  /** Abbreviated commit hash. */
  readonly sha: string
  /** Commit subject. */
  readonly subject: string
  /** Commit date. */
  readonly at: string
}

/** The clone's spending contract, derived from its BUDGET file and loop state. */
export interface BudgetModel {
  /** Attempt ceiling from the budget, when the birth set one. */
  readonly maxAttempts?: number
  /** Wall-time ceiling in minutes from the budget, when the birth set one. */
  readonly maxMinutes?: number
  /** Attempts already spent on the current milestone. */
  readonly attempts: number
  /** Whole minutes since the clone's birth commit. */
  readonly minutes: number
  /** Whether any ceiling is already reached. */
  readonly exceeded: boolean
}

/** The clone's BUDGET file, read from its home; malformed files are no budget. */
export function buildBudgetState(raw: string | null, attempts: number, birthAt: string | undefined, now: Date): BudgetModel | undefined {
  if (raw === null) return undefined
  let parsed: { maxAttempts?: unknown; maxMinutes?: unknown }
  try {
    parsed = JSON.parse(raw) as { maxAttempts?: unknown; maxMinutes?: unknown }
  } catch {
    return undefined
  }
  const limit = (value: unknown): number | undefined =>
    typeof value === 'number' && Number.isSafeInteger(value) && value > 0 ? value : undefined
  const maxAttempts = limit(parsed.maxAttempts)
  const maxMinutes = limit(parsed.maxMinutes)
  if (maxAttempts === undefined && maxMinutes === undefined) return undefined
  const birth = birthAt === undefined ? undefined : new Date(birthAt)
  const minutes = birth === undefined || Number.isNaN(birth.getTime()) ? 0 : Math.max(0, Math.floor((now.getTime() - birth.getTime()) / 60000))
  return {
    ...(maxAttempts === undefined ? {} : { maxAttempts }),
    ...(maxMinutes === undefined ? {} : { maxMinutes }),
    attempts,
    minutes,
    exceeded: (maxAttempts !== undefined && attempts >= maxAttempts) || (maxMinutes !== undefined && minutes >= maxMinutes),
  }
}

/** Everything the workshop's mission bar and changes pane need. */
export interface MissionModel {
  /** Whether the human pause flag is present. */
  readonly paused: boolean
  /** The pause flag's stated reason, when paused. */
  readonly pauseReason?: string
  /** Milestone the loop sits on. */
  readonly milestone: number
  /** Total milestones the goal defines. */
  readonly milestonesTotal: number
  /** Consecutive red attempts on the current milestone. */
  readonly attempts: number
  /** Commit the loop last verified green. */
  readonly lastGreenCommit: string
  /** Every goal milestone with its derived status, in goal order. */
  readonly milestones: readonly MissionMilestone[]
  /** The most recent commits, newest first. */
  readonly commits: readonly MissionCommit[]
  /** The clone's budget state, when its birth set one. */
  readonly budget?: BudgetModel
}

/** Parse one `git log --pretty=format:'%h%x1f%s%x1f%ci'` body; malformed lines are skipped. */
export function parseCommitLog(raw: string): MissionCommit[] {
  return raw.split('\n').flatMap(line => {
    const parts = line.split('\u001f')
    return parts.length >= 3 ? [{ sha: parts[0] as string, subject: parts[1] as string, at: parts[2] as string }] : []
  })
}

/** Cap a patch to the changes pane's line budget, truncating visibly. */
export function capDiff(patch: string): { patch: string; truncated: boolean } {
  const lines = patch.split('\n')
  if (lines.length <= DIFF_MAX_LINES) return { patch, truncated: false }
  return { patch: lines.slice(0, DIFF_MAX_LINES).join('\n'), truncated: true }
}

/** The human pause flag's state. */
export interface PauseState {
  /** Whether the flag is present. */
  readonly paused: boolean
  /** The flag's stated reason, when present. */
  readonly reason?: string
}

/** Read the clone's human pause flag, or not-paused when absent. */
export async function readPauseState(clonePath: string, signal?: AbortSignal): Promise<PauseState> {
  const raw = await readFile(join(clonePath, PAUSE_FLAG_NAME), { encoding: 'utf8', signal }).catch(error => {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return null
    throw error
  })
  if (raw === null) return { paused: false }
  return { paused: true, reason: raw.trim() }
}

/** Write the human pause flag with a stated reason; refuses an empty reason. */
export async function setHumanPause(clonePath: string, reason: string): Promise<string> {
  const trimmed = reason.trim()
  if (trimmed.length === 0) throw new Error('a pause must state its reason')
  await mkdir(dirname(join(clonePath, PAUSE_FLAG_NAME)), { recursive: true })
  await writeFile(join(clonePath, PAUSE_FLAG_NAME), `${trimmed}\n`, 'utf8')
  return trimmed
}

/** Clear the human pause flag; a missing flag is already resumed. */
export async function clearHumanPause(clonePath: string): Promise<void> {
  await rm(join(clonePath, PAUSE_FLAG_NAME), { force: true })
}

/**
 * Derive one clone's mission model: goal milestones positioned against the
 * loop state (strictly sequential, so position is progress), the pause flag,
 * and the recent commit story. A missing loop state initializes exactly the
 * way the loop itself would: current milestone is the first, green is HEAD.
 */
export async function buildMission(clonePath: string, signal?: AbortSignal): Promise<MissionModel> {
  const goal = parseGoal(await readFile(join(clonePath, GOAL_FILE_NAME), { encoding: 'utf8', signal }))
  const [first] = goal.milestones
  const state = await loadLoopState(clonePath, first.id)
  const milestones = goal.milestones.map(entry => ({
    id: entry.id,
    title: entry.title,
    status: entry.id < state.currentMilestone ? 'done' as const : entry.id === state.currentMilestone ? 'current' as const : 'pending' as const,
  }))
  const pause = await readPauseState(clonePath, signal)
  const log = await runGit(clonePath, ['log', '-n', String(COMMITS_MAX), '--pretty=format:%h%x1f%s%x1f%ci'], signal)
  const commits = parseCommitLog(log)
  const budgetRaw = await readFile(join(clonePath, MUTATION_HOME_NAME, 'BUDGET.json'), { encoding: 'utf8', signal }).catch((error: unknown) => {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return null
    throw error
  })
  const budget = buildBudgetState(budgetRaw, state.attempts, commits.at(-1)?.at, new Date())
  return {
    paused: pause.paused,
    ...(pause.reason === undefined ? {} : { pauseReason: pause.reason }),
    milestone: state.currentMilestone,
    milestonesTotal: goal.milestones.length,
    attempts: state.attempts,
    lastGreenCommit: state.lastGreenCommit,
    milestones,
    commits,
    ...(budget === undefined ? {} : { budget }),
  }
}

/** What the changes pane shows: the working diff against a base commit. */
export interface DiffModel {
  /** The commit the diff runs against (the last green commit, or HEAD). */
  readonly from: string
  /** The diff body, line-capped. */
  readonly patch: string
  /** Whether the patch hit the line budget and stopped early. */
  readonly truncated: boolean
}

/**
 * The clone's working diff against the last green commit (committed and
 * uncommitted work alike), or against HEAD when the loop never started.
 */
export async function diffSinceGreen(clonePath: string, signal?: AbortSignal): Promise<DiffModel> {
  const raw = await readFile(join(clonePath, LOOP_STATE_NAME), { encoding: 'utf8', signal }).catch(error => {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return null
    throw error
  })
  const state = raw === null ? null : (JSON.parse(raw) as { lastGreenCommit?: string })
  const from = state?.lastGreenCommit ?? await runGit(clonePath, ['rev-parse', 'HEAD'], signal)
  const capped = capDiff(await runGit(clonePath, ['diff', '--no-color', from], signal))
  return { from, patch: capped.patch, truncated: capped.truncated }
}
