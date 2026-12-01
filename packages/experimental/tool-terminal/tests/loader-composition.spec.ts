import { executeToolFixture } from '@artifork/tool-testkit'
import * as NativeToolExecutor from '@artifork/tool-executor-native'
import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { unsupportedModel, provideWorkingDirectoryFixture, unsupportedInbox } from '@artifork/agent-loop-testkit'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'
import { afterEach, describe, expect, it } from 'vitest'
import { Context } from '@artifork/cordis'
import Loader from '@artifork/cordis-plugin-loader'
import Include from '@artifork/cordis-plugin-include'
import { ToolCallId } from '@artifork/llm'
import { Session, SessionId } from '@artifork/session'
import AgentRegistry from '@artifork/agent'
import type { Agent } from '@artifork/agent'
import SystemPrompt from '@artifork/system-prompt'
import ToolRuntime from '@artifork/tools'
import TerminalSessionService from '@artifork/terminal'
import SandboxProvider from '@artifork/sandbox'
import type { ConfinedArgv, SandboxPolicy } from '@artifork/sandbox'
import SandboxPolicyService from '@artifork/sandbox-policy'
import SessionProjectionRegistry from '@artifork/session-projection'
import LocalSubprocessRuntime from '@artifork/subprocess-local'
import * as TerminalLocal from '@artifork/terminal-bash'
import * as ToolPty from '@artifork/tool-terminal'

let root: string | undefined
let context: Context | undefined

afterEach(async () => {
  await context?.fiber.dispose()
  context = undefined
  if (root !== undefined) await rm(root, { recursive: true, force: true })
  root = undefined
})

class PassthroughSandbox extends SandboxProvider {
  async confine(argv: readonly string[], _policy: SandboxPolicy): Promise<ConfinedArgv> {
    return { argv: [...argv], enforcement: 'full', denialSignatures: [], runnerFailureRules: [] }
  }
}

async function agent(ctx: Context): Promise<Agent> {
  const scope = ctx.plugin(() => {})
  const id = SessionId('pty-loader-agent')
  const session = Session.create(id)
  const value: Agent = {
    id, options: {}, session, model: unsupportedModel(),
    inbox: unsupportedInbox(),
    status: 'idle',
    ctx: scope.ctx,
    send: () => {},
    followup: () => {}, steer: () => {}, inject: () => {}, cancel() {},
    runMaintenance: job => job(new AbortController().signal),
    whenIdle: () => Promise.resolve(),
  }
  await ctx.agents.register(value)
  return value
}

function resultText(result: { content: { type: string; text?: string }[] }): string {
  return result.content.filter(block => block.type === 'text').map(block => block.text).join('')
}

const suite = process.platform === 'linux' || process.platform === 'darwin' ? describe : describe.skip

suite('terminal real Loader composition through cordis.yml', () => {
  it('boots cordis.yml and preserves shell state across real tool calls', async () => {
    root = await mkdtemp(join(tmpdir(), 'artifork-pty-loader-'))
    const configPath = join(root, 'cordis.yml')
    await writeFile(configPath, [
      "- name: '@artifork/agent'",
      "- name: '@artifork/system-prompt'",
      "- name: '@artifork/tools'",
      "- name: '@artifork/tool-executor-native'",
      "- name: '@artifork/terminal'",
      "- name: '@artifork/test-sandbox'",
      "- name: '@artifork/session-projection'",
      "- name: '@artifork/sandbox-policy'",
      '  config:',
      '    mode: danger-full-access',
      `    workspaceRoot: ${JSON.stringify(root)}`,
      "- name: '@artifork/subprocess-local'",
      "- name: '@artifork/terminal-bash'",
      '  config:',
      '    pollIntervalMs: 10',
      '    exactProbeAfterMs: 20',
      '    idleSilenceMs: 250',
      '    handoffGraceMs: 250',
      '    timeoutMs: 2000',
      '    disposeGraceMs: 500',
      "- name: '@artifork/tool-terminal'",
      '',
    ].join('\n'))

    context = new Context()

    provideWorkingDirectoryFixture(context)
    context.baseUrl = pathToFileURL(root).href + '/'
    await context.plugin(Loader)
    context.loader.builtins.include = Include
    const modules = new Map<string, unknown>([
      ['@artifork/agent', AgentRegistry],
      ['@artifork/system-prompt', SystemPrompt],
      ['@artifork/tools', ToolRuntime],
      ['@artifork/tool-executor-native', NativeToolExecutor],
      ['@artifork/terminal', TerminalSessionService],
      ['@artifork/test-sandbox', PassthroughSandbox],
      ['@artifork/session-projection', SessionProjectionRegistry],
      ['@artifork/sandbox-policy', SandboxPolicyService],
      ['@artifork/subprocess-local', LocalSubprocessRuntime],
      ['@artifork/terminal-bash', TerminalLocal],
      ['@artifork/tool-terminal', ToolPty],
    ])
    context.loader.internal = {
      version: 'v2',
      async import(specifier: string) {
        if (!modules.has(specifier)) throw new Error(`unexpected Loader import: ${specifier}`)
        return modules.get(specifier)
      },
    } as unknown as NonNullable<typeof context.loader.internal>
    await context.loader.create({ name: 'cordis:include', config: { path: pathToFileURL(configPath).href } })
    await context.loader.await()

    const owner = await agent(context)
    const signal = new AbortController().signal
    const spawn = await executeToolFixture(context, {
      signal, callId: ToolCallId('spawn'), name: 'terminal_open', arguments: { type: 'shell', name: 'main', cwd: root }, agent: owner,
    })
    expect(resultText(spawn)).toContain('started terminal session pty-1 (main)')

    await executeToolFixture(context, {
      signal, callId: ToolCallId('state'), name: 'terminal_send', arguments: { sessionId: 'pty-1', text: 'export KEEP=loader; cd /' }, agent: owner,
    })
    const read = await executeToolFixture(context, {
      signal, callId: ToolCallId('read'), name: 'terminal_send', arguments: { sessionId: 'pty-1', text: 'printf "cwd=%s keep=%s\\n" "$PWD" "$KEEP"' }, agent: owner,
    })
    expect(resultText(read)).toContain('cwd=/ keep=loader')
    expect(context.terminals.list(owner)).toHaveLength(1)
  }, 15_000)
})
