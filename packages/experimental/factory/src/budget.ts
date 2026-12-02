/**
 * The clone's spending contract: birth ceilings (max attempts per milestone,
 * max wall-clock minutes from birth) persisted by the birth form into the
 * clone's BUDGET file, derived into an exceeded flag, and enforced by the
 * rounds driver before every round. Pure derivation plus file reads.
 * @module @artifork/experimental-factory/budget
 */

import { readFile } from 'node:fs/promises'
import { join } from 'node:path'
import { LOOP_STATE_NAME } from './autopilot.ts'
import { MUTATION_HOME_NAME, SPAWN_RECORD_NAME } from './spawn.ts'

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

/** The clone's BUDGET file name, inside its mutation home. */
export const BUDGET_FILE_NAME = join(MUTATION_HOME_NAME, 'BUDGET.json')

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

/**
 * Whether any birth ceiling is already reached: reads the clone's BUDGET file,
 * loop state, and spawn record straight from its home. A clone without a
 * budget (missing, malformed, or ceiling-free file) is never over budget, so
 * unbounded loops keep the driver's original behavior.
 */
export async function budgetExceeded(clonePath: string, now: Date = new Date()): Promise<boolean> {
  const raw = await readFile(join(clonePath, BUDGET_FILE_NAME), { encoding: 'utf8' }).then(
    content => content,
    () => null,
  )
  if (raw === null) return false
  const attempts = await readFile(join(clonePath, LOOP_STATE_NAME), { encoding: 'utf8' }).then(
    content => {
      try {
        const parsed = JSON.parse(content) as { attempts?: unknown }
        return typeof parsed.attempts === 'number' && Number.isSafeInteger(parsed.attempts) && parsed.attempts > 0 ? parsed.attempts : 0
      } catch {
        return 0
      }
    },
    () => 0,
  )
  const birthAt = await readFile(join(clonePath, SPAWN_RECORD_NAME), { encoding: 'utf8' }).then(
    content => {
      try {
        const parsed = JSON.parse(content) as { createdAt?: unknown }
        return typeof parsed.createdAt === 'string' ? parsed.createdAt : undefined
      } catch {
        return undefined
      }
    },
    () => undefined,
  )
  return buildBudgetState(raw, attempts, birthAt, now)?.exceeded ?? false
}
