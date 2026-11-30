import { createServer, type IncomingMessage, type ServerResponse } from 'node:http'
import { execFile } from 'node:child_process'
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { promisify } from 'node:util'
import { Client, StreamableHTTPClientTransport } from '@modelcontextprotocol/client'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { readLinkMessages } from '@deepseek-ai/dsh-experimental-factory-link'
import { buildRegistry } from '../src/mcp.ts'
import { handleMcpRequest } from '../src/protocol.ts'

const run = promisify(execFile)

const GOAL = '## Milestones\n\n- M1: Engine\n\n## Acceptance criteria\n\n- M1: `echo core > core.ts` builds\n'

let workspace: string

beforeAll(async () => {
  workspace = await mkdtemp(join(tmpdir(), 'dsh-factory-mcp-e2e-'))
  const app = join(workspace, 'piano')
  await mkdir(app, { recursive: true })
  await writeFile(join(app, 'MUTATION_SPAWN.json'), JSON.stringify({
    version: 1, sourceCommit: 'a'.repeat(40), createdAt: '2026-01-01T00:00:00.000Z',
    goalSha256: 'b'.repeat(64), homePath: '.mutation-home',
  }, null, 2))
  await writeFile(join(app, 'MUTATION_GOAL.md'), GOAL)
  await run('git', ['init'], { cwd: app })
  await run('git', ['config', 'user.name', 'Fixture'], { cwd: app })
  await run('git', ['config', 'user.email', 'fixture@example.test'], { cwd: app })
  await run('git', ['add', '-A'], { cwd: app })
  await run('git', ['commit', '-m', 'Spawn mutation baseline'], { cwd: app })
})

afterAll(async () => {
  await rm(workspace, { recursive: true, force: true })
})

/** A real HTTP server in front of the same handler the webServer route serves. */
async function startServer(): Promise<{ url: string; close: () => Promise<void> }> {
  const registry = buildRegistry({ appsDir: workspace }, { name: 'artifork', version: '0.2.2-alpha.2' })
  const server = createServer((req: IncomingMessage, res: ServerResponse) => {
    const chunks: Buffer[] = []
    req.on('data', chunk => chunks.push(chunk as Buffer))
    req.on('end', () => {
      const body = Buffer.concat(chunks)
      const request = new Request(`http://127.0.0.1${req.url ?? '/'}`, {
        method: req.method,
        headers: req.headers as Record<string, string>,
        body: req.method === 'POST' && body.length > 0 ? body : undefined,
      })
      handleMcpRequest(request, registry)
        .then(async response => {
          res.writeHead(response.status, Object.fromEntries(response.headers))
          res.end(Buffer.from(await response.arrayBuffer()))
        })
        .catch((error: unknown) => {
          res.writeHead(500).end(String(error))
        })
    })
  })
  const listening = Promise.withResolvers<void>()
  server.listen(0, '127.0.0.1', listening.resolve)
  await listening.promise
  const address = server.address()
  if (address === null || typeof address === 'string') throw new Error('e2e MCP server has no TCP address')
  return {
    url: `http://127.0.0.1:${address.port}/factory/mcp`,
    close: () => new Promise((resolve, reject) => {
      server.close(error => (error === undefined ? resolve() : reject(error)))
    }),
  }
}

describe('official MCP client end-to-end', () => {
  it('initializes, lists tools, talks to a clone, and reads resources', async () => {
    const { url, close } = await startServer()
    const client = new Client({ name: 'e2e-client', version: '1.0.0' })
    try {
      await client.connect(new StreamableHTTPClientTransport(new URL(url)))
      const tools = await client.listTools()
      expect(tools.tools.map(tool => tool.name)).toContain('artifork_message_clone')
      const listing = await client.callTool({ name: 'artifork_apps', arguments: {} })
      expect(JSON.stringify(listing.content)).toContain('- piano: M1/1, running')
      await client.callTool({ name: 'artifork_message_clone', arguments: { app: 'piano', text: 'focus M1' } })
      const inbox = await readLinkMessages(join(workspace, 'piano'), 'inbox')
      expect(inbox).toHaveLength(1)
      expect(inbox[0]).toMatchObject({ from: 'mother', text: 'focus M1' })
      await client.callTool({ name: 'artifork_pause_clone', arguments: { app: 'piano', paused: true } })
      const reports = await client.callTool({ name: 'artifork_clone_messages', arguments: { app: 'piano' } })
      expect(JSON.stringify(reports.content)).toContain('no messages yet')
      const resources = await client.listResources()
      expect(resources.resources.map(resource => resource.uri)).toContain('artifork://apps/piano/goal')
      const goal = await client.readResource({ uri: 'artifork://apps/piano/goal' })
      expect(goal.contents[0].text).toContain('M1: Engine')
    } finally {
      await client.close()
      await close()
    }
  })
})
