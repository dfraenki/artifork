/** The standalone SDK-minimal bundle's complete declared Cordis tree. */

import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import * as yaml from 'js-yaml'
import { describe, expect, it } from 'vitest'
import { entryListSchema } from '@artifork/cordis-plugin-include'

function packageName(specifier: string): string {
  return specifier.startsWith('@') ? specifier.split('/').slice(0, 2).join('/') : specifier.split('/')[0]!
}

describe('sdk-minimal bundle', () => {
  it('declares one standalone allowlisted tree with every row dependency', () => {
    const root = fileURLToPath(new URL('..', import.meta.url))
    const manifest = JSON.parse(readFileSync(resolve(root, 'package.json'), 'utf8')) as {
      dependencies?: Record<string, string>
      artifork?: { bundle?: { patch?: string } }
    }
    expect(manifest.artifork?.bundle?.patch).toBe('./cordis.patch.yml')
    const patches = yaml.load(
      readFileSync(resolve(root, manifest.artifork!.bundle!.patch!), 'utf8'),
      { schema: entryListSchema },
    ) as Array<{ insert?: Array<{ id?: string; inject?: string[]; name?: string; config?: Record<string, unknown>; disabled?: unknown }> }>
    expect(patches).toHaveLength(1)
    const rows = patches[0]?.insert ?? []
    expect(rows.map(row => [row.id, row.name])).toEqual([
      ['sdk-app-startup', '@artifork/sdk-app'],
      ['sdk-jsonrpc-server', '@artifork/sdk-jsonrpc-server'],
      ['deepseek-llm-api-extensions', '@artifork/deepseek-llm-api-extensions'],
      ['session-log-deepseek', '@artifork/session-log-deepseek'],
      ['plugin-package-inventory-deepseek', '@artifork/plugin-package-inventory-deepseek'],
      ['llm-deepseek', '@artifork/llm-deepseek-api-key'],
      ['sandbox', '@artifork/sandbox-local'],
      ['filesystem', '@artifork/fs-local'],
      ['attachment-local', '@artifork/attachment-local'],
      ['tool-fs', '@artifork/tool-fs'],
      ['working-directory', '@artifork/working-directory'],
      ['tool-working-directory', '@artifork/tool-working-directory'],
      ['session-projection', '@artifork/session-projection'],
      ['token-meter', '@artifork/token-meter'],
      ['compaction-basic', '@artifork/compaction-basic'],
      ['image-offload', '@artifork/compaction-image-offload'],
      ['sandbox-policy', '@artifork/sandbox-policy'],
      ['subprocess', '@artifork/subprocess-local'],
      ['pty', '@artifork/terminal'],
      ['terminal-bash', '@artifork/terminal-bash'],
      ['terminal-pwsh', '@artifork/terminal-bash'],
      ['timer', '@artifork/cordis-plugin-timer'],
      ['llm', '@artifork/llm'],
      ['session', '@artifork/session'],
      ['session-title', '@artifork/session-title'],
      ['system-prompt', '@artifork/system-prompt'],
      ['tools', '@artifork/tools'],
      ['tool-executor-native', '@artifork/tool-executor-native'],
      ['mcp-resources', '@artifork/mcp-resources'],
      ['agent', '@artifork/agent'],
      ['llm-retry', '@artifork/llm-retry'],
      ['jobs', '@artifork/jobs-local'],
      ['agent-loop', '@artifork/agent-loop'],
      ['persistent-bash', '@artifork/tool-bash-persistent'],
      ['persistent-pwsh', '@artifork/tool-pwsh-persistent'],
      ['sessions', '@artifork/session-persistence-jsonl'],
      ['session-checkpoint-policy', '@artifork/session-checkpoint-policy'],
    ])
    expect(rows.find(row => row.id === 'sdk-app-startup')?.config).toEqual({ profile: 'sdk-minimal' })
    expect(rows.find(row => row.id === 'sdk-jsonrpc-server')).toMatchObject({
      inject: ['sdkAppStartup', 'loader'],
      config: { maxTokensAsSuccess: false },
    })
    expect(rows.find(row => row.id === 'llm-deepseek')?.config).toEqual({
      apiKeyEnv: 'DEEPSEEK_API_KEY',
      defaultContextWindow: { __jsExpr: 'Number(process.env.ARTIFORK_CONTEXT_WINDOW ?? 1000000)' },
      streamIdleTimeoutMs: 172800000,
    })
    expect(rows.find(row => row.id === 'system-prompt')?.config).toEqual({
      includeHarnessIdentity: false,
      includeRuntimeContext: false,
      personaPrefix: { __jsExpr: "process.env.ARTIFORK_SYSTEM_PROMPT ?? 'You are a helpful software engineer assistant.'" },
    })
    expect(rows.find(row => row.id === 'agent-loop')?.config).toEqual({ agents: [] })
    expect(rows.find(row => row.id === 'tool-fs')?.config).toEqual({ read: false, readImage: true, write: false, edit: false })
    expect(rows.find(row => row.id === 'compaction-basic')?.config).toBeUndefined()
    expect(rows.find(row => row.id === 'terminal-bash')).toMatchObject({
      disabled: { __jsExpr: "process.platform === 'win32'" },
    })
    expect(rows.find(row => row.id === 'terminal-pwsh')).toMatchObject({
      disabled: { __jsExpr: "process.platform !== 'win32'" },
      config: { shellDialect: 'pwsh', timeoutMs: 300000 },
    })
    expect(Object.keys(manifest.dependencies ?? {}).sort()).toEqual(
      [...new Set(rows.map(row => row.name).filter((name): name is string => name !== undefined).map(packageName))].sort(),
    )
  })
})
