/**
 * The composed relay messages the workshop's one-click controls send: the
 * adversarial challenge (a red-team pass on the current milestone before
 * the clone claims it green) and the repair alert (the preview app stopped
 * responding). Both travel through the factory's ordinary mother-to-clone
 * relay, so the clone reads them in its loop exactly like any other steer.
 * @module @artifork/experimental-factory-projects/prompts
 */

/**
 * The adversarial challenge: instruct the clone to attack its own current
 * milestone like a hostile user before claiming it green.
 */
export function challengeMessage(tool: string, milestone: number): string {
  return [
    `ADVERSARIAL PASS requested for ${tool}:`,
    `Before claiming M${String(milestone)} green, attack your own work like a hostile user:`,
    '- exercise every acceptance criterion for the current milestone with fresh eyes,',
    '- try the obvious misuse cases (empty input, double submit, stale state, reload mid-flow),',
    '- read your own diff since the last green commit hunting for what it breaks.',
    'If something breaks, fix it before claiming the milestone; if nothing breaks, reply with what you attacked and why it held.',
  ].join('\n')
}

/**
 * The repair alert: tell the clone its preview app stopped answering so it
 * diagnoses, repairs, and restarts it on the same reserved port.
 */
export function repairMessage(tool: string, port: number): string {
  return [
    `HEALTH ALERT for ${tool}: the preview app on reserved port ${String(port)} stopped responding.`,
    'Diagnose why the app is down (crashed process, unhandled exception, wrong bind), repair it,',
    'restart it on the same port, and reply confirming the app answers again.',
  ].join('\n')
}

/** The reason recorded when the human enforces a spent birth budget. */
export function budgetPauseReason(): string {
  return 'budget spent: the birth ceiling (attempts or minutes) is exhausted; a human must resume'
}
