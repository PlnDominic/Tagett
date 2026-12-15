// A small, dependency-free MCP (Model Context Protocol) server core.
//
// Tagett only needs tools, and only over Streamable HTTP in stateless mode
// (every POST carries one JSON-RPC message and gets one JSON reply), so the
// whole protocol fits here: initialize, ping, tools/list and tools/call.
// Keeping it in-house means no new npm dependency and nothing long-running
// on Vercel: each request is a plain function call.

export const SERVER_INFO = { name: 'tagett', title: 'Tagett CRM', version: '0.1.0' }

// Newest first. A client asking for one of these gets it back; anything else
// gets our newest, and the client decides whether it can work with that.
export const SUPPORTED_PROTOCOL_VERSIONS = ['2025-11-25', '2025-06-18', '2025-03-26', '2024-11-05']

const INSTRUCTIONS =
  'Tagett is the Ecstasy Technologies sales CRM. Deals move through the stages ' +
  'found, contacted, interested, proposal, negotiating, closed and lost. Amounts are in GHS. ' +
  'Dates are ISO 8601 strings. Start with pipeline_summary for an overview.'

export type JsonSchema = {
  type?: string | string[]
  description?: string
  properties?: Record<string, JsonSchema>
  required?: string[]
  enum?: unknown[]
  minimum?: number
  maximum?: number
  maxLength?: number
  minLength?: number
  items?: JsonSchema
  additionalProperties?: boolean
}

export interface ToolAnnotations {
  title?: string
  readOnlyHint?: boolean
  destructiveHint?: boolean
  idempotentHint?: boolean
  openWorldHint?: boolean
}

export interface McpTool<Ctx> {
  name: string
  title?: string
  description: string
  inputSchema: JsonSchema
  annotations?: ToolAnnotations
  // Returns a plain object; it is sent back both as JSON text and as
  // structuredContent.
  handler: (args: Record<string, unknown>, ctx: Ctx) => Promise<Record<string, unknown>>
}

export class ToolError extends Error {}

type JsonRpcId = string | number | null

export interface JsonRpcResponse {
  jsonrpc: '2.0'
  id: JsonRpcId
  result?: unknown
  error?: { code: number; message: string; data?: unknown }
}

export const PARSE_ERROR = -32700
export const INVALID_REQUEST = -32600
export const METHOD_NOT_FOUND = -32601
export const INVALID_PARAMS = -32602

function rpcError(id: JsonRpcId, code: number, message: string): JsonRpcResponse {
  return { jsonrpc: '2.0', id, error: { code, message } }
}

function isObject(v: unknown): v is Record<string, unknown> {
  return typeof v === 'object' && v !== null && !Array.isArray(v)
}

function typeOf(v: unknown): string {
  if (v === null) return 'null'
  if (Array.isArray(v)) return 'array'
  if (typeof v === 'number') return Number.isInteger(v) ? 'integer' : 'number'
  return typeof v
}

function matchesType(v: unknown, type: string): boolean {
  const actual = typeOf(v)
  return actual === type || (type === 'number' && actual === 'integer')
}

// Checks the subset of JSON Schema the Tagett tools use. Returns a list of
// problems, empty when the value is fine.
export function validate(schema: JsonSchema, value: unknown, path = 'arguments'): string[] {
  if (schema.type) {
    const types = Array.isArray(schema.type) ? schema.type : [schema.type]
    if (!types.some(t => matchesType(value, t))) {
      return [`${path} must be ${types.join(' or ')}`]
    }
  }
  if (value === null) return []
  const problems: string[] = []
  if (schema.enum && !schema.enum.includes(value)) {
    problems.push(`${path} must be one of: ${schema.enum.join(', ')}`)
  }
  if (typeof value === 'number') {
    if (schema.minimum !== undefined && value < schema.minimum) problems.push(`${path} must be at least ${schema.minimum}`)
    if (schema.maximum !== undefined && value > schema.maximum) problems.push(`${path} must be at most ${schema.maximum}`)
  }
  if (typeof value === 'string') {
    if (schema.minLength !== undefined && value.length < schema.minLength) problems.push(`${path} must not be empty`)
    if (schema.maxLength !== undefined && value.length > schema.maxLength) problems.push(`${path} is longer than ${schema.maxLength} characters`)
  }
  if (Array.isArray(value) && schema.items) {
    value.forEach((item, i) => problems.push(...validate(schema.items as JsonSchema, item, `${path}[${i}]`)))
  }
  if (isObject(value) && schema.properties) {
    for (const key of schema.required ?? []) {
      if (value[key] === undefined) problems.push(`${path}.${key} is required`)
    }
    for (const [key, v] of Object.entries(value)) {
      const prop = schema.properties[key]
      if (!prop) {
        if (schema.additionalProperties === false) problems.push(`${path}.${key} is not a known field`)
        continue
      }
      if (v !== undefined) problems.push(...validate(prop, v, `${path}.${key}`))
    }
  }
  return problems
}

function toolResult(data: Record<string, unknown>) {
  return {
    content: [{ type: 'text', text: JSON.stringify(data, null, 2) }],
    structuredContent: data,
  }
}

function toolFailure(message: string) {
  return { content: [{ type: 'text', text: message }], isError: true }
}

async function callTool<Ctx>(tools: McpTool<Ctx>[], params: unknown, ctx: Ctx, id: JsonRpcId): Promise<JsonRpcResponse> {
  if (!isObject(params) || typeof params.name !== 'string') {
    return rpcError(id, INVALID_PARAMS, 'tools/call needs a tool name')
  }
  const tool = tools.find(t => t.name === params.name)
  if (!tool) return rpcError(id, INVALID_PARAMS, `Unknown tool: ${params.name}`)

  const args = params.arguments === undefined ? {} : params.arguments
  if (!isObject(args)) return { jsonrpc: '2.0', id, result: toolFailure('arguments must be an object') }

  // Bad input is reported as a tool error rather than a protocol error, so the
  // model sees what was wrong and can try again.
  const problems = validate(tool.inputSchema, args)
  if (problems.length > 0) return { jsonrpc: '2.0', id, result: toolFailure(`Invalid input: ${problems.join('; ')}`) }

  try {
    return { jsonrpc: '2.0', id, result: toolResult(await tool.handler(args, ctx)) }
  } catch (err) {
    const message = err instanceof ToolError
      ? err.message
      : `Tool failed: ${err instanceof Error ? err.message : String(err)}`
    if (!(err instanceof ToolError)) console.error(`[mcp ${tool.name}]`, err)
    return { jsonrpc: '2.0', id, result: toolFailure(message) }
  }
}

async function handleOne<Ctx>(msg: unknown, tools: McpTool<Ctx>[], ctx: Ctx): Promise<JsonRpcResponse | null> {
  if (!isObject(msg) || msg.jsonrpc !== '2.0') return rpcError(null, INVALID_REQUEST, 'Not a JSON-RPC 2.0 message')

  // A reply (from a client answering a server request) or a notification:
  // nothing to send back. Tagett never sends requests to the client.
  if (typeof msg.method !== 'string') return null
  const isNotification = !('id' in msg)
  if (isNotification) return null

  const id = msg.id as JsonRpcId
  if (id !== null && typeof id !== 'string' && typeof id !== 'number') {
    return rpcError(null, INVALID_REQUEST, 'id must be a string or number')
  }

  switch (msg.method) {
    case 'initialize': {
      const params = isObject(msg.params) ? msg.params : {}
      const requested = typeof params.protocolVersion === 'string' ? params.protocolVersion : ''
      const protocolVersion = SUPPORTED_PROTOCOL_VERSIONS.includes(requested) ? requested : SUPPORTED_PROTOCOL_VERSIONS[0]
      return {
        jsonrpc: '2.0',
        id,
        result: {
          protocolVersion,
          capabilities: { tools: { listChanged: false } },
          serverInfo: SERVER_INFO,
          instructions: INSTRUCTIONS,
        },
      }
    }
    case 'ping':
      return { jsonrpc: '2.0', id, result: {} }
    case 'tools/list':
      return {
        jsonrpc: '2.0',
        id,
        result: {
          tools: tools.map(t => ({
            name: t.name,
            ...(t.title ? { title: t.title } : {}),
            description: t.description,
            inputSchema: t.inputSchema,
            ...(t.annotations ? { annotations: t.annotations } : {}),
          })),
        },
      }
    case 'tools/call':
      return callTool(tools, msg.params, ctx, id)
    default:
      return rpcError(id, METHOD_NOT_FOUND, `Method not found: ${msg.method}`)
  }
}

// Handles one JSON-RPC message, or a batch (older clients may send arrays).
// Returns null when nothing needs to be sent back (notifications only).
export async function handleMcpMessage<Ctx>(
  body: unknown,
  tools: McpTool<Ctx>[],
  ctx: Ctx,
): Promise<JsonRpcResponse | JsonRpcResponse[] | null> {
  if (Array.isArray(body)) {
    if (body.length === 0) return rpcError(null, INVALID_REQUEST, 'Empty batch')
    const replies = (await Promise.all(body.map(m => handleOne(m, tools, ctx)))).filter(
      (r): r is JsonRpcResponse => r !== null,
    )
    return replies.length > 0 ? replies : null
  }
  return handleOne(body, tools, ctx)
}
