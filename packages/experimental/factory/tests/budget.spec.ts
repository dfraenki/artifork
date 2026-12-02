import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { LOOP_STATE_NAME } from '../src/autopilot.ts'
import { BUDGET_FILE_NAME, buildBudgetState, budgetExceeded } from '../src/budget.ts'
import { SPAWN_RECORD_NAME } from '../src/spawn.ts'

let workspace: string

beforeAll(async () => {
  workspace = await mkdtemp(join(tmpdir(), 'artifork-factory-budget-'))
})

afterAll(async () => {
  await rm(workspace, { recursive: true, force: true })
})

async function makeClone(name: string, options: { budget?: string; loop?: string; record?: string } = {}): Promise<string> {
  const clone = join(workspace, name)
  const home = join(clone, '.mutation-home')
  await mkdir(home, { recursive: true })
  if (options.budget !== undefined) await writeFile(join(clone, BUDGET_FILE_NAME), options.budget)
  if (options.loop !== undefined) await writeFile(join(clone, LOOP_STATE_NAME), options.loop)
  if (options.record !== undefined) await writeFile(join(clone, SPAWN_RECORD_NAME), options.record)
  return clone
}

const RECORD = JSON.stringify({ version: 1, createdAt: '2026-01-01T00:00:00.000Z', port: 30000 })
const NOW = new Date('2026-01-01T02:00:00.000Z')

describe('buildBudgetState', () => {
  it('treats a missing, malformed, or ceiling-free file as no budget', () => {
    const now = new Date()
    expect(buildBudgetState(null, 3, undefined, now)).toBeUndefined()
    expect(buildBudgetState('not json', 3, undefined, now)).toBeUndefined()
    expect(buildBudgetState('{}', 3, undefined, now)).toBeUndefined()
    expect(buildBudgetState('{"maxAttempts": 0}', 3, undefined, now)).toBeUndefined()
    expect(buildBudgetState('{"maxMinutes": 1.5}', 3, undefined, now)).toBeUndefined()
  })

  it('derives spent minutes from the birth timestamp and flags either ceiling', () => {
    const now = NOW
    expect(buildBudgetState('{"maxAttempts": 3}', 3, '2026-01-01T01:30:00.000Z', now)).toEqual({
      maxAttempts: 3,
      attempts: 3,
      minutes: 30,
      exceeded: true,
    })
    expect(buildBudgetState('{"maxMinutes": 10}', 1, '2026-01-01T01:00:00.000Z', now)).toEqual({
      maxMinutes: 10,
      attempts: 1,
      minutes: 60,
      exceeded: true,
    })
    expect(buildBudgetState('{"maxAttempts": 5, "maxMinutes": 90}', 2, 'not-a-date', now)).toEqual({
      maxAttempts: 5,
      maxMinutes: 90,
      attempts: 2,
      minutes: 0,
      exceeded: false,
    })
    expect(buildBudgetState('{"maxAttempts": 5}', 2, undefined, now)).toEqual({
      maxAttempts: 5,
      attempts: 2,
      minutes: 0,
      exceeded: false,
    })
    expect(buildBudgetState('{"maxMinutes": 10}', 1, '2026-01-01T03:00:00.000Z', now)).toEqual({
      maxMinutes: 10,
      attempts: 1,
      minutes: 0,
      exceeded: false,
    })
  })
})

describe('budgetExceeded', () => {
  it('reads nothing when the clone has no budget file', async () => {
    const clone = await makeClone('no-budget')
    expect(await budgetExceeded(clone, NOW)).toBe(false)
  })

  it('stops on a spent attempt ceiling read from the loop state', async () => {
    const clone = await makeClone('attempts-spent', {
      budget: '{"maxAttempts": 3}',
      loop: '{"version":1,"currentMilestone":1,"attempts":3,"lastGreenCommit":"a"}',
    })
    expect(await budgetExceeded(clone, NOW)).toBe(true)
  })

  it('stops on a spent minutes ceiling read from the spawn record', async () => {
    const clone = await makeClone('minutes-spent', {
      budget: '{"maxMinutes": 60}',
      record: RECORD,
    })
    expect(await budgetExceeded(clone, NOW)).toBe(true)
  })

  it('tolerates malformed loop state, spawn record, and budget files', async () => {
    const malformed = await makeClone('malformed', {
      budget: 'not json',
      loop: 'not json',
      record: 'not json',
    })
    expect(await budgetExceeded(malformed, NOW)).toBe(false)
    const junkFields = await makeClone('junk-fields', {
      budget: '{"maxMinutes": 10}',
      loop: '{"attempts": -2}',
      record: '{"port": 1}',
    })
    expect(await budgetExceeded(junkFields, NOW)).toBe(false)
  })

  it('keeps an under-budget clone running', async () => {
    const clone = await makeClone('under-budget', {
      budget: '{"maxAttempts": 5, "maxMinutes": 600}',
      loop: '{"version":1,"currentMilestone":1,"attempts":1,"lastGreenCommit":"a"}',
      record: RECORD,
    })
    expect(await budgetExceeded(clone, NOW)).toBe(false)
  })
})
