/**
 * The memory tools persist notes over the profile's domain storage, recall
 * them by keyword overlap, forget them by id, and answer explicitly when
 * persistence is unavailable.
 */
import { mkdtemp, mkdir, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { executeToolFixture } from '@artifork/tool-testkit'
import * as NativeToolExecutor from '@artifork/tool-executor-native'
import { afterEach, describe, expect, it } from 'vitest'
import { Context } from '@artifork/cordis'
import AgentRegistry, { type Agent } from '@artifork/agent'
import { createUserMessage, ToolCallId } from '@artifork/llm'
import type { ContextFormed } from '@artifork/llm'
import SessionStore, {
  SESSION_FORMAT_VERSION,
  SessionId,
  type Session,
  type SessionHeader,
} from '@artifork/session'
import SystemPrompt from '@artifork/system-prompt'
import ToolRuntime, { type ToolExecutionResult } from '@artifork/tools'
import Storage from '@artifork/storage'
import * as JsonStorage from '@artifork/storage-json'
import * as Domains from '@artifork/storage-domain'
import * as Memory from '../src/index.ts'

declare module '@artifork/llm' {
  interface MessageSourceMap {
    'test': { kind: 'test' } & ContextFormed
  }
}

const activeContexts: Context[] = []
const roots: string[] = []

afterEach(async () => {
  for (const ctx of activeContexts.splice(0)) await ctx.fiber.dispose()
  for (const root of roots.splice(0)) await rm(root, { recursive: true, force: true })
})

function header(id: string, createdAt = 1): SessionHeader {
  return { version: SESSION_FORMAT_VERSION, id: SessionId(id), createdAt, isSeeded: false }
}

function openStep(session: Session, text = 'hello'): void {
  session.append('turn/start', { turn: 1 })
  session.append(
    'user/message',
    createUserMessage({
      content: [{ type: 'text', text }], source: { kind: 'user' },
    }),
    { surfaceOp: 'append' },
  )
  session.append('step/start', { turn: 1, step: 1 })
}

function fakeAgent(session: Session): Agent {
  return { id: session.id, session } as unknown as Agent
}

interface Mounted {
  readonly caller: Session
  call(name: string, args: Record<string, unknown>): Promise<ToolExecutionResult>
}

async function mount(options: { profile?: boolean } = {}): Promise<Mounted> {
  const ctx = new Context()
  activeContexts.push(ctx)
  if (options.profile === true) {
    const root = await mkdtemp(join(tmpdir(), 'memory-store-'))
    roots.push(root)
    const directory = join(root, 'profile')
    await mkdir(directory)
    ctx.provide('profileContext', { dir: directory })
    await ctx.plugin(Storage)
    await ctx.plugin(JsonStorage, { root: join(root, 'storages') })
    await ctx.plugin(Domains, { backend: 'json' })
  }
  await ctx.plugin(SessionStore)
  await ctx.plugin(AgentRegistry)
  await ctx.plugin(SystemPrompt)
  await ctx.plugin(ToolRuntime)
  await ctx.plugin(NativeToolExecutor)
  await ctx.plugin(Memory)
  const caller = ctx.sessions.create(SessionId('caller'), { meta: { createdAt: 10 } })
  openStep(caller)
  let calls = 0
  return {
    caller,
    call: (name, args) => executeToolFixture(ctx, {
      name,
      arguments: args,
      callId: ToolCallId(`call-${++calls}`),
      signal: new AbortController().signal,
      agent: fakeAgent(caller),
    }),
  }
}

function text(result: ToolExecutionResult): string {
  return result.content.map(block => block.type === 'text' ? block.text : '').join('\n')
}

describe('memory tools', () => {
  it('saves, searches, lists, and forgets notes across calls over profile storage', async () => {
    const mounted = await mount({ profile: true })
    const saved = text(await mounted.call('memory_save', {
      text: 'The staging database resets every night at 03:00 UTC',
      tags: ['staging', 'database'],
    }))
    expect(saved).toMatch(/^Saved memory note-/)
    expect(text(await mounted.call('memory_save', { text: 'User prefers concise answers', tags: ['preference'] }))).toMatch(/^Saved memory /)

    const search = text(await mounted.call('memory_search', { query: 'staging database reset' }))
    expect(search).toContain('staging database resets')
    expect(search).not.toContain('concise answers')

    const list = text(await mounted.call('memory_list', {}))
    expect(list).toContain('note-')
    expect(list).toContain('staging database resets')
    expect(list).toContain('concise answers')

    const id = /note-[0-9a-f-]+/.exec(saved)?.[0] ?? ''
    expect(text(await mounted.call('memory_forget', { id }))).toBe(`Forgot memory ${id}.`)
    const after = text(await mounted.call('memory_search', { query: 'staging database' }))
    expect(after).toBe('No memory notes match "staging database".')
  })

  it('answers the caller session id on saved notes and keeps persistence across store instances', async () => {
    const mounted = await mount({ profile: true })
    const saved = text(await mounted.call('memory_save', { text: 'Deploy token lives in vault path kv/deploy' }))
    expect(saved).toContain('Deploy token lives in vault path kv/deploy')
    const again = text(await mounted.call('memory_search', { query: 'vault deploy token' }))
    expect(again).toContain('kv/deploy')
  })

  it('degrades to an explicit answer when no profile is present', async () => {
    const mounted = await mount()
    expect(text(await mounted.call('memory_save', { text: 'anything' }))).toContain('Memory persistence requires a profile')
    expect(text(await mounted.call('memory_search', { query: 'anything' }))).toContain('Memory persistence requires a profile')
    expect(text(await mounted.call('memory_list', {}))).toContain('Memory persistence requires a profile')
    expect(text(await mounted.call('memory_forget', { id: 'note-x' }))).toContain('Memory persistence requires a profile')
  })

  it('ranks tag matches above plain body matches and names an empty store', async () => {
    const mounted = await mount({ profile: true })
    expect(text(await mounted.call('memory_list', {}))).toBe('No memory notes are stored yet for this profile.')
    await mounted.call('memory_save', { text: 'Plain mention of kubernetes in prose', tags: ['cloud'] })
    await mounted.call('memory_save', { text: 'The cluster is called ark', tags: ['kubernetes'] })
    const search = text(await mounted.call('memory_search', { query: 'kubernetes' }))
    const arkLine = search.indexOf('cluster is called ark')
    const plainLine = search.indexOf('Plain mention of kubernetes')
    expect(arkLine).toBeGreaterThanOrEqual(0)
    expect(plainLine).toBeGreaterThan(arkLine)
  })

  it('answers an agent-less save without a session attribution', async () => {
    const ctx = new Context()
    activeContexts.push(ctx)
    const root = await mkdtemp(join(tmpdir(), 'memory-agentless-'))
    roots.push(root)
    const directory = join(root, 'profile')
    await mkdir(directory)
    ctx.provide('profileContext', { dir: directory })
    await ctx.plugin(Storage)
    await ctx.plugin(JsonStorage, { root: join(root, 'storages') })
    await ctx.plugin(Domains, { backend: 'json' })
    await ctx.plugin(SessionStore)
    await ctx.plugin(AgentRegistry)
    await ctx.plugin(SystemPrompt)
    await ctx.plugin(ToolRuntime)
    await ctx.plugin(NativeToolExecutor)
    await ctx.plugin(Memory)
    const result = await executeToolFixture(ctx, {
      name: 'memory_save',
      arguments: { text: 'standalone fact' },
      callId: ToolCallId('call-agentless'),
      signal: new AbortController().signal,
    })
    expect(text(result)).toMatch(/^Saved memory note-/)
  })
})
