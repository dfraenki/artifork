/**
 * Explicit, auditable repair for uncompressed JSONL session logs.
 *
 * The JSONL persistence backend recovers torn tails on its own, but damage
 * that its recoverable scan refuses to absorb — an unparsable record before a
 * `turn/end`, or any record failing the structural admission — surfaces as
 * `SessionPersistenceCorruptionError` on open with no way past it. This module
 * turns the backend's own scanner into a salvage decision: keep the committed
 * contiguous prefix, back the original up, truncate the file to it, and report
 * exactly what was kept and dropped.
 *
 * @module @artifork/session-log-repair
 */

import { copyFileSync, existsSync, readFileSync, truncateSync } from 'node:fs'
import { SessionFormatUnsupportedError } from '@artifork/session-persistence'
import { scanLog, SessionLogScanner } from '@artifork/session-persistence-jsonl'

/** Outcome of one repair decision on one log file. */
export type SessionLogRepairStatus = 'clean' | 'repaired' | 'refused'

/** What one repair pass saw, kept, and dropped. */
export interface SessionLogRepairReport {
  /** Whether the file needed no repair, was truncated to its salvageable prefix, or was left untouched. */
  readonly status: SessionLogRepairStatus
  /** The log file the decision describes. */
  readonly path: string
  /** File size in bytes at read time. */
  readonly bytes: number
  /** Bytes retained: the whole file when clean, the committed prefix when repaired, 0 when refused. */
  readonly keptBytes: number
  /** Bytes dropped by the truncation; 0 when clean or refused. */
  readonly droppedBytes: number
  /** Committed events in the retained prefix; absent when the header itself was unreadable. */
  readonly events?: number | undefined
  /** Backup copy of the original file, present when a repair was written. */
  readonly backupPath?: string | undefined
  /** Why the file was refused, or why a salvage cut fell back; absent otherwise. */
  readonly reason?: string | undefined
}

/** Options for {@link repairSessionLog}. */
export interface SessionLogRepairOptions {
  /**
   * Copy the original to a sibling backup before truncating. Defaults to true;
   * a repair never writes without its backup when this is on.
   */
  readonly backup?: boolean
}

const ZSTD_SUFFIX = '.zstd'

/**
 * Salvage one uncompressed JSONL session log in place.
 *
 * The decision reuses the backend's own scanner, so the retained prefix is by
 * construction a log the harness reads back: the scan commits only records
 * that decode and validate in the log's format, and the file is truncated to
 * the byte offset of the last committed record. A torn final record, an
 * unparsable line, or any later damage ends the prefix; everything after it is
 * dropped and reported. Foreign-format headers are refused untouched: a future
 * or historical version must migrate, never truncate.
 *
 * The file is only ever read once and written at most once, and only after
 * the backup copy exists.
 * @param path - the log file to repair, a current-generation `.jsonl` artifact.
 * @param options - repair options; see {@link SessionLogRepairOptions}.
 * @returns the report; see {@link SessionLogRepairReport}.
 */
export function repairSessionLog(path: string, options: SessionLogRepairOptions = {}): SessionLogRepairReport {
  if (path.endsWith(ZSTD_SUFFIX)) {
    return refuse(path, 'zstd-compressed logs are not repaired in place; migrate or regenerate the artifact first')
  }
  const buffer = readFileSync(path)
  const headerEnd = buffer.indexOf(0x0A)
  if (headerEnd === -1) {
    return refuse(path, 'empty or header-less session log', buffer.length)
  }
  const salvage = salvagePrefix(buffer, headerEnd)
  if ('reason' in salvage) {
    return refuse(path, salvage.reason, buffer.length)
  }
  const { keptBytes, events } = salvage
  if (keptBytes === buffer.length) {
    return { status: 'clean', path, bytes: buffer.length, keptBytes, droppedBytes: 0, events }
  }
  const backup = options.backup === false ? undefined : backupPathFor(path)
  if (backup !== undefined) copyFileSync(path, backup)
  truncateSync(path, keptBytes)
  return { status: 'repaired', path, bytes: buffer.length, keptBytes, droppedBytes: buffer.length - keptBytes, events, backupPath: backup }
}

/** Refusal report with the file left byte-for-byte untouched. */
function refuse(path: string, reason: string, bytes = 0): SessionLogRepairReport {
  return { status: 'refused', path, bytes, keptBytes: 0, droppedBytes: 0, reason }
}

/** First sibling path from `<path>.bak` that does not exist yet. */
function backupPathFor(path: string): string {
  for (let attempt = 0; ; attempt += 1) {
    const candidate = attempt === 0 ? `${path}.bak` : `${path}.bak.${attempt}`
    if (!existsSync(candidate)) return candidate
  }
}

/** Scan the log and reduce it to a salvage cut: the committed prefix's byte length and event count. */
function salvagePrefix(
  buffer: Buffer,
  headerEnd: number,
): { keptBytes: number; events: number; reason?: string } | { reason: string } {
  let scanner: SessionLogScanner
  try {
    scanner = new SessionLogScanner(buffer.subarray(0, headerEnd + 1))
  } catch (error: unknown) {
    if (error instanceof SessionFormatUnsupportedError) return { reason: `${error.message} — upgrade the harness instead of repairing` }
    return { reason: `unreadable session header: ${messageOf(error)}` }
  }
  try {
    scanner.write(buffer.subarray(headerEnd + 1))
    scanner.finish()
  } catch (error: unknown) {
    if (error instanceof SessionFormatUnsupportedError) return { reason: `${error.message} — upgrade the harness instead of repairing` }
  }
  const { committedBytes, eventCount } = scanner.checkpoint()
  try {
    scanLog(buffer.subarray(0, committedBytes))
  } catch (error: unknown) {
    return { keptBytes: headerEnd + 1, events: 0, reason: `salvage cut did not rescan cleanly (${messageOf(error)}); kept the header only` }
  }
  return { keptBytes: committedBytes, events: eventCount }
}

/** The message an unknown throw carries, for report wording only. */
function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}
