import { describe, expect, it } from 'vitest'
import type { McpRegistry } from '../src/mcp.ts'
import { handleMcpRequest, MCP_ROUTE_PATH } from '../src/protocol.ts'

const signal = new AbortController().signal

function request(body: unknown, method = 'POST'): Request {
  if (method !== 'POST') return new Request('http://localhost/factory/mcp', { method })
  return new Request('http://localhost/factory/mcp', {
    method,
    headers: { 'content-type': 'application/json' },
    body: typeof body === 'string' ? body : JSON.stringify(body),
  })
}

function rpc(id: unknown, method: string, params?: unknown): unknown {
  return { jsonrpc: '2.0', id, method, ...(params === undefined ? {} : { params }) }
}

function fakeRegistry(overrides: Partial<McpRegistry> = {}): McpRegistry {
  return {
    serverInfo: { name: 'artifork', version: 'test' },
    tools: async () => [{
      name: 'echo',
      description: 'Echoes.',
      inputSchema: { type: 'object', properties: { text: { type: 'string' } } },
      run: async args => `echo: ${String(args.text)}`,
    }],
    resources: async () => [{ uri: 'artifork://apps/piano/goal', name: 'piano goal', description: 'The goal.', mimeType: 'text/markdown' }],
    readResource: async uri => {
      if (!uri.includes('piano')) throw new Error(`no spawned app named`)
      return { uri, mimeType: 'text/markdown', text: 'goal text' }
    },
    ...overrides,
  }
}

describe('handleMcpRequest', () => {
  it('exposes the route path and refuses non-POST methods', async () => {
    expect(MCP_ROUTE_PATH).toBe('/factory/mcp')
    const response = await handleMcpRequest(request(rpc(1, 'ping'), 'GET'), fakeRegistry())
    expect(response.status).toBe(405)
    expect(response.headers.get('allow')).toBe('POST')
  })

  it('answers 202 for notifications and parses nothing else from them', async () => {
    const response = await handleMcpRequest(request({ jsonrpc: '2.0', method: 'notifications/initialized' }), fakeRegistry())
    expect(response.status).toBe(202)
    expect(await response.text()).toBe('')
  })

  it('answers JSON-RPC errors for broken bodies', async () => {
    const parseError = await handleMcpRequest(request('{not json'), fakeRegistry())
    expect(await parseError.json()).toMatchObject({ error: { code: -32700 } })
    const array = await handleMcpRequest(request([rpc(1, 'ping')]), fakeRegistry())
    expect(await array.json()).toMatchObject({ error: { code: -32600 } })
    const scalar = await handleMcpRequest(request('"hello"'), fakeRegistry())
    expect(await scalar.json()).toMatchObject({ error: { code: -32600 } })
    const noMethod = await handleMcpRequest(request({ jsonrpc: '2.0', id: 1 }), fakeRegistry())
    expect(await noMethod.json()).toMatchObject({ error: { code: -32600 } })
  })

  it('initializes with the requested protocol version echoed back', async () => {
    const echo = await handleMcpRequest(request(rpc(1, 'initialize', { protocolVersion: '2025-11-25' })), fakeRegistry())
    const body = await echo.json() as { result: Record<string, unknown> }
    expect(body.result.protocolVersion).toBe('2025-11-25')
    expect(body.result.serverInfo).toEqual({ name: 'artifork', version: 'test' })
    expect(body.result.capabilities).toMatchObject({ tools: { listChanged: false }, resources: { listChanged: false } })
    expect(body.result.instructions).toContain('Artifork')
    const defaulted = await handleMcpRequest(request(rpc(2, 'initialize')), fakeRegistry())
    expect(((await defaulted.json()) as { result: { protocolVersion: string } }).result.protocolVersion).toBe('2025-06-18')
    const junk = await handleMcpRequest(request(rpc(3, 'initialize', 'nope')), fakeRegistry())
    expect(((await junk.json()) as { result: { protocolVersion: string } }).result.protocolVersion).toBe('2025-06-18')
  })

  it('answers ping and lists tools', async () => {
    const pong = await handleMcpRequest(request(rpc(1, 'ping')), fakeRegistry())
    expect(await pong.json()).toEqual({ jsonrpc: '2.0', id: 1, result: {} })
    const list = await handleMcpRequest(request(rpc(2, 'tools/list')), fakeRegistry())
    const body = await list.json() as { result: { tools: Array<{ name: string; description: string; inputSchema: unknown }> } }
    expect(body.result.tools).toHaveLength(1)
    expect(body.result.tools[0]).toMatchObject({ name: 'echo', description: 'Echoes.' })
  })

  it('calls tools and turns failures into isError results', async () => {
    const registry = fakeRegistry()
    const ok = await handleMcpRequest(request(rpc(1, 'tools/call', { name: 'echo', arguments: { text: 'hi' } })), registry)
    expect(await ok.json()).toEqual({ jsonrpc: '2.0', id: 1, result: { content: [{ type: 'text', text: 'echo: hi' }] } })
    const noArgs = await handleMcpRequest(request(rpc(2, 'tools/call', { name: 'echo' })), registry)
    expect(await noArgs.json()).toEqual({ jsonrpc: '2.0', id: 2, result: { content: [{ type: 'text', text: 'echo: undefined' }] } })
  })

  it('answers invalid params for broken tool calls and unknown tools', async () => {
    const registry = fakeRegistry()
    const badParams = await handleMcpRequest(request(rpc(1, 'tools/call', 'nope')), registry)
    expect(await badParams.json()).toMatchObject({ error: { code: -32602, message: 'tools/call params must be an object with a name' } })
    const noName = await handleMcpRequest(request(rpc(2, 'tools/call', {})), registry)
    expect(await noName.json()).toMatchObject({ error: { code: -32602, message: 'tools/call requires a tool name string' } })
    const unknown = await handleMcpRequest(request(rpc(3, 'tools/call', { name: 'ghost' })), registry)
    expect(await unknown.json()).toMatchObject({ error: { code: -32602, message: "unknown tool \"ghost\"" } })
    const badArgs = await handleMcpRequest(request(rpc(4, 'tools/call', { name: 'echo', arguments: 'nope' })), registry)
    expect(await badArgs.json()).toMatchObject({ error: { code: -32602, message: 'arguments must be a JSON object' } })
  })

  it('reports thrown tool errors as isError results, even non-Error throws', async () => {
    const registry = fakeRegistry({
      tools: async () => [{
        name: 'bomb',
        description: 'Throws.',
        inputSchema: { type: 'object', properties: {} },
        run: async () => {
          throw 'a string, not an Error'
        },
      }],
    })
    const boom = await handleMcpRequest(request(rpc(1, 'tools/call', { name: 'bomb' })), registry)
    expect(await boom.json()).toEqual({
      jsonrpc: '2.0', id: 1,
      result: { content: [{ type: 'text', text: 'a string, not an Error' }], isError: true },
    })
  })

  it('lists and reads resources, refusing unknown reads', async () => {
    const registry = fakeRegistry()
    const list = await handleMcpRequest(request(rpc(1, 'resources/list')), registry)
    expect(await list.json()).toEqual({
      jsonrpc: '2.0', id: 1,
      result: { resources: [{ uri: 'artifork://apps/piano/goal', name: 'piano goal', description: 'The goal.', mimeType: 'text/markdown' }] },
    })
    const read = await handleMcpRequest(request(rpc(2, 'resources/read', { uri: 'artifork://apps/piano/goal' })), registry)
    expect(await read.json()).toEqual({
      jsonrpc: '2.0', id: 2,
      result: { contents: [{ uri: 'artifork://apps/piano/goal', mimeType: 'text/markdown', text: 'goal text' }] },
    })
    const noUri = await handleMcpRequest(request(rpc(3, 'resources/read', {})), registry)
    expect(await noUri.json()).toMatchObject({ error: { code: -32602 } })
    const badParams = await handleMcpRequest(request(rpc(4, 'resources/read', 'nope')), registry)
    expect(await badParams.json()).toMatchObject({ error: { code: -32602 } })
    const missing = await handleMcpRequest(request(rpc(5, 'resources/read', { uri: 'artifork://apps/ghost/goal' })), registry)
    expect(await missing.json()).toMatchObject({ error: { code: -32002 } })
  })

  it('answers method-not-found for unknown methods', async () => {
    const response = await handleMcpRequest(request(rpc(1, 'completions/complete')), fakeRegistry())
    expect(await response.json()).toMatchObject({ error: { code: -32601, message: 'method "completions/complete" is not supported' } })
  })
})
