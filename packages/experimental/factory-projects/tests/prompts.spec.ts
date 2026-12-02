import { describe, expect, it } from 'vitest'
import { budgetPauseReason, challengeMessage, repairMessage } from '../src/prompts.ts'

describe('challengeMessage', () => {
  it('tasks the clone with a red-team pass on its current milestone', () => {
    const message = challengeMessage('widget', 2)
    expect(message).toContain('ADVERSARIAL PASS requested for widget')
    expect(message).toContain('M2')
    expect(message).toContain('misuse cases')
    expect(message).toContain('diff since the last green commit')
  })
})

describe('repairMessage', () => {
  it('alerts the clone that its preview app stopped answering', () => {
    const message = repairMessage('widget', 34567)
    expect(message).toContain('HEALTH ALERT for widget')
    expect(message).toContain('port 34567')
    expect(message).toContain('restart it on the same port')
  })
})

describe('budgetPauseReason', () => {
  it('records a human-readable enforcement reason', () => {
    expect(budgetPauseReason()).toContain('budget spent')
    expect(budgetPauseReason()).toContain('a human must resume')
  })
})
