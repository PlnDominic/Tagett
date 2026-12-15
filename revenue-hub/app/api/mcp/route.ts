import { NextRequest, NextResponse } from 'next/server'
import { getSupabase } from '@/lib/supabase'
import { isAuthorizedMcpRequest, mcpTokenProblem } from '@/lib/mcp/auth'
import { handleMcpMessage, PARSE_ERROR } from '@/lib/mcp/protocol'
import { TAGETT_TOOLS } from '@/lib/mcp/tools'

// Tagett's MCP server (Model Context Protocol), so AI tools such as Claude
// Code can read and update the CRM. Streamable HTTP transport, stateless:
// each POST carries one JSON-RPC message and gets one JSON reply.
//
// This route does its own auth (the middleware lets /api/mcp through): a
// Bearer token that must match TAGETT_MCP_TOKEN. With no token configured it
// refuses every request, so it can never be open by accident.

export const dynamic = 'force-dynamic'
export const fetchCache = 'force-no-store'
export const runtime = 'nodejs'

function unauthorized() {
  return NextResponse.json(
    { error: 'Unauthorized' },
    { status: 401, headers: { 'WWW-Authenticate': 'Bearer realm="tagett-mcp"' } },
  )
}

export async function POST(req: NextRequest) {
  const token = process.env.TAGETT_MCP_TOKEN
  const problem = mcpTokenProblem(token)
  if (problem) {
    console.error('[mcp]', problem)
    return NextResponse.json({ error: 'MCP server not configured' }, { status: 503 })
  }
  if (!isAuthorizedMcpRequest(req.headers.get('authorization'), token)) return unauthorized()

  let body: unknown
  try {
    body = await req.json()
  } catch {
    return NextResponse.json({ jsonrpc: '2.0', id: null, error: { code: PARSE_ERROR, message: 'Body is not valid JSON' } }, { status: 400 })
  }

  const reply = await handleMcpMessage(body, TAGETT_TOOLS, { sb: getSupabase(), now: () => Date.now() })
  if (reply === null) return new NextResponse(null, { status: 202 })
  return NextResponse.json(reply)
}

// Stateless server: there is no server-to-client event stream to open and no
// session to end. The spec asks for 405 in that case.
function methodNotAllowed() {
  return new NextResponse(null, { status: 405, headers: { Allow: 'POST' } })
}

export const GET = methodNotAllowed
export const DELETE = methodNotAllowed
