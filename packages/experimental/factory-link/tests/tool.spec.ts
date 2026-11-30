import { execFile } from 'node:child_process'
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { promisify } from 'node:util'
import type { Context } from '@deepseek-ai/cordis'
import { SPAWN_RECORD_NAME } from '@deepseek-ai/dsh-experimental-factory'
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import { appendLinkMessage } from '../src/link.ts'
import { MUTATION_HOME_NAME } from '@deepseek-ai/dsh-experimental-factory'
import * as link from '../src/index.ts'

const run = promisify(execFile)

interface SetupResult {
  section: ReturnType<typeof vi.fn>
  getSectionOrder: ReturnType<typeof vi.fn>
  register: ReturnType<typeof vi.fn>
  inject: ReturnType<typeof vi.fn>
}

function setup(config: link.Config = {}): SetupResult {
  const section = vi.fn()
  const getSectionOrder = vi.fn((key: string) => (key === 'TOOL_FACTORY_LINK' ? 2686 : 0))
  const register = vi.fn()
  const inject = vi.fn()
  const ctx = {
    systemPrompt: { section, getSectionOrder },
    tools: { register },
    inject,
  } as unknown as Context
  link.apply(ctx, config)
  return { section, getSectionOrder, register, inject }
}

type ToolName = 'factory_message_clone' | 'factory_clone_messages' | 'factory_edit_clone_file'

function tool(name: ToolName, config: link.Config = {}): {
  name: string
  description: string
  parameters: Record<string, unknown>
  output: { schema: unknown; render: (args: unknown, value: unknown) => unknown }
  execute: (args: unknown, exec: { signal: AbortSignal }) => Promise<Record<string, unknown>>
} {
  const { register } = setup(config)
  const found = register.mock.calls
    .map(call => call[0] as { name: string })
    .find(registered => registered.name === name)
  if (found === undefined) throw new Error(`tool ${name} was not registered`)
  return found as never
}

function exec(): { signal: AbortSignal } {
  return { signal: new AbortController().signal } as never
}

const SPAWN_RECORD = JSON.stringify({
  version: 1, sourceCommit: 'a'.repeat(40), createdAt: '2026-01-01T00:00:00.000Z',
  goalSha256: 'b'.repeat(64), homePath: '.mutation-home', port: 34577,
}, null, 2)

let workspace: string

beforeAll(async () => {
  workspace = await mkdtemp(join(tmpdir(), 'dsh-factory-link-tool-'))
  const app = join(workspace, 'apps', 'linked-app')
  await mkdir(app, { recursive: true })
  await writeFile(join(app, SPAWN_RECORD_NAME), `${SPAWN_RECORD}\n`)
  await git(app, ['init'])
})

afterAll(async () => {
  await rm(workspace, { recursive: true, force: true })
})

async function git(cwd: string, args: string[]): Promise<string> {
  return run('git', args, { cwd }).then(({ stdout }) => stdout.trim())
}

describe('resolveConfig', () => {
  it('defaults to the process working directory and the apps subdirectory', () => {
    expect(link.resolveConfig({})).toEqual({ repositoryPath: process.cwd(), appsDir: join(process.cwd(), 'apps') })
    expect(link.resolveConfig({ repositoryPath: `  ${workspace}  `, appsDir: ' gallery ' }))
      .toEqual({ repositoryPath: workspace, appsDir: join(workspace, 'gallery') })
  })

  it('refuses empty values', () => {
    expect(() => link.resolveConfig({ repositoryPath: '   ' })).toThrow('repositoryPath must not be empty')
    expect(() => link.resolveConfig({ appsDir: '   ' })).toThrow('appsDir must not be empty')
  })
})

describe('parseMessageArgs', () => {
  it('validates the app name and the text', () => {
    expect(link.parseMessageArgs({ app: 'app', text: ' do it ' })).toEqual({ app: 'app', text: ' do it ' })
    expect(() => link.parseMessageArgs(null)).toThrow('must be an object')
    expect(() => link.parseMessageArgs('nope')).toThrow('must be an object')
    expect(() => link.parseMessageArgs({})).toThrow('app must be a string')
    expect(() => link.parseMessageArgs({ app: 'app' })).toThrow('non-empty text string')
    expect(() => link.parseMessageArgs({ app: 'app', text: '   ' })).toThrow('non-empty text string')
  })
})

describe('parseReadArgs', () => {
  it('validates the app name and the optional clear flag', () => {
    expect(link.parseReadArgs({ app: 'app' })).toEqual({ app: 'app', clear: false })
    expect(link.parseReadArgs({ app: 'app', clear: true })).toEqual({ app: 'app', clear: true })
    expect(() => link.parseReadArgs(null)).toThrow('must be an object')
    expect(() => link.parseReadArgs({})).toThrow('app must be a string')
    expect(() => link.parseReadArgs({ app: 'app', clear: 'yes' })).toThrow('clear must be a boolean')
  })
})

describe('parseEditArgs', () => {
  it('validates the app, the path, and the content', () => {
    expect(link.parseEditArgs({ app: 'app', path: 'a.ts', content: 'x' })).toEqual({ app: 'app', path: 'a.ts', content: 'x' })
    expect(() => link.parseEditArgs(null)).toThrow('must be an object')
    expect(() => link.parseEditArgs({})).toThrow('app must be a string')
    expect(() => link.parseEditArgs({ app: 'app' })).toThrow('non-empty clone-relative path')
    expect(() => link.parseEditArgs({ app: 'app', path: '  ' })).toThrow('non-empty clone-relative path')
    expect(() => link.parseEditArgs({ app: 'app', path: 'a.ts' })).toThrow('requires a content string')
  })
})

describe('apply', () => {
  it('registers the link policy and all three tools in a factory checkout', () => {
    const { section, getSectionOrder, register, inject } = setup({ repositoryPath: workspace })
    expect(getSectionOrder).toHaveBeenCalledWith('TOOL_FACTORY_LINK')
    expect(section).toHaveBeenCalledTimes(1)
    expect(section).toHaveBeenCalledWith(expect.objectContaining({
      name: 'link:policy',
      order: 2686,
      text: expect.stringContaining('never to change its frozen goal'),
    }))
    expect(register).toHaveBeenCalledTimes(3)
    expect(register.mock.calls.map(call => (call[0] as { name: string }).name))
      .toEqual(['factory_message_clone', 'factory_clone_messages', 'factory_edit_clone_file'])
    expect(inject).toHaveBeenCalledWith(['webServer', 'connection'], expect.any(Function))
  })

  it('is inert inside a clone', async () => {
    const cloneRoot = join(workspace, 'clone-root')
    await mkdir(cloneRoot, { recursive: true })
    await writeFile(join(cloneRoot, SPAWN_RECORD_NAME), '{}\n')
    const { section, register, inject } = setup({ repositoryPath: cloneRoot })
    expect(section).not.toHaveBeenCalled()
    expect(register).not.toHaveBeenCalled()
    expect(inject).not.toHaveBeenCalled()
  })

  it('composes the console when the web server and connection services exist', () => {
    const { web, service } = {
      web: { routes: new Map<string, unknown>() },
      service: {
        getOrigin: () => 'http://localhost:8080',
        register: (route: { path: string }) => {
          (web.routes as Map<string, unknown>).set(route.path, route)
          return () => undefined
        },
      },
    }
    const inject = vi.fn((keys: string[], callback: (ctx: unknown) => void) => {
      callback({ webServer: service, connection: { requestRejection: () => undefined } })
    })
    const ctx = {
      systemPrompt: { section: vi.fn(), getSectionOrder: vi.fn(() => 2686) },
      tools: { register: vi.fn() },
      inject,
    } as unknown as Context
    link.apply(ctx, { repositoryPath: workspace })
    expect(web.routes.has('/factory/console')).toBe(true)
    expect(web.routes.has('/factory/console.json')).toBe(true)
    expect(web.routes.has('/factory/console/message')).toBe(true)
    expect(web.routes.has('/factory/console/pause')).toBe(true)
    expect(web.routes.has('/factory/console/file')).toBe(true)
  })
})

describe('factory_message_clone', () => {
  it('appends the message to the clone inbox and renders the confirmation', async () => {
    const registered = tool('factory_message_clone', { repositoryPath: workspace })
    const value = await registered.execute({ app: 'linked-app', text: 'switch to M2' }, exec())
    expect(value).toMatchObject({ app: 'linked-app' })
    await expect(readFile(join(workspace, 'apps', 'linked-app', MUTATION_HOME_NAME, 'link', 'inbox.jsonl'), 'utf8'))
      .resolves.toContain('switch to M2')
    expect(registered.output.render({}, value)).toEqual([{
      type: 'text',
      text: expect.stringContaining('Queued for linked-app'),
    }])
    await expect(registered.execute({ app: 'linked-app', text: '   ' }, exec())).rejects.toThrow('non-empty text string')
  })
})

describe('factory_clone_messages', () => {
  it('reads the outbox, clears it on demand, and renders the thread', async () => {
    const app = join(workspace, 'apps', 'linked-app')
    await appendLinkMessage(app, 'outbox', 'clone', 'M1 green, moving to M2')
    const registered = tool('factory_clone_messages', { repositoryPath: workspace })
    const value = await registered.execute({ app: 'linked-app' }, exec())
    expect(value).toMatchObject({ app: 'linked-app', cleared: 'kept', messages: [expect.objectContaining({ text: 'M1 green, moving to M2' })] })
    expect(registered.output.render({}, value)).toEqual([{
      type: 'text',
      text: expect.stringContaining('- [' ),
    }])
    const cleared = await registered.execute({ app: 'linked-app', clear: true }, exec())
    expect(cleared).toMatchObject({ cleared: 'cleared' })
    const empty = await registered.execute({ app: 'linked-app', clear: true }, exec())
    expect(empty).toMatchObject({ cleared: 'kept', messages: [] })
    expect(registered.output.render({}, empty)).toEqual([{
      type: 'text',
      text: expect.stringContaining('no outbox reports yet'),
    }])
  })
})

describe('factory_edit_clone_file', () => {
  it('writes into the clone checkout and renders the confirmation', async () => {
    const registered = tool('factory_edit_clone_file', { repositoryPath: workspace })
    const value = await registered.execute({ app: 'linked-app', path: 'src/new.ts', content: 'export {}\n' }, exec())
    expect(value).toMatchObject({ app: 'linked-app', path: join('src/new.ts') })
    await expect(readFile(join(workspace, 'apps', 'linked-app', 'src/new.ts'), 'utf8')).resolves.toBe('export {}\n')
    expect(registered.output.render({}, value)).toEqual([{
      type: 'text',
      text: expect.stringContaining('Wrote'),
    }])
    await expect(registered.execute({ app: 'linked-app', path: '.git/config', content: 'x' }, exec()))
      .rejects.toThrow('must not touch .git')
  })
})
