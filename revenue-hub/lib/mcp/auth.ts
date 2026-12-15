import { createHash, timingSafeEqual } from 'crypto'

// The MCP endpoint is called by AI tools, not by a browser, so there is no
// Supabase session cookie to check. Instead it takes one long secret,
// TAGETT_MCP_TOKEN, sent as "Authorization: Bearer <token>".
//
// Both sides are hashed before comparing so the comparison takes the same
// time whatever the lengths, and a wrong guess learns nothing from timing.
export function isAuthorizedMcpRequest(authorization: string | null, token: string | undefined): boolean {
  if (!token || !authorization) return false
  const match = /^Bearer\s+(.+)$/i.exec(authorization.trim())
  if (!match) return false
  const given = createHash('sha256').update(match[1]).digest()
  const expected = createHash('sha256').update(token).digest()
  return timingSafeEqual(given, expected)
}

// Short tokens are easy to guess. Refuse to run with one rather than quietly
// exposing the whole CRM behind a weak secret.
export const MIN_TOKEN_LENGTH = 32

export function mcpTokenProblem(token: string | undefined): string | null {
  if (!token) return 'TAGETT_MCP_TOKEN is not set'
  if (token.length < MIN_TOKEN_LENGTH) return `TAGETT_MCP_TOKEN must be at least ${MIN_TOKEN_LENGTH} characters`
  return null
}
