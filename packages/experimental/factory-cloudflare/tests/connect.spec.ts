import { mkdir, mkdtemp, readFile, rm, stat } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import {
  CONNECTION_FILE_NAME,
  type CloudflareConnection,
  connectionPath,
  describeErrors,
  loadConnection,
  readEnvelope,
  resolveConnectionHome,
  saveConnection,
  validateConnection,
  verifyConnection,
} from '../src/connect.ts'

const CONNECTION: CloudflareConnection = { accountId: 'abc123', apiToken: 'tok-1' }

function envelope(body: unknown): Response {
  return new Response(JSON.stringify(body), { status: 200, headers: { 'content-type': 'application/json' } })
}

function apiConnection(options: { verifyStatus?: string; accountName?: string; verifySuccess?: boolean; accountResult?: unknown; noStatus?: boolean }) {
  return async (url: RequestInfo | URL): Promise<Response> => {
    const target = String(url)
    if (target.endsWith('/user/tokens/verify')) {
      return envelope({
        success: options.verifySuccess ?? true,
        errors: [],
        result: options.noStatus === true ? {} : { status: options.verifyStatus ?? 'active' },
      })
    }
    if (target.includes('/accounts/abc123')) {
      return envelope({ success: true, errors: [], result: options.accountResult === undefined ? { id: 'abc123', name: options.accountName ?? 'Artifork' } : options.accountResult })
    }
    throw new Error(`unexpected request: ${target}`)
  }
}

let home: string

beforeAll(async () => {
  home = await mkdtemp(join(tmpdir(), 'artifork-factory-cloudflare-connect-'))
})

afterAll(async () => {
  await rm(home, { recursive: true, force: true })
})

describe('validateConnection', () => {
  it('trims both fields and refuses empties', () => {
    expect(validateConnection({ accountId: ' abc123 ', apiToken: ' tok ' })).toEqual({ accountId: 'abc123', apiToken: 'tok' })
    expect(() => validateConnection({ accountId: '  ', apiToken: 'tok' })).toThrow('account ID must not be empty')
    expect(() => validateConnection({ accountId: 'abc123', apiToken: ' ' })).toThrow('API token must not be empty')
  })
})

describe('connectionPath and resolveConnectionHome', () => {
  it('resolves under the given home and honors configuration and environment', () => {
    expect(connectionPath('/home/x')).toBe(join('/home/x', 'factory', CONNECTION_FILE_NAME))
    expect(resolveConnectionHome('/cfg', { ARTIFORK_HOME: '/env' })).toBe('/cfg')
    expect(resolveConnectionHome(undefined, { ARTIFORK_HOME: '/env' })).toBe('/env')
    expect(resolveConnectionHome(undefined, {})).toBe(resolveConnectionHome())
  })
})

describe('loadConnection and saveConnection', () => {
  it('round-trips and returns undefined when absent', async () => {
    await expect(loadConnection(home)).resolves.toBeUndefined()
    const path = await saveConnection(home, CONNECTION)
    expect(path).toBe(connectionPath(home))
    const mode = (await stat(path)).mode & 0o777
    expect(mode).toBe(0o600)
    await expect(loadConnection(home)).resolves.toEqual(CONNECTION)
    const raw = await readFile(path, 'utf8')
    expect(raw.endsWith('\n')).toBe(true)
  })

  it('rethrows read errors that are not a missing document', async () => {
    const blocked = await mkdtemp(join(tmpdir(), 'artifork-factory-cloudflare-blocked-'))
    await mkdir(join(blocked, 'factory', CONNECTION_FILE_NAME), { recursive: true })
    await expect(loadConnection(blocked)).rejects.toThrow()
    await rm(blocked, { recursive: true, force: true })
  })
})

describe('describeErrors and readEnvelope', () => {
  it('renders api errors and rejects unsuccessful envelopes', async () => {
    expect(describeErrors({ success: false, errors: [{ code: 10000, message: 'bad' }], result: null })).toBe('10000: bad')
    expect(describeErrors({ success: false, errors: [], result: null })).toBe('unknown error')
    await expect(readEnvelope(envelope({ success: false, errors: [{ code: 9106, message: 'token invalid' }], result: null })))
      .rejects.toThrow('cloudflare api error: 9106: token invalid')
    await expect(readEnvelope(envelope({ success: true, errors: [], result: { ok: 1 } }))).resolves.toEqual({ success: true, errors: [], result: { ok: 1 } })
  })
})

describe('verifyConnection', () => {
  it('refuses empty connections before any request', async () => {
    await expect(verifyConnection({ accountId: '', apiToken: 'tok' }, { fetchImpl: async () => envelope({ success: true, errors: [], result: null }) }))
      .rejects.toThrow('account ID must not be empty')
  })

  it('returns the account for an active token with account access', async () => {
    await expect(verifyConnection(CONNECTION, { fetchImpl: apiConnection({}) })).resolves.toEqual({ id: 'abc123', name: 'Artifork' })
  })

  it('rejects an inactive token without touching accounts', async () => {
    await expect(verifyConnection(CONNECTION, { fetchImpl: apiConnection({ verifyStatus: 'disabled' }) }))
      .rejects.toThrow('not active (status "disabled")')
    await expect(verifyConnection(CONNECTION, { fetchImpl: apiConnection({ noStatus: true }) }))
      .rejects.toThrow('not active (status unknown)')
  })

  it('rejects a token that cannot reach the account', async () => {
    await expect(verifyConnection(CONNECTION, { fetchImpl: apiConnection({ accountResult: null }) }))
      .rejects.toThrow('cannot access account abc123')
    await expect(verifyConnection(CONNECTION, { fetchImpl: apiConnection({ accountResult: { id: 'other', name: 'Nope' } }) }))
      .rejects.toThrow('cannot access account abc123')
  })
})
