/**
 * Live verification: the factory mother checks a clone's running preview for
 * real — an HTTP request against the spawn record's reserved port — and, when
 * the surface answers green, records the evidence as a committed document in
 * the app's checkout. "Green" stops meaning "compiles" and starts meaning
 * "serves".
 * @module @deepseek-ai/dsh-experimental-factory-verify-live/verify
 */

import { readFile, writeFile } from 'node:fs/promises'
import { basename, join } from 'node:path'
import { SPAWN_RECORD_NAME, commitAll, readSpawnRecord } from '@deepseek-ai/dsh-experimental-factory'

/** Name of the committed evidence document a green verification leaves behind. */
export const VERIFICATION_RECORD_NAME = 'LIVE_VERIFICATION.json'

/** Health endpoint probed after the main surface answers. */
export const HEALTH_PATH = 'api/health'

/** One live verification outcome. */
export interface LiveVerification {
  /** Record format version. */
  readonly version: 1
  /** The app that was verified. */
  readonly app: string
  /** The preview URL the probe hit. */
  readonly url: string
  /** ISO timestamp of the probe. */
  readonly checkedAt: string
  /** HTTP status of the main surface; 0 when the probe never got a response. */
  readonly httpStatus: number
  /** The main surface's content type, when a response arrived. */
  readonly contentType?: string
  /** Body size in bytes, when a response arrived. */
  readonly bodyBytes?: number
  /** HTTP status of the health endpoint, when the app exposes one. */
  readonly healthStatus?: number
  /** Round-trip duration of the main probe in milliseconds. */
  readonly durationMs: number
  /** Whether the surface answers green. */
  readonly ok: boolean
  /** Why the probe failed, when it did. */
  readonly error?: string
}

/** Options for one live verification. */
export interface VerifyLiveOptions {
  /** The spawned application whose preview gets probed. */
  readonly appPath: string
  /** Fetch implementation override; defaults to the global fetch. */
  readonly fetchImpl?: typeof fetch
  /** Probe budget in milliseconds; defaults to 5000. */
  readonly timeoutMs?: number
  /** Abort signal propagated to the probe and any commit. */
  readonly signal?: AbortSignal
}

/** The report of one verification run: the probe outcome plus, when green, the committed evidence. */
export interface VerifyLiveReport {
  /** The probe outcome. */
  readonly verification: LiveVerification
  /** Path of the committed evidence document, present only when the probe was green. */
  readonly recordPath?: string
  /** The commit the evidence was recorded at, present only when the probe was green. */
  readonly commit?: string
}

/** The preview URL the spawn record's reserved port maps to. */
export function previewUrl(port: number): string {
  return `http://127.0.0.1:${port}/`
}

/** Compose the abort budget: the caller's signal and the timeout, either cancels. */
function probeSignal(timeoutMs: number, signal?: AbortSignal): AbortSignal {
  return signal === undefined ? AbortSignal.timeout(timeoutMs) : AbortSignal.any([signal, AbortSignal.timeout(timeoutMs)])
}

/** One probe outcome: either an HTTP answer or the reason it never answered. */
type ProbeOutcome =
  | { readonly answered: true; readonly status: number; readonly contentType?: string; readonly bodyBytes: number; readonly durationMs: number }
  | { readonly answered: false; readonly durationMs: number; readonly error: string }

/** Probe one URL and return its outcome without throwing. */
async function probe(url: string, fetchImpl: typeof fetch, timeoutMs: number, signal?: AbortSignal): Promise<ProbeOutcome> {
  const started = Date.now()
  try {
    const response = await fetchImpl(url, { signal: probeSignal(timeoutMs, signal), redirect: 'follow' })
    const body = await response.arrayBuffer()
    const contentType = response.headers.get('content-type')
    return {
      answered: true,
      status: response.status,
      ...(contentType === null ? {} : { contentType }),
      bodyBytes: body.byteLength,
      durationMs: Date.now() - started,
    }
  } catch (error) {
    return { answered: false, durationMs: Date.now() - started, error: error instanceof Error ? error.message : String(error) }
  }
}

/**
 * Verify a spawned application's preview for real: probe the reserved port,
 * probe the health endpoint when the surface exposes one, and report whether
 * the app actually serves. Never throws for a red probe; red is evidence too.
 */
export async function verifyLive(options: VerifyLiveOptions): Promise<LiveVerification> {
  const { appPath, signal } = options
  const record = await readSpawnRecord(appPath, signal)
  if (record === null) {
    throw new Error(`not a spawned factory app: no ${SPAWN_RECORD_NAME} in ${appPath}`)
  }
  const app = basename(appPath)
  const url = previewUrl(record.port)
  const timeoutMs = options.timeoutMs ?? 5000
  const fetchImpl = options.fetchImpl ?? fetch
  const main = await probe(url, fetchImpl, timeoutMs, signal)
  if (!main.answered) {
    return {
      version: 1, app, url, checkedAt: new Date().toISOString(), httpStatus: 0, durationMs: main.durationMs,
      ok: false, error: `the preview at ${url} did not answer: ${main.error}`,
    }
  }
  const health = await probe(`${url}${HEALTH_PATH}`, fetchImpl, timeoutMs, signal)
  const ok = main.status === 200 && main.bodyBytes > 0
  return {
    version: 1,
    app,
    url,
    checkedAt: new Date().toISOString(),
    httpStatus: main.status,
    ...(main.contentType === undefined ? {} : { contentType: main.contentType }),
    bodyBytes: main.bodyBytes,
    ...(health.answered && health.status >= 200 && health.status < 300 ? { healthStatus: health.status } : {}),
    durationMs: main.durationMs,
    ok,
    ...(ok ? {} : { error: `the preview at ${url} answered HTTP ${main.status} with ${main.bodyBytes} bytes; a green surface is HTTP 200 with content` }),
  }
}

/** Read one app's committed verification evidence, or undefined when none exists. */
export async function readVerification(appPath: string, signal?: AbortSignal): Promise<LiveVerification | undefined> {
  const raw = await readFile(join(appPath, VERIFICATION_RECORD_NAME), { encoding: 'utf8', signal }).catch(
    (error: unknown): string | null => {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') return null
      throw error
    },
  )
  return raw === null ? undefined : (JSON.parse(raw) as LiveVerification)
}

/**
 * Record a green verification as committed evidence in the app's checkout;
 * red probes are never committed — the loop must fix the surface first.
 */
export async function recordVerification(appPath: string, verification: LiveVerification, signal?: AbortSignal): Promise<{ recordPath: string; commit: string }> {
  if (!verification.ok) {
    throw new Error('a red verification is never committed; the loop must bring the preview green first')
  }
  const recordPath = join(appPath, VERIFICATION_RECORD_NAME)
  await writeFile(recordPath, `${JSON.stringify(verification, null, 2)}\n`, { encoding: 'utf8', signal })
  const commit = await commitAll(appPath, 'Live verification: preview serves HTTP 200', signal)
  return { recordPath, commit }
}

/** Verify and, when green, record; the full model-facing pipeline. */
export async function verifyAndRecord(options: VerifyLiveOptions): Promise<VerifyLiveReport> {
  const { appPath, signal } = options
  const verification = await verifyLive(options)
  if (!verification.ok) return { verification }
  const recorded = await recordVerification(appPath, verification, signal)
  return { verification, ...recorded }
}
