import { describe, expect, it } from 'vitest'
import type { SupabaseClient } from '@supabase/supabase-js'
import { handleMcpMessage, validate, SUPPORTED_PROTOCOL_VERSIONS, type JsonRpcResponse } from '@/lib/mcp/protocol'
import { TAGETT_TOOLS, type McpContext } from '@/lib/mcp/tools'
import { isAuthorizedMcpRequest, mcpTokenProblem } from '@/lib/mcp/auth'

// ─── A fake Supabase client ─────────────────────────────────────────────────
// Records every chained call (from('deals').select('*').eq(...)) and answers
// with whatever the test's responder returns for that table.

type Op = [string, unknown[]]
interface Call { table: string; ops: Op[] }
type Responder = (call: Call) => { data?: unknown; error?: unknown }

function fakeDb(respond: Responder) {
  const calls: Call[] = []
  const sb = {
    from(table: string) {
      const call: Call = { table, ops: [] }
      calls.push(call)
      const builder: unknown = new Proxy({}, {
        get(_t, prop) {
          if (prop === 'then') {
            return (resolve: (v: unknown) => unknown, reject: (e: unknown) => unknown) => {
              try {
                const r = respond(call)
                return Promise.resolve({ data: r.data ?? null, error: r.error ?? null }).then(resolve, reject)
              } catch (e) {
                return Promise.reject(e).then(resolve, reject)
              }
            }
          }
          return (...args: unknown[]) => { call.ops.push([String(prop), args]); return builder }
        },
      })
      return builder
    },
  }
  return { sb: sb as unknown as SupabaseClient, calls }
}

const has = (call: Call, name: string) => call.ops.some(([op]) => op === name)
const argsOf = (call: Call, name: string) => call.ops.find(([op]) => op === name)?.[1]

const NOW = Date.UTC(2026, 11, 15, 12)
const DAY = 86400000

function ctxWith(respond: Responder): { ctx: McpContext; calls: Call[] } {
  const { sb, calls } = fakeDb(respond)
  return { ctx: { sb, now: () => NOW }, calls }
}

async function rpc(ctx: McpContext, method: string, params?: unknown) {
  const reply = await handleMcpMessage({ jsonrpc: '2.0', id: 1, method, params }, TAGETT_TOOLS, ctx)
  return reply as JsonRpcResponse
}

async function call(ctx: McpContext, name: string, args: Record<string, unknown> = {}) {
  const reply = await rpc(ctx, 'tools/call', { name, arguments: args })
  return reply.result as { content: Array<{ text: string }>; structuredContent?: Record<string, unknown>; isError?: boolean }
}

const empty = ctxWith(() => ({ data: [] })).ctx

// ─── Protocol ───────────────────────────────────────────────────────────────

describe('MCP protocol', () => {
  it('agrees the protocol version the client asks for when it is supported', async () => {
    const reply = await rpc(empty, 'initialize', { protocolVersion: '2025-03-26', capabilities: {}, clientInfo: { name: 't', version: '1' } })
    const result = reply.result as Record<string, unknown>
    expect(result.protocolVersion).toBe('2025-03-26')
    expect(result.capabilities).toEqual({ tools: { listChanged: false } })
    expect((result.serverInfo as Record<string, unknown>).name).toBe('tagett')
  })

  it('offers its newest version when the client asks for an unknown one', async () => {
    const reply = await rpc(empty, 'initialize', { protocolVersion: '1999-01-01' })
    expect((reply.result as Record<string, unknown>).protocolVersion).toBe(SUPPORTED_PROTOCOL_VERSIONS[0])
  })

  it('sends nothing back for notifications', async () => {
    const reply = await handleMcpMessage({ jsonrpc: '2.0', method: 'notifications/initialized' }, TAGETT_TOOLS, empty)
    expect(reply).toBeNull()
  })

  it('answers ping', async () => {
    expect((await rpc(empty, 'ping')).result).toEqual({})
  })

  it('rejects unknown methods and malformed messages', async () => {
    expect((await rpc(empty, 'resources/list')).error?.code).toBe(-32601)
    const bad = await handleMcpMessage({ hello: 'world' }, TAGETT_TOOLS, empty) as JsonRpcResponse
    expect(bad.error?.code).toBe(-32600)
  })

  it('handles a batch, leaving out notifications', async () => {
    const reply = await handleMcpMessage(
      [{ jsonrpc: '2.0', method: 'notifications/initialized' }, { jsonrpc: '2.0', id: 7, method: 'ping' }],
      TAGETT_TOOLS,
      empty,
    ) as JsonRpcResponse[]
    expect(reply).toEqual([{ jsonrpc: '2.0', id: 7, result: {} }])
  })

  it('lists every tool with a schema and no handler code', async () => {
    const result = (await rpc(empty, 'tools/list')).result as { tools: Array<Record<string, unknown>> }
    expect(result.tools.map(t => t.name)).toEqual([
      'pipeline_summary', 'list_deals', 'get_deal', 'create_deal', 'update_deal',
      'list_clients', 'create_client', 'update_client', 'list_invoices',
      'get_notes', 'append_note', 'list_social_posts',
    ])
    for (const tool of result.tools) {
      expect(tool.inputSchema).toMatchObject({ type: 'object' })
      expect(tool).not.toHaveProperty('handler')
    }
  })

  it('offers no tool that deletes or sends anything', async () => {
    const result = (await rpc(empty, 'tools/list')).result as { tools: Array<{ name: string }> }
    expect(result.tools.filter(t => /delete|remove|send|whatsapp|email_/i.test(t.name))).toEqual([])
  })

  it('reports an unknown tool as a protocol error', async () => {
    const reply = await rpc(empty, 'tools/call', { name: 'drop_everything', arguments: {} })
    expect(reply.error?.code).toBe(-32602)
  })

  it('reports bad input as a tool error the model can read', async () => {
    const result = await call(empty, 'list_deals', { stage: 'won', surprise: true })
    expect(result.isError).toBe(true)
    expect(result.content[0].text).toContain('arguments.stage must be one of')
    expect(result.content[0].text).toContain('arguments.surprise is not a known field')
  })
})

describe('validate', () => {
  it('checks types, required fields, enums and limits', () => {
    const schema = {
      type: 'object',
      properties: { n: { type: 'integer', minimum: 1 }, s: { type: ['string', 'null'] } },
      required: ['n'],
    }
    expect(validate(schema, { n: 2, s: null })).toEqual([])
    expect(validate(schema, { s: 'x' })).toEqual(['arguments.n is required'])
    expect(validate(schema, { n: 1.5 })).toEqual(['arguments.n must be integer'])
    expect(validate(schema, { n: 0 })).toEqual(['arguments.n must be at least 1'])
    expect(validate(schema, { n: 1, s: 3 })).toEqual(['arguments.s must be string or null'])
  })
})

// ─── Auth ───────────────────────────────────────────────────────────────────

describe('MCP auth', () => {
  const token = 'x'.repeat(40)

  it('accepts only the exact Bearer token', () => {
    expect(isAuthorizedMcpRequest(`Bearer ${token}`, token)).toBe(true)
    expect(isAuthorizedMcpRequest(`bearer ${token}`, token)).toBe(true)
    expect(isAuthorizedMcpRequest(`Bearer ${token}y`, token)).toBe(false)
    expect(isAuthorizedMcpRequest(token, token)).toBe(false)
    expect(isAuthorizedMcpRequest(null, token)).toBe(false)
  })

  it('refuses everything when no token is configured', () => {
    expect(isAuthorizedMcpRequest('Bearer ', undefined)).toBe(false)
    expect(isAuthorizedMcpRequest('Bearer anything', '')).toBe(false)
    expect(mcpTokenProblem(undefined)).toMatch(/not set/)
    expect(mcpTokenProblem('short')).toMatch(/at least 32/)
    expect(mcpTokenProblem(token)).toBeNull()
  })
})

// ─── Deals ──────────────────────────────────────────────────────────────────

describe('pipeline_summary', () => {
  it('totals each stage and counts follow-ups that are due', async () => {
    const { ctx } = ctxWith(() => ({
      data: [
        { stage: 'found', value_ghs: 1000, follow_up_at: NOW - DAY },
        { stage: 'proposal', value_ghs: '4500', follow_up_at: NOW + DAY },
        { stage: 'closed', value_ghs: 6000, follow_up_at: null },
        { stage: 'lost', value_ghs: 2000, follow_up_at: NOW - 2 * DAY },
        { stage: null, value_ghs: null, follow_up_at: null },
      ],
    }))
    const out = (await call(ctx, 'pipeline_summary')).structuredContent!
    expect(out.totalDeals).toBe(5)
    expect(out.openValueGHS).toBe(5500)
    expect(out.closedValueGHS).toBe(6000)
    expect(out.followUpsDue).toBe(2)
    const stages = out.stages as Array<{ stage: string; count: number; valueGHS: number }>
    expect(stages.find(s => s.stage === 'found')).toEqual({ stage: 'found', count: 2, valueGHS: 1000 })
  })
})

describe('list_deals', () => {
  it('filters by stage, name and due follow-ups, newest first', async () => {
    const { ctx, calls } = ctxWith(() => ({
      data: [{ id: '1', name: 'Lavimac Royal Hotel', stage: 'proposal', value_ghs: 4500, created_at: NOW, follow_up_at: NOW - DAY }],
    }))
    const out = (await call(ctx, 'list_deals', { stage: 'proposal', search: 'Lavi%mac', followUpDue: true, limit: 500 }))
    expect(out.isError).toBe(true) // limit above 200 is refused

    const ok = (await call(ctx, 'list_deals', { stage: 'proposal', search: '50%', followUpDue: true, limit: 10 })).structuredContent!
    const q = calls[calls.length - 1]
    expect(q.table).toBe('deals')
    expect(argsOf(q, 'eq')).toEqual(['stage', 'proposal'])
    expect(argsOf(q, 'ilike')).toEqual(['name', '%50%'])
    expect(argsOf(q, 'lte')).toEqual(['follow_up_at', NOW])
    expect(argsOf(q, 'order')).toEqual(['created_at', { ascending: false }])
    expect(argsOf(q, 'limit')).toEqual([10])
    expect(ok.count).toBe(1)
    const deal = (ok.deals as Array<Record<string, unknown>>)[0]
    expect(deal).toMatchObject({ id: '1', valueGHS: 4500, followUpAt: new Date(NOW - DAY).toISOString() })
  })
})

describe('get_deal', () => {
  it('says plainly when the deal does not exist', async () => {
    const { ctx } = ctxWith(() => ({ data: null }))
    const out = await call(ctx, 'get_deal', { id: 'nope' })
    expect(out.isError).toBe(true)
    expect(out.content[0].text).toBe('No deal with id nope')
  })
})

describe('create_deal', () => {
  it('inserts a new found-stage deal with Unix-ms timestamps and never upserts', async () => {
    const stored: Record<string, unknown>[] = []
    const { ctx, calls } = ctxWith(c => {
      if (has(c, 'insert')) { stored.push(...(argsOf(c, 'insert')![0] as Record<string, unknown>[])); return {} }
      return { data: stored[0] ?? null }
    })
    const out = await call(ctx, 'create_deal', { name: '  Yeguaa Hotel ', valueGHS: 3000, followUpAt: '2026-12-20' })
    expect(out.isError).toBeUndefined()
    expect(calls.some(c => has(c, 'upsert'))).toBe(false)
    expect(stored[0]).toMatchObject({
      id: String(NOW), name: 'Yeguaa Hotel', stage: 'found', value_ghs: 3000,
      created_at: NOW, stage_changed_at: NOW, follow_up_at: Date.parse('2026-12-20'),
    })
    expect((out.structuredContent!.deal as Record<string, unknown>).name).toBe('Yeguaa Hotel')
  })

  it('tries the next id when one is already taken', async () => {
    const ids: string[] = []
    const { ctx } = ctxWith(c => {
      if (has(c, 'insert')) {
        const id = (argsOf(c, 'insert')![0] as Array<{ id: string }>)[0].id
        ids.push(id)
        return ids.length === 1 ? { error: { code: '23505', message: 'duplicate key' } } : {}
      }
      return { data: { id: ids[ids.length - 1], name: 'X' } }
    })
    await call(ctx, 'create_deal', { name: 'X' })
    expect(ids).toEqual([String(NOW), String(NOW + 1)])
  })

  it('refuses a follow-up date it cannot read', async () => {
    const out = await call(empty, 'create_deal', { name: 'X', followUpAt: 'next tuesday' })
    expect(out.isError).toBe(true)
    expect(out.content[0].text).toMatch(/ISO 8601/)
  })
})

describe('update_deal', () => {
  const existing = { id: 'd1', name: 'Blubby Kids Academy', stage: 'contacted', value_ghs: 2000 }

  function deals() {
    const updates: Record<string, unknown>[] = []
    const { ctx, calls } = ctxWith(c => {
      if (has(c, 'update')) { updates.push(argsOf(c, 'update')![0] as Record<string, unknown>); return {} }
      return { data: existing }
    })
    return { ctx, calls, updates }
  }

  it('stamps the stage change time only when the stage really changes', async () => {
    const a = deals()
    await call(a.ctx, 'update_deal', { id: 'd1', stage: 'proposal', followUpAt: null, markContacted: true })
    expect(a.updates[0]).toEqual({ stage: 'proposal', follow_up_at: null, last_contacted_at: NOW, stage_changed_at: NOW })
    expect(argsOf(a.calls.find(c => has(c, 'update'))!, 'eq')).toEqual(['id', 'd1'])

    const b = deals()
    await call(b.ctx, 'update_deal', { id: 'd1', stage: 'contacted', valueGHS: 2500 })
    expect(b.updates[0]).toEqual({ stage: 'contacted', value_ghs: 2500 })
  })

  it('keeps going when a column was never created, and says what was not saved', async () => {
    let tries = 0
    const { ctx } = ctxWith(c => {
      if (has(c, 'update')) {
        tries++
        const row = argsOf(c, 'update')![0] as Record<string, unknown>
        if ('follow_up_reason' in row) return { error: { code: 'PGRST204', message: "Could not find the 'follow_up_reason' column of 'deals' in the schema cache" } }
        return {}
      }
      return { data: existing }
    })
    const out = await call(ctx, 'update_deal', { id: 'd1', followUpReason: 'Asked for a quote' , valueGHS: 1 })
    expect(tries).toBe(2)
    expect(out.structuredContent!.notSaved).toEqual(['follow_up_reason'])
  })

  it('refuses an update with nothing to change', async () => {
    const out = await call(deals().ctx, 'update_deal', { id: 'd1' })
    expect(out.isError).toBe(true)
  })
})

// ─── Clients, invoices, notes, posts ────────────────────────────────────────

describe('update_client', () => {
  it('changes only the fields passed and reports a missing client', async () => {
    const { ctx, calls } = ctxWith(() => ({ data: null }))
    const out = await call(ctx, 'update_client', { id: 'c1', phone: '0244000000' })
    const update = argsOf(calls[0], 'update')![0] as Record<string, unknown>
    expect(update).toEqual({ phone: '0244000000', updated_at: new Date(NOW).toISOString() })
    expect(out.content[0].text).toBe('No client with id c1')
  })
})

describe('list_invoices', () => {
  it('works out what is paid and still owed from the milestones', async () => {
    const { ctx } = ctxWith(c => {
      if (c.table === 'invoices') {
        return {
          data: [
            { id: 'i1', client_name: 'Lavimac', total_ghs: 6000, status: 'partial', created_at: NOW },
            { id: 'i2', client_name: 'Read Well', total_ghs: 1500, status: 'paid', created_at: NOW },
          ],
        }
      }
      return {
        data: [
          { invoice_id: 'i1', label: 'Deposit', amount_ghs: 2000, paid_at: NOW - DAY },
          { invoice_id: 'i1', label: 'Balance', amount_ghs: 4000, paid_at: null },
          { invoice_id: 'i2', label: 'Full', amount_ghs: 1500, paid_at: NOW },
        ],
      }
    })
    const out = (await call(ctx, 'list_invoices', { unpaidOnly: true })).structuredContent!
    expect(out.count).toBe(1)
    expect(out.totalOutstandingGHS).toBe(4000)
    expect((out.invoices as Array<Record<string, unknown>>)[0]).toMatchObject({ id: 'i1', paidGHS: 2000, outstandingGHS: 4000 })
  })
})

describe('append_note', () => {
  it('adds a line after the existing notes', async () => {
    let saved: Record<string, unknown> | undefined
    const { ctx } = ctxWith(c => {
      if (has(c, 'upsert')) { saved = argsOf(c, 'upsert')![0] as Record<string, unknown>; return {} }
      return { data: { value: 'Call Godson\n' } }
    })
    const out = (await call(ctx, 'append_note', { text: 'Send Yeguaa quote' })).structuredContent!
    expect(out.notes).toBe('Call Godson\nSend Yeguaa quote')
    expect(saved).toMatchObject({ key: 'pinned_notes', value: 'Call Godson\nSend Yeguaa quote' })
  })
})

describe('list_social_posts', () => {
  it('filters by status', async () => {
    const { ctx, calls } = ctxWith(() => ({ data: [{ id: 'p1', content: 'Hi', platforms: ['twitter'], status: 'draft', created_at: NOW }] }))
    const out = (await call(ctx, 'list_social_posts', { status: 'draft' })).structuredContent!
    expect(argsOf(calls[0], 'eq')).toEqual(['status', 'draft'])
    expect(out.count).toBe(1)
  })
})
