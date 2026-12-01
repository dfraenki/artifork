/**
 * Registry tests for `@artifork/shell-env`: built-in facts, contributor
 * ownership and validation, collection ordering, effect-scoped disposal, and
 * the explicit disposer contract.
 */

import { homedir } from 'node:os'
import { join, resolve } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { Context } from '@artifork/cordis'
import { ToolCallId } from '@artifork/llm'
import type { Agent } from '@artifork/agent'
import { SESSION_FORMAT_VERSION } from '@artifork/session'
import type { ToolExecution } from '@artifork/tools'
import { ShellEnvRegistry } from '@artifork/shell-env'
import * as BashEnvPlugin from '@artifork/shell-env'

const testToolSignal = new AbortController().signal

afterEach(() => vi.unstubAllEnvs())

function execution(sessionId?: string): ToolExecution {
  return {
    signal: testToolSignal,
    token: Symbol('bash-env-test') as ToolExecution['token'],
    callId: ToolCallId('bash-env-call'),
    rootCallId: ToolCallId('bash-env-call'),
    name: 'bash',
    arguments: { command: 'true' },
    ...(sessionId === undefined
      ? {}
      : {
        agent: {
          session: {
            header: { version: SESSION_FORMAT_VERSION, id: sessionId, createdAt: 0, isSeeded: false },
          },
        } as unknown as Agent,
      }),
  }
}

describe('ShellEnvRegistry', () => {
  it('collects unconditional shell facts and the current agent session id', () => {
    const ctx = new Context()
    const registry = new ShellEnvRegistry(ctx, { artiforkHome: './test-artifork-home' })

    expect(registry.collect(execution())).toEqual({
      ARTIFORK_HOME: resolve('./test-artifork-home'),
      ARTIFORK_SHELL: '1',
    })
    expect(registry.collect(execution('session-a'))).toEqual({
      ARTIFORK_HOME: resolve('./test-artifork-home'),
      ARTIFORK_SESSION_ID: 'session-a',
      ARTIFORK_SHELL: '1',
    })
  })

  it('collects the launcher-provided profile name and directory when a profile context exists', () => {
    const ctx = new Context()
    ctx.provide('profileContext', {
      name: 'web', dir: '/profiles/web', patchPath: '/profiles/web/cordis.patch.yml', installAnchor: '/artifork/package.json',
      cwd: '/work', home: '/home', startedBundles: [], overlays: [], telemetryDisabledEnv: undefined,
    })
    const registry = new ShellEnvRegistry(ctx, { artiforkHome: './test-artifork-home' })
    expect(registry.collect(execution())).toMatchObject({ ARTIFORK_PROFILE: 'web', ARTIFORK_PROFILE_DIR: '/profiles/web' })
    expect(() => registry.register({
      name: 'profile-claimer',
      variables: { ARTIFORK_PROFILE: { description: 'Reserved key.' } },
      resolve: () => ({}),
    })).toThrow(/reserved key "ARTIFORK_PROFILE"/)
  })

  it('resolves ARTIFORK_HOME from the ambient override or the user-home default', () => {
    vi.stubEnv('ARTIFORK_HOME', './ambient-artifork-home')
    const fromEnvironment = new ShellEnvRegistry(new Context())
    expect(fromEnvironment.collect(execution()).ARTIFORK_HOME).toBe(resolve('./ambient-artifork-home'))

    vi.stubEnv('ARTIFORK_HOME', undefined)
    const fromDefault = new ShellEnvRegistry(new Context())
    expect(fromDefault.collect(execution()).ARTIFORK_HOME).toBe(join(homedir(), '.artifork'))
  })

  it('collects declared contributor variables and omits unavailable values', () => {
    const ctx = new Context()
    const registry = new ShellEnvRegistry(ctx, { artiforkHome: './test-artifork-home' })
    registry.register({
      name: 'optional-session-fact',
      variables: {
        ARTIFORK_SESSION_OPTIONAL: { description: 'Optional session-scoped test fact.' },
      },
      resolve: exec => exec.agent === undefined ? {} : { ARTIFORK_SESSION_OPTIONAL: exec.agent.session.header.id },
    })
    registry.register({
      name: 'always-available-fact',
      variables: {
        ARTIFORK_ALWAYS_AVAILABLE: { description: 'Always-available test fact.' },
      },
      resolve: () => ({ ARTIFORK_ALWAYS_AVAILABLE: 'yes' }),
    })

    expect(registry.collect(execution())).not.toHaveProperty('ARTIFORK_SESSION_OPTIONAL')
    expect(registry.collect(execution()).ARTIFORK_ALWAYS_AVAILABLE).toBe('yes')
    expect(registry.collect(execution('session-b')).ARTIFORK_SESSION_OPTIONAL).toBe('session-b')
    expect(registry.list()).toEqual([
      {
        contributor: 'always-available-fact',
        description: 'Always-available test fact.',
        key: 'ARTIFORK_ALWAYS_AVAILABLE',
      },
      {
        contributor: 'optional-session-fact',
        description: 'Optional session-scoped test fact.',
        key: 'ARTIFORK_SESSION_OPTIONAL',
      },
    ])
  })

  it('rejects duplicate variable ownership at registration time', () => {
    const ctx = new Context()
    const registry = new ShellEnvRegistry(ctx, { artiforkHome: './test-artifork-home' })
    registry.register({
      name: 'first',
      variables: { ARTIFORK_SHARED: { description: 'First owner.' } },
      resolve: () => ({ ARTIFORK_SHARED: 'first' }),
    })

    expect(() => registry.register({
      name: 'second',
      variables: { ARTIFORK_SHARED: { description: 'Second owner.' } },
      resolve: () => ({ ARTIFORK_SHARED: 'second' }),
    })).toThrow(/ARTIFORK_SHARED.*first.*second|ARTIFORK_SHARED.*second.*first/)
  })

  it('rejects duplicate contributor names and malformed declarations', () => {
    const registry = new ShellEnvRegistry(new Context(), { artiforkHome: './test-artifork-home' })
    registry.register({
      name: 'declared',
      variables: { ARTIFORK_DECLARED: { description: 'Declared fact.' } },
      resolve: () => ({}),
    })

    expect(() => registry.register({
      name: 'declared',
      variables: { ARTIFORK_ANOTHER: { description: 'Another fact.' } },
      resolve: () => ({}),
    })).toThrow(/already registered/)
    expect(() => registry.register({
      name: ' ',
      variables: { ARTIFORK_BLANK_NAME: { description: 'Blank owner.' } },
      resolve: () => ({}),
    })).toThrow(/name must be non-empty/)
    expect(() => registry.register({
      name: 'invalid-key',
      variables: { artifork_invalid: { description: 'Invalid key.' } } as unknown as Record<'ARTIFORK_INVALID', { description: string }>,
      resolve: () => ({}),
    })).toThrow(/invalid key/)
    expect(() => registry.register({
      name: 'reserved-key',
      variables: { ARTIFORK_HOME: { description: 'Reserved key.' } },
      resolve: () => ({}),
    })).toThrow(/reserved key/)
    expect(() => registry.register({
      name: 'blank-description',
      variables: { ARTIFORK_BLANK_DESCRIPTION: { description: ' ' } },
      resolve: () => ({}),
    })).toThrow(/must describe/)
  })

  it('rejects undeclared variables returned by a contributor', () => {
    const ctx = new Context()
    const registry = new ShellEnvRegistry(ctx, { artiforkHome: './test-artifork-home' })
    registry.register({
      name: 'drifted-provider',
      variables: { ARTIFORK_DECLARED: { description: 'Declared fact.' } },
      resolve: () => ({ ARTIFORK_UNDECLARED: 'bad' }),
    })

    expect(() => registry.collect(execution())).toThrow(/drifted-provider.*ARTIFORK_UNDECLARED/)
  })

  it('rejects non-string values returned by a contributor', () => {
    const registry = new ShellEnvRegistry(new Context(), { artiforkHome: './test-artifork-home' })
    registry.register({
      name: 'wrong-value-type',
      variables: { ARTIFORK_STRING: { description: 'String fact.' } },
      resolve: () => ({ ARTIFORK_STRING: 42 }) as unknown as Record<'ARTIFORK_STRING', string>,
    })

    expect(() => registry.collect(execution())).toThrow(/wrong-value-type.*non-string.*ARTIFORK_STRING/)
  })

  it('removes an effect-scoped contributor when its plugin is disposed', async () => {
    const ctx = new Context()
    const registry = new ShellEnvRegistry(ctx, { artiforkHome: './test-artifork-home' })
    const fiber = await ctx.plugin({
      inject: ['shellEnv'],
      apply(inner: Context) {
        inner.shellEnv.register({
          name: 'temporary',
          variables: { ARTIFORK_TEMPORARY: { description: 'Temporary fact.' } },
          resolve: () => ({ ARTIFORK_TEMPORARY: 'present' }),
        })
      },
    })

    expect(registry.collect(execution()).ARTIFORK_TEMPORARY).toBe('present')
    await fiber.dispose()
    expect(registry.collect(execution())).not.toHaveProperty('ARTIFORK_TEMPORARY')
  })

  it('returns an explicit contributor disposer', () => {
    const registry = new ShellEnvRegistry(new Context(), { artiforkHome: './test-artifork-home' })
    const dispose = registry.register({
      name: 'explicit-disposal',
      variables: { ARTIFORK_EXPLICIT_DISPOSAL: { description: 'Explicitly disposed fact.' } },
      resolve: () => ({ ARTIFORK_EXPLICIT_DISPOSAL: 'present' }),
    })

    expect(registry.collect(execution()).ARTIFORK_EXPLICIT_DISPOSAL).toBe('present')
    dispose()
    expect(registry.collect(execution())).not.toHaveProperty('ARTIFORK_EXPLICIT_DISPOSAL')
  })

  it('the plugin registers the service with no contributors on load', async () => {
    const ctx = new Context()
    await ctx.plugin(BashEnvPlugin)
    expect(ctx.shellEnv).toBeInstanceOf(ShellEnvRegistry)
    expect(ctx.shellEnv.list()).toEqual([])
  })
})
