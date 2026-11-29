/**
 * The Cloudflare connection: an account ID and an API token the factory
 * mother stores in the harness home — never inside a checkout, so no clone,
 * commit, or publish record can ever carry the secret — and verifies against
 * the Cloudflare API v4 before any deployment runs.
 * @module @deepseek-ai/dsh-experimental-factory-cloudflare/connect
 */

import { mkdir, readFile, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { resolveDshHome } from '@deepseek-ai/dsh-home-paths'

/** Directory inside the harness home that holds factory-level state. */
export const CONNECTION_DIR = 'factory'

/** Basename of the stored connection document inside {@link CONNECTION_DIR}. */
export const CONNECTION_FILE_NAME = 'cloudflare-connection.json'

/** The Cloudflare REST API v4 root every request resolves against. */
export const DEFAULT_API_BASE = 'https://api.cloudflare.com/client/v4'

/** The stored Cloudflare connection: where the factory deploys and how. */
export interface CloudflareConnection {
  /** The Cloudflare account the factory deploys into. */
  readonly accountId: string
  /** The API token; stored only in the harness home with 0600 permissions. */
  readonly apiToken: string
}

/** The account a verified token can actually reach. */
export interface CloudflareAccount {
  /** The account ID the connection was verified against. */
  readonly id: string
  /** The human-facing account name reported by the API. */
  readonly name: string
}

/** One Cloudflare API error entry in an error response body. */
export interface CloudflareError {
  /** The API's numeric error code. */
  readonly code: number
  /** The API's error message. */
  readonly message: string
}

/** The subset of an API v4 envelope every call reads. */
export interface CloudflareEnvelope {
  /** Whether the call succeeded; false always pairs with errors. */
  readonly success: boolean
  /** The error entries the call produced. */
  readonly errors: readonly CloudflareError[]
  /** The call's payload, when it succeeded. */
  readonly result: unknown
}

/** Options every Cloudflare call accepts for resolution and testing. */
export interface CloudflareApiOptions {
  /** API root override; defaults to {@link DEFAULT_API_BASE}. */
  readonly apiBase?: string
  /** Fetch implementation override; defaults to the global fetch. */
  readonly fetchImpl?: typeof fetch
  /** Abort signal propagated to every request. */
  readonly signal?: AbortSignal
}

/** Validate a connection: both fields must be non-empty, trimmed strings. */
export function validateConnection(connection: CloudflareConnection): CloudflareConnection {
  const accountId = connection.accountId.trim()
  const apiToken = connection.apiToken.trim()
  if (accountId.length === 0) throw new Error('the Cloudflare account ID must not be empty')
  if (apiToken.length === 0) throw new Error('the Cloudflare API token must not be empty')
  return { accountId, apiToken }
}

/** The path of the stored connection document inside a harness home. */
export function connectionPath(home: string): string {
  return join(home, CONNECTION_DIR, CONNECTION_FILE_NAME)
}

/** Resolve the harness home the connection is stored in. */
export function resolveConnectionHome(configured?: string, env: Record<string, string | undefined> = process.env): string {
  return resolveDshHome(configured, env)
}

/** Load the stored connection, or undefined when none has been saved. */
export async function loadConnection(home: string, signal?: AbortSignal): Promise<CloudflareConnection | undefined> {
  const raw = await readFile(connectionPath(home), { encoding: 'utf8', signal }).catch(
    (error: unknown): string | null => {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') return null
      throw error
    },
  )
  if (raw === null) return undefined
  return JSON.parse(raw) as CloudflareConnection
}

/** Save the connection into the harness home with owner-only permissions. */
export async function saveConnection(home: string, connection: CloudflareConnection, signal?: AbortSignal): Promise<string> {
  const validated = validateConnection(connection)
  const path = connectionPath(home)
  await mkdir(join(home, CONNECTION_DIR), { recursive: true })
  await writeFile(path, `${JSON.stringify(validated, null, 2)}\n`, { encoding: 'utf8', mode: 0o600, signal })
  return path
}

/** Render one API envelope's errors as a single message. */
export function describeErrors(envelope: CloudflareEnvelope): string {
  return envelope.errors.map(error => `${error.code}: ${error.message}`).join('; ') || 'unknown error'
}

/** Parse and validate one API v4 response envelope. */
export async function readEnvelope(response: Response): Promise<CloudflareEnvelope> {
  const body = (await response.json()) as CloudflareEnvelope
  if (body.success !== true) throw new Error(`cloudflare api error: ${describeErrors(body)}`)
  return body
}

/**
 * Verify a connection against the Cloudflare API: the token must be active,
 * and it must reach exactly the configured account. Returns the account the
 * token resolved to, so confirmations can name it.
 */
export async function verifyConnection(
  connection: CloudflareConnection,
  options: CloudflareApiOptions = {},
): Promise<CloudflareAccount> {
  const validated = validateConnection(connection)
  const apiBase = options.apiBase ?? DEFAULT_API_BASE
  const fetchImpl = options.fetchImpl ?? fetch
  const init: RequestInit = {
    headers: { authorization: `Bearer ${validated.apiToken}` },
    ...(options.signal === undefined ? {} : { signal: options.signal }),
  }
  const verified = await readEnvelope(await fetchImpl(`${apiBase}/user/tokens/verify`, init))
  const status = (verified.result as { status?: string } | null | undefined)?.status
  if (status !== 'active') {
    throw new Error(`the Cloudflare API token is not active (status ${JSON.stringify(status) ?? 'unknown'})`)
  }
  const reached = await readEnvelope(await fetchImpl(`${apiBase}/accounts/${validated.accountId}`, init))
  const account = reached.result as { id?: string; name?: string } | null | undefined
  if (account?.id !== validated.accountId || typeof account.name !== 'string') {
    throw new Error(`the Cloudflare API token cannot access account ${validated.accountId}`)
  }
  return { id: account.id, name: account.name }
}
