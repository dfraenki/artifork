/**
 * The MCP wire protocol: stateless Streamable HTTP. Every POST carries one
 * JSON-RPC message; requests get one JSON-RPC response, notifications get
 * `202 Accepted`, and anything else is refused. No sessions, no SSE — every
 * call is self-contained, which keeps the endpoint stateless behind the web
 * server's connection fence.
 * @module @deepseek-ai/dsh-experimental-factory-mcp/protocol
 */

import type { McpRegistry, McpTool } from './mcp.ts'

/** The MCP endpoint path served on the composition's web server. */
export const MCP_ROUTE_PATH = '/factory/mcp'

/** The JSON-RPC error payload shape. */
interface RpcError {
  readonly code: number
  readonly message: string
  readonly data?: unknown
}

/** A JSON-RPC request or notification as it arrives on the wire. */
interface RpcMessage {
  readonly jsonrpc?: unknown
  readonly id?: unknown
  readonly method?: unknown
  readonly params?: unknown
}

/** The error's message, or its string form for thrown non-errors. */
export function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}

const PARSE_ERROR = -32700
const INVALID_REQUEST = -32600
const METHOD_NOT_FOUND = -32601
const INVALID_PARAMS = -32602

/** The protocol version this server speaks; the client's request is echoed. */
const DEFAULT_PROTOCOL_VERSION = '2025-06-18'

function rpcResponse(id: unknown, result: unknown): Response {
  return Response.json({ jsonrpc: '2.0', id, result }, { status: 200, headers: { 'cache-control': 'no-store' } })
}

function rpcError(id: unknown, error: RpcError): Response {
  return Response.json({ jsonrpc: '2.0', id, error }, { status: 200, headers: { 'cache-control': 'no-store' } })
}

/** One MCP tool result: plain text content plus the loud-failure flag. */
interface ToolResult {
  readonly content: readonly { readonly type: 'text'; readonly text: string }[]
  readonly isError?: true
}

/** Validate an argument object; the MCP tools all take JSON objects. */
function argsObject(params: Record<string, unknown>): Record<string, unknown> {
  const args = params.arguments
  if (args === undefined) return {}
  if (args === null || typeof args !== 'object' || Array.isArray(args)) {
    throw new Error('arguments must be a JSON object')
  }
  return args as Record<string, unknown>
}

/** Summarize one thrown error as an MCP tool result, never a crash. */
function toolError(error: unknown): ToolResult {
  return { content: [{ type: 'text', text: errorMessage(error) }], isError: true }
}

function publicTool(tool: McpTool): Record<string, unknown> {
  return { name: tool.name, description: tool.description, inputSchema: tool.inputSchema }
}

/** Dispatch one JSON-RPC request against the registry. */
async function dispatch(id: unknown, message: RpcMessage, registry: McpRegistry, signal: AbortSignal): Promise<Response> {
  const method = message.method
  switch (method) {
    case 'initialize': {
      const params = message.params
      const requested = params !== null && typeof params === 'object' && !Array.isArray(params)
        ? (params as { protocolVersion?: unknown }).protocolVersion
        : undefined
      return rpcResponse(id, {
        protocolVersion: typeof requested === 'string' ? requested : DEFAULT_PROTOCOL_VERSION,
        capabilities: { tools: { listChanged: false }, resources: { listChanged: false } },
        serverInfo: { ...registry.serverInfo },
        instructions: 'Artifork: the software factory. Its projects are factories of clones, and every clone is one of your tools: call clone_<app> with a task and get its report. Use artifork_apps and artifork_projects to see what exists, artifork_message_clone and artifork_clone_messages for direct dialogue, and read each clone\'s goal, dialogue, and status as resources under artifork://apps/.',
      })
    }
    case 'ping':
      return rpcResponse(id, {})
    case 'tools/list': {
      const tools = await registry.tools(signal)
      return rpcResponse(id, { tools: tools.map(publicTool) })
    }
    case 'tools/call': {
      let tool: McpTool | undefined
      let args: Record<string, unknown>
      try {
        const params = message.params
        if (params === null || typeof params !== 'object' || Array.isArray(params)) {
          throw new Error('tools/call params must be an object with a name')
        }
        const name = (params as Record<string, unknown>).name
        if (typeof name !== 'string') throw new Error('tools/call requires a tool name string')
        tool = (await registry.tools(signal)).find(candidate => candidate.name === name)
        if (tool === undefined) throw new Error(`unknown tool ${JSON.stringify(name)}`)
        args = argsObject(params as Record<string, unknown>)
      } catch (error) {
        return rpcError(id, { code: INVALID_PARAMS, message: errorMessage(error) })
      }
      try {
        const text = await tool.run(args, signal)
        return rpcResponse(id, { content: [{ type: 'text', text }] })
      } catch (error) {
        return rpcResponse(id, toolError(error))
      }
    }
    case 'resources/list': {
      const resources = await registry.resources(signal)
      return rpcResponse(id, { resources: resources.map(resource => ({ ...resource })) })
    }
    case 'resources/read': {
      const params = message.params
      const uri = params !== null && typeof params === 'object' && !Array.isArray(params)
        ? (params as { uri?: unknown }).uri
        : undefined
      if (typeof uri !== 'string') return rpcError(id, { code: INVALID_PARAMS, message: 'resources/read requires a uri string' })
      try {
        const content = await registry.readResource(uri, signal)
        return rpcResponse(id, { contents: [{ uri: content.uri, mimeType: content.mimeType, text: content.text }] })
      } catch (error) {
        return rpcError(id, { code: -32002, message: errorMessage(error) })
      }
    }
    default:
      return rpcError(id, { code: METHOD_NOT_FOUND, message: `method ${JSON.stringify(method)} is not supported` })
  }
}

/**
 * Serve one MCP HTTP request: POST-only, one JSON-RPC message in, one
 * response out. Notifications answer `202 Accepted` with an empty body.
 */
export async function handleMcpRequest(request: Request, registry: McpRegistry): Promise<Response> {
  if (request.method !== 'POST') {
    return new Response(JSON.stringify({ error: 'the MCP endpoint accepts POST only' }), {
      status: 405,
      headers: { allow: 'POST', 'content-type': 'application/json; charset=utf-8' },
    })
  }
  let message: RpcMessage
  try {
    message = JSON.parse(await request.text()) as RpcMessage
  } catch {
    return rpcError(null, { code: PARSE_ERROR, message: 'the request body is not valid JSON' })
  }
  if (message === null || typeof message !== 'object' || Array.isArray(message)) {
    return rpcError(null, { code: INVALID_REQUEST, message: 'the body must be a single JSON-RPC message' })
  }
  if (typeof message.method !== 'string') {
    return rpcError(message.id, { code: INVALID_REQUEST, message: 'the JSON-RPC message has no method' })
  }
  if (message.id === undefined || message.id === null) {
    return new Response(null, { status: 202, headers: { 'cache-control': 'no-store' } })
  }
  return dispatch(message.id, message, registry, request.signal)
}
