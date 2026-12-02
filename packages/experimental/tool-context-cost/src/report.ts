/**
 * Pure rendering of one context-cost report: the report wording for the
 * registered meter readings, free of cordis, tools, and session imports.
 *
 * @module @artifork/tool-context-cost/report
 */

/** Whole-session provider-reported totals (the `tokenUsage` wire view). */
export interface UsageTotals {
  readonly uncachedInputTokens?: number | undefined
  readonly outputTokens?: number | undefined
  readonly cacheReadTokens?: number | undefined
  readonly cacheWriteTokens?: number | undefined
}

/** Context-occupancy readings (the `contextPressure` wire view). */
export interface PressureReading {
  readonly pressureTokens?: number | undefined
  readonly projectedTokens?: number | undefined
  readonly contextWindow?: number | undefined
}

/** Heuristic retained-surface composition (the `contextBreakdown` wire view). */
export interface SurfaceBreakdown {
  readonly systemTokens?: number | undefined
  readonly toolsTokens?: number | undefined
  readonly messageTokens?: number | undefined
}

/** Every meter reading the snapshot supplied, each optional. */
export interface ContextCostReadings {
  readonly usage?: UsageTotals | undefined
  readonly pressure?: PressureReading | undefined
  readonly breakdown?: SurfaceBreakdown | undefined
}

const sum = (values: ReadonlyArray<number | undefined>): number =>
  values.reduce<number>((total, value) => total + (value ?? 0), 0)

const pct = (part: number, whole: number): string =>
  `${Math.round((part / whole) * 100)}%`

/**
 * Render the model-facing report for one session's meter readings.
 * @param sessionId - the reported session's id.
 * @param asOfSeq - the snapshot watermark's event cursor.
 * @param readings - the meter views present in the composition.
 * @returns the report text; names the absent meter when none is registered.
 */
export function renderContextCost(sessionId: string, asOfSeq: number, readings: ContextCostReadings): string {
  const { usage, pressure, breakdown } = readings
  if (usage === undefined && pressure === undefined && breakdown === undefined) {
    return 'No token meter is registered in this composition, so no context cost is tracked. '
      + 'Install @artifork/token-meter to report context-window occupancy and whole-session token usage.'
  }
  const lines: string[] = [
    `Context cost for session ${sessionId} as of event ${asOfSeq < 0 ? 'none' : String(asOfSeq)}:`,
  ]
  if (pressure !== undefined) {
    const estimate = pressure.projectedTokens ?? pressure.pressureTokens
    if (estimate !== undefined) {
      const basis = pressure.projectedTokens === undefined ? 'last reported request' : 'projected next request'
      const share = pressure.contextWindow === undefined ? '' : ` (${pct(estimate, pressure.contextWindow)} of the ${pressure.contextWindow}-token context window)`
      lines.push(`Context occupancy: ${estimate} tokens ${basis}${share}.`)
    }
  }
  if (breakdown !== undefined) {
    const total = sum([breakdown.systemTokens, breakdown.toolsTokens, breakdown.messageTokens])
    lines.push(
      `Retained surface: system ${breakdown.systemTokens ?? 0} + tools ${breakdown.toolsTokens ?? 0} `
      + `+ messages ${breakdown.messageTokens ?? 0} = ${total} tokens (heuristic estimate).`,
    )
  }
  if (usage !== undefined) {
    const input = usage.uncachedInputTokens ?? 0
    const reads = usage.cacheReadTokens ?? 0
    const writes = usage.cacheWriteTokens ?? 0
    const output = usage.outputTokens ?? 0
    lines.push(
      `Whole-session provider usage: ${input} uncached input, ${reads} cache reads, `
      + `${writes} cache writes, ${output} output = ${input + reads + writes + output} tokens.`,
    )
  }
  return lines.join('\n')
}
