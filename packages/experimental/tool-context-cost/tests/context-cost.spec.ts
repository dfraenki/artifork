/** The context_cost tool reads whatever meter views the composition registers and names the absent meter. */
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
import SessionProjectionRegistry from '@artifork/session-projection'
import SystemPrompt from '@artifork/system-prompt'
import ToolRuntime, { type ToolExecutionResult } from '@artifork/tools'
import type {} from '@artifork/token-meter/projection'
import { z } from 'zod'
import * as ToolContextCost from '../src/index.ts'

declare module '@artifork/llm' {
  interface MessageSourceMap {
    'test': { kind: 'test' } & ContextFormed
  }
}

const activeContexts: Context[] = []

afterEach(async () => {
  for (const ctx of activeContexts.splice(0)) await ctx.fiber.dispose()
})

function createSession(ctx: Context, id: string, createdAt = 1): Session {
  void header
  return ctx.sessions.create(SessionId(id), { meta: { createdAt } })
}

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
  call(): Promise<ToolExecutionResult>
}

async function mount(projections: readonly unknown[] = []): Promise<Mounted> {
  const ctx = new Context()
  activeContexts.push(ctx)
  await ctx.plugin(SessionStore)
  await ctx.plugin(SessionProjectionRegistry)
  await ctx.plugin(AgentRegistry)
  await ctx.plugin(SystemPrompt)
  await ctx.plugin(ToolRuntime)
  await ctx.plugin(NativeToolExecutor)
  for (const projection of projections) await ctx.sessionProjections.register(projection as never)
  await ctx.plugin(ToolContextCost)
  const caller = createSession(ctx, 'caller', 10)
  openStep(caller)
  let calls = 0
  return {
    caller,
    call: () => executeToolFixture(ctx, {
      name: 'context_cost',
      arguments: {},
      callId: ToolCallId(`call-${++calls}`),
      signal: new AbortController().signal,
      agent: fakeAgent(caller),
    }),
  }
}

function text(result: ToolExecutionResult): string {
  return result.content.map(block => block.type === 'text' ? block.text : '').join('\n')
}

/** One static meter view: `view` answers a constant, so the fold never changes these tests' answers. */
function staticView(key: string, view: unknown): unknown {
  return {
    key,
    stateVersion: 1,
    stateSchema: z.object({}).strict(),
    init: () => ({}),
    apply: state => state,
    wire: {
      viewSchema: z.unknown(),
      view: () => view,
    },
  }
}

const usage = () => staticView('tokenUsage', {
  uncachedInputTokens: 1200, outputTokens: 300, cacheReadTokens: 4000, cacheWriteTokens: 500,
})

const pressure = (view: Record<string, number>) => staticView('contextPressure', view)

const breakdown = () => staticView('contextBreakdown', {
  systemTokens: 900, toolsTokens: 600, messageTokens: 2500,
})

describe('context_cost', () => {
  it('renders occupancy, surface breakdown, and whole-session usage with the window share', async () => {
    const mounted = await mount([usage(), pressure({ pressureTokens: 6000, projectedTokens: 6400, contextWindow: 128000 }), breakdown()])
    const report = text(await mounted.call())
    expect(report).toContain('session caller')
    expect(report).toContain('Context occupancy: 6400 tokens projected next request (5% of the 128000-token context window)')
    expect(report).toContain('system 900 + tools 600 + messages 2500 = 4000 tokens')
    expect(report).toContain('1200 uncached input, 4000 cache reads, 500 cache writes, 300 output = 6000 tokens')
  })

  it('falls back to the last reported request when only pressure exists, without claiming other sections', async () => {
    const mounted = await mount([pressure({ pressureTokens: 6000, contextWindow: 12000 })])
    const report = text(await mounted.call())
    expect(report).toContain('6000 tokens last reported request (50% of the 12000-token context window)')
    expect(report).not.toContain('projected next request')
    expect(report).not.toContain('Retained surface')
    expect(report).not.toContain('provider usage')
  })

  it('names the absent meter when no token-meter unit is registered', async () => {
    const mounted = await mount([])
    expect(text(await mounted.call())).toContain('No token meter is registered')
  })

  it('ignores registered views whose runtime shape does not match a meter reading', async () => {
    const mounted = await mount([staticView('tokenUsage', { uncachedInputTokens: 'many' })])
    expect(text(await mounted.call())).toContain('No token meter is registered')
  })

  it('answers an agent-less dispatch with a graceful message instead of throwing', async () => {
    const ctx = new Context()
    activeContexts.push(ctx)
    await ctx.plugin(SessionStore)
    await ctx.plugin(SessionProjectionRegistry)
    await ctx.plugin(AgentRegistry)
    await ctx.plugin(SystemPrompt)
    await ctx.plugin(ToolRuntime)
    await ctx.plugin(NativeToolExecutor)
    await ctx.plugin(ToolContextCost)
    const result = await executeToolFixture(ctx, {
      name: 'context_cost',
      arguments: {},
      callId: ToolCallId('call-agentless'),
      signal: new AbortController().signal,
    })
    expect(text(result)).toContain('No agent is attached to this call')
  })
})
