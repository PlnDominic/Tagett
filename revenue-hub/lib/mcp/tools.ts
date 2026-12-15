import type { SupabaseClient } from '@supabase/supabase-js'
import { describeDbError, writeToleratingSchemaDrift } from '../supabase'
import { STAGES } from '../types'
import { ToolError, type JsonSchema, type McpTool } from './protocol'

// The tools Tagett offers over MCP. Each one works on single rows, never on
// the full-array sync routes the app uses (PUT /api/invoices and
// PUT /api/social-posts delete every row missing from the list they are
// sent, which would be disastrous from an outside caller).
//
// Deliberately left out: deleting anything, and sending email, WhatsApp or
// DMs, because those reach real clients and cannot be taken back.

export interface McpContext {
  sb: SupabaseClient
  now: () => number
}

type Row = Record<string, unknown>

const INVOICE_STATUSES = ['draft', 'sent', 'partial', 'paid']
const POST_STATUSES = ['draft', 'scheduled', 'posted']
const NOTES_KEY = 'pinned_notes'
const MAX_ROWS = 200

// ─── Helpers ────────────────────────────────────────────────────────────────

function iso(ms: unknown): string | undefined {
  if (ms === null || ms === undefined || ms === '') return undefined
  const n = Number(ms)
  return Number.isFinite(n) ? new Date(n).toISOString() : undefined
}

// Accepts an ISO 8601 date or date-time ("2026-12-20" or
// "2026-12-20T09:00:00Z") and returns Unix milliseconds, the format the
// deals table uses.
export function parseDate(value: unknown, field: string): number {
  const ms = typeof value === 'string' ? Date.parse(value) : NaN
  if (!Number.isFinite(ms)) throw new ToolError(`${field} must be an ISO 8601 date, such as 2026-12-20 or 2026-12-20T09:00:00Z`)
  return ms
}

// Strip PostgREST wildcard characters so a search for "50%" can't turn into
// "match everything".
function likePattern(search: string): string {
  return `%${search.replace(/[%_\\]/g, ' ').trim()}%`
}

function limitOf(args: Row, fallback = 50): number {
  return typeof args.limit === 'number' ? Math.min(Math.max(Math.trunc(args.limit), 1), MAX_ROWS) : fallback
}

function fail(action: string, error: unknown): never {
  throw new Error(`${action}: ${describeDbError(error)}`)
}

function money(n: unknown): number {
  const v = Number(n)
  return Number.isFinite(v) ? v : 0
}

function dealSummary(r: Row) {
  return {
    id: r.id as string,
    name: r.name as string,
    industry: (r.industry as string | null) ?? 'Unknown',
    stage: (r.stage as string | null) ?? 'found',
    valueGHS: money(r.value_ghs),
    contactName: (r.contact_name as string | null) ?? undefined,
    phone: (r.phone as string | null) ?? undefined,
    email: (r.email as string | null) ?? undefined,
    country: (r.country as string | null) ?? undefined,
    followUpAt: iso(r.follow_up_at),
    followUpReason: (r.follow_up_reason as string | null) ?? undefined,
    lastContactedAt: iso(r.last_contacted_at),
    stageChangedAt: iso(r.stage_changed_at),
    createdAt: iso(r.created_at),
  }
}

function dealDetail(r: Row) {
  return {
    ...dealSummary(r),
    sourceUrl: (r.source_url as string | null) ?? undefined,
    socials: r.socials ?? undefined,
    repliedAt: iso(r.replied_at),
    websiteCheck: (r.website_check as string | null) ?? undefined,
    websiteCheckUrl: (r.website_check_url as string | null) ?? undefined,
    siteIssue: (r.site_issue as string | null) ?? undefined,
    whatsappHistory: r.whatsapp_history ?? [],
    emailHistory: r.email_history ?? [],
    dmHistory: r.dm_history ?? [],
    callLog: r.call_log ?? [],
  }
}

async function findDeal(ctx: McpContext, id: string): Promise<Row> {
  const { data, error } = await ctx.sb.from('deals').select('*').eq('id', id).maybeSingle()
  if (error) fail('Could not read the deal', error)
  if (!data) throw new ToolError(`No deal with id ${id}`)
  return data as Row
}

// Fields a deal can be created or updated with, shared by both tools.
const DEAL_FIELDS: Record<string, JsonSchema> = {
  industry: { type: 'string', maxLength: 100, description: 'Industry, for example Hotel or Real estate' },
  stage: { type: 'string', enum: STAGES, description: 'Pipeline stage' },
  valueGHS: { type: 'number', minimum: 0, description: 'Expected deal value in GHS' },
  contactName: { type: ['string', 'null'], maxLength: 200, description: 'Name of the person to speak to' },
  phone: { type: ['string', 'null'], maxLength: 50 },
  email: { type: ['string', 'null'], maxLength: 320 },
  country: { type: ['string', 'null'], maxLength: 100 },
  followUpAt: { type: ['string', 'null'], description: 'When to follow up, ISO 8601. null clears it.' },
  followUpReason: { type: ['string', 'null'], maxLength: 500, description: 'Why the follow-up is due' },
}

// Map tool arguments onto deals columns. Only fields that were actually
// passed are included, so an update never blanks a column by accident.
function dealColumns(args: Row): Row {
  const cols: Row = {}
  if (args.industry !== undefined) cols.industry = args.industry
  if (args.stage !== undefined) cols.stage = args.stage
  if (args.valueGHS !== undefined) cols.value_ghs = args.valueGHS
  if (args.contactName !== undefined) cols.contact_name = args.contactName
  if (args.phone !== undefined) cols.phone = args.phone
  if (args.email !== undefined) cols.email = args.email
  if (args.country !== undefined) cols.country = args.country
  if (args.followUpAt !== undefined) {
    cols.follow_up_at = args.followUpAt === null ? null : parseDate(args.followUpAt, 'followUpAt')
  }
  if (args.followUpReason !== undefined) cols.follow_up_reason = args.followUpReason
  return cols
}

function reportDropped(tool: string, dropped: string[]) {
  if (dropped.length > 0) console.warn(`[mcp ${tool}] columns missing from deals, not saved: ${dropped.join(', ')}`)
}

// ─── Deals ──────────────────────────────────────────────────────────────────

const pipelineSummary: McpTool<McpContext> = {
  name: 'pipeline_summary',
  title: 'Pipeline summary',
  description: 'Count and total GHS value of deals in each pipeline stage, open versus closed value, and how many follow-ups are due now.',
  inputSchema: { type: 'object', properties: {}, additionalProperties: false },
  annotations: { readOnlyHint: true, openWorldHint: false },
  async handler(_args, ctx) {
    const { data, error } = await ctx.sb.from('deals').select('stage, value_ghs, follow_up_at')
    if (error) fail('Could not read deals', error)
    const rows = (data ?? []) as Row[]
    const now = ctx.now()
    const stages = STAGES.map(stage => {
      const inStage = rows.filter(r => ((r.stage as string | null) ?? 'found') === stage)
      return { stage, count: inStage.length, valueGHS: inStage.reduce((s, r) => s + money(r.value_ghs), 0) }
    })
    const valueOf = (names: string[]) => stages.filter(s => names.includes(s.stage)).reduce((s, x) => s + x.valueGHS, 0)
    return {
      totalDeals: rows.length,
      stages,
      openValueGHS: valueOf(STAGES.filter(s => s !== 'closed' && s !== 'lost')),
      closedValueGHS: valueOf(['closed']),
      followUpsDue: rows.filter(r => r.follow_up_at != null && Number(r.follow_up_at) <= now).length,
    }
  },
}

const listDeals: McpTool<McpContext> = {
  name: 'list_deals',
  title: 'List deals',
  description: 'List deals, newest first. Filter by stage, by a word in the business name, or to follow-ups that are due now.',
  inputSchema: {
    type: 'object',
    properties: {
      stage: { type: 'string', enum: STAGES },
      search: { type: 'string', maxLength: 100, description: 'Part of the business name' },
      followUpDue: { type: 'boolean', description: 'Only deals whose follow-up time has passed' },
      limit: { type: 'integer', minimum: 1, maximum: MAX_ROWS, description: 'Default 50' },
    },
    additionalProperties: false,
  },
  annotations: { readOnlyHint: true, openWorldHint: false },
  async handler(args, ctx) {
    let q = ctx.sb.from('deals').select('*')
    if (typeof args.stage === 'string') q = q.eq('stage', args.stage)
    if (typeof args.search === 'string' && args.search.trim()) q = q.ilike('name', likePattern(args.search))
    if (args.followUpDue === true) q = q.not('follow_up_at', 'is', null).lte('follow_up_at', ctx.now())
    const { data, error } = await q.order('created_at', { ascending: false }).limit(limitOf(args))
    if (error) fail('Could not read deals', error)
    const deals = ((data ?? []) as Row[]).map(dealSummary)
    return { count: deals.length, deals }
  },
}

const getDeal: McpTool<McpContext> = {
  name: 'get_deal',
  title: 'Get a deal',
  description: 'Everything about one deal, including its WhatsApp, email and DM history and call log.',
  inputSchema: {
    type: 'object',
    properties: { id: { type: 'string', minLength: 1 } },
    required: ['id'],
    additionalProperties: false,
  },
  annotations: { readOnlyHint: true, openWorldHint: false },
  async handler(args, ctx) {
    return { deal: dealDetail(await findDeal(ctx, args.id as string)) }
  },
}

const createDeal: McpTool<McpContext> = {
  name: 'create_deal',
  title: 'Create a deal',
  description: 'Add a new deal to the pipeline. It starts in the found stage unless a stage is given.',
  inputSchema: {
    type: 'object',
    properties: {
      name: { type: 'string', minLength: 1, maxLength: 200, description: 'Business name' },
      ...DEAL_FIELDS,
      sourceUrl: { type: 'string', maxLength: 2000, description: 'Where the lead was found' },
    },
    required: ['name'],
    additionalProperties: false,
  },
  annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: false },
  async handler(args, ctx) {
    const now = ctx.now()
    const row: Row = {
      industry: 'Unknown',
      stage: 'found',
      value_ghs: 0,
      ...dealColumns(args),
      name: (args.name as string).trim(),
      source_url: args.sourceUrl ?? null,
      created_at: now,
      stage_changed_at: now,
      whatsapp_history: [],
    }
    // The app keys deals by a Unix-ms string. Insert (never upsert) so an id
    // that happens to collide is retried instead of overwriting a deal.
    for (let attempt = 0; attempt < 5; attempt++) {
      const id = String(now + attempt)
      const { error, dropped } = await writeToleratingSchemaDrift([{ ...row, id }], rows => ctx.sb.from('deals').insert(rows))
      if (!error) {
        reportDropped('create_deal', dropped)
        return { deal: dealDetail(await findDeal(ctx, id)) }
      }
      if (error.code !== '23505') fail('Could not create the deal', error)
    }
    throw new Error('Could not create the deal: no free id')
  },
}

const updateDeal: McpTool<McpContext> = {
  name: 'update_deal',
  title: 'Update a deal',
  description: 'Change a deal: move its stage, set its value or contact details, set or clear its follow-up, or mark that it was just contacted. Only the fields you pass are changed.',
  inputSchema: {
    type: 'object',
    properties: {
      id: { type: 'string', minLength: 1 },
      name: { type: 'string', minLength: 1, maxLength: 200 },
      ...DEAL_FIELDS,
      markContacted: { type: 'boolean', description: 'Set last contacted to now' },
    },
    required: ['id'],
    additionalProperties: false,
  },
  annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: false },
  async handler(args, ctx) {
    const id = args.id as string
    const existing = await findDeal(ctx, id)
    const now = ctx.now()
    const cols = dealColumns(args)
    if (typeof args.name === 'string') cols.name = args.name.trim()
    if (args.markContacted === true) cols.last_contacted_at = now
    if (Object.keys(cols).length === 0) throw new ToolError('Nothing to change: pass at least one field besides id')
    if (cols.stage !== undefined && cols.stage !== existing.stage) cols.stage_changed_at = now

    const { error, dropped } = await writeToleratingSchemaDrift([cols], rows => ctx.sb.from('deals').update(rows[0]).eq('id', id))
    if (error) fail('Could not update the deal', error)
    reportDropped('update_deal', dropped)
    return {
      deal: dealDetail(await findDeal(ctx, id)),
      ...(dropped.length > 0 ? { notSaved: dropped } : {}),
    }
  },
}

// ─── Clients ────────────────────────────────────────────────────────────────

const CLIENT_FIELDS: Record<string, JsonSchema> = {
  phone: { type: ['string', 'null'], maxLength: 50 },
  whatsapp: { type: ['string', 'null'], maxLength: 50 },
  email: { type: ['string', 'null'], maxLength: 320 },
  website: { type: ['string', 'null'], maxLength: 2000 },
  industry: { type: ['string', 'null'], maxLength: 100 },
  notes: { type: ['string', 'null'], maxLength: 5000 },
}

function clientColumns(args: Row): Row {
  const cols: Row = {}
  for (const key of Object.keys(CLIENT_FIELDS)) if (args[key] !== undefined) cols[key] = args[key]
  return cols
}

const listClients: McpTool<McpContext> = {
  name: 'list_clients',
  title: 'List clients',
  description: 'List clients and contacts, newest first, optionally matching part of a name.',
  inputSchema: {
    type: 'object',
    properties: {
      search: { type: 'string', maxLength: 100 },
      limit: { type: 'integer', minimum: 1, maximum: MAX_ROWS, description: 'Default 50' },
    },
    additionalProperties: false,
  },
  annotations: { readOnlyHint: true, openWorldHint: false },
  async handler(args, ctx) {
    let q = ctx.sb.from('clients').select('*')
    if (typeof args.search === 'string' && args.search.trim()) q = q.ilike('name', likePattern(args.search))
    const { data, error } = await q.order('created_at', { ascending: false }).limit(limitOf(args))
    if (error) fail('Could not read clients', error)
    const clients = (data ?? []) as Row[]
    return { count: clients.length, clients }
  },
}

const createClient: McpTool<McpContext> = {
  name: 'create_client',
  title: 'Create a client',
  description: 'Add a client or contact.',
  inputSchema: {
    type: 'object',
    properties: { name: { type: 'string', minLength: 1, maxLength: 200 }, ...CLIENT_FIELDS },
    required: ['name'],
    additionalProperties: false,
  },
  annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: false },
  async handler(args, ctx) {
    const { data, error } = await ctx.sb
      .from('clients')
      .insert({ ...clientColumns(args), name: (args.name as string).trim() })
      .select()
      .single()
    if (error) fail('Could not create the client', error)
    return { client: data as Row }
  },
}

const updateClient: McpTool<McpContext> = {
  name: 'update_client',
  title: 'Update a client',
  description: 'Change a client\'s details. Only the fields you pass are changed.',
  inputSchema: {
    type: 'object',
    properties: { id: { type: 'string', minLength: 1 }, name: { type: 'string', minLength: 1, maxLength: 200 }, ...CLIENT_FIELDS },
    required: ['id'],
    additionalProperties: false,
  },
  annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: false },
  async handler(args, ctx) {
    const cols = clientColumns(args)
    if (typeof args.name === 'string') cols.name = args.name.trim()
    if (Object.keys(cols).length === 0) throw new ToolError('Nothing to change: pass at least one field besides id')
    const { data, error } = await ctx.sb
      .from('clients')
      .update({ ...cols, updated_at: new Date(ctx.now()).toISOString() })
      .eq('id', args.id as string)
      .select()
      .maybeSingle()
    if (error) fail('Could not update the client', error)
    if (!data) throw new ToolError(`No client with id ${args.id}`)
    return { client: data as Row }
  },
}

// ─── Invoices ───────────────────────────────────────────────────────────────

const listInvoices: McpTool<McpContext> = {
  name: 'list_invoices',
  title: 'List invoices',
  description: 'List invoices, newest first, with how much of each is paid and still owed in GHS, and the total still owed.',
  inputSchema: {
    type: 'object',
    properties: {
      status: { type: 'string', enum: INVOICE_STATUSES },
      unpaidOnly: { type: 'boolean', description: 'Only invoices with money still owed' },
      limit: { type: 'integer', minimum: 1, maximum: MAX_ROWS, description: 'Default 50' },
    },
    additionalProperties: false,
  },
  annotations: { readOnlyHint: true, openWorldHint: false },
  async handler(args, ctx) {
    let q = ctx.sb.from('invoices').select('*')
    if (typeof args.status === 'string') q = q.eq('status', args.status)
    const { data, error } = await q.order('created_at', { ascending: false }).limit(limitOf(args))
    if (error) fail('Could not read invoices', error)
    const rows = (data ?? []) as Row[]

    let milestones: Row[] = []
    if (rows.length > 0) {
      const res = await ctx.sb.from('invoice_milestones').select('*').in('invoice_id', rows.map(r => r.id as string))
      if (res.error) fail('Could not read invoice milestones', res.error)
      milestones = (res.data ?? []) as Row[]
    }

    let invoices = rows.map(r => {
      const own = milestones.filter(m => m.invoice_id === r.id)
      const totalGHS = money(r.total_ghs)
      const paidGHS = own.filter(m => m.paid_at != null).reduce((s, m) => s + money(m.amount_ghs), 0)
      return {
        id: r.id as string,
        clientName: r.client_name as string,
        description: (r.description as string | null) ?? '',
        dealId: (r.deal_id as string | null) ?? undefined,
        status: r.status as string,
        totalGHS,
        paidGHS,
        outstandingGHS: r.status === 'paid' ? 0 : Math.max(totalGHS - paidGHS, 0),
        createdAt: iso(r.created_at),
        dueAt: iso(r.due_at),
        sentAt: iso(r.sent_at),
        milestones: own.map(m => ({
          label: m.label as string,
          amountGHS: money(m.amount_ghs),
          paidAt: iso(m.paid_at),
          paymentMethod: (m.payment_method as string | null) ?? undefined,
        })),
      }
    })
    if (args.unpaidOnly === true) invoices = invoices.filter(i => i.outstandingGHS > 0)
    return {
      count: invoices.length,
      totalOutstandingGHS: invoices.reduce((s, i) => s + i.outstandingGHS, 0),
      invoices,
    }
  },
}

// ─── Notes ──────────────────────────────────────────────────────────────────

async function readNotes(ctx: McpContext): Promise<string> {
  const { data, error } = await ctx.sb.from('settings').select('value').eq('key', NOTES_KEY).maybeSingle()
  if (error) fail('Could not read notes', error)
  return ((data as Row | null)?.value as string | null) ?? ''
}

const getNotes: McpTool<McpContext> = {
  name: 'get_notes',
  title: 'Read pinned notes',
  description: 'Read the pinned notes from the Tagett dashboard.',
  inputSchema: { type: 'object', properties: {}, additionalProperties: false },
  annotations: { readOnlyHint: true, openWorldHint: false },
  async handler(_args, ctx) {
    return { notes: await readNotes(ctx) }
  },
}

const appendNote: McpTool<McpContext> = {
  name: 'append_note',
  title: 'Add to pinned notes',
  description: 'Add a line to the end of the pinned notes. Existing notes are kept.',
  inputSchema: {
    type: 'object',
    properties: { text: { type: 'string', minLength: 1, maxLength: 5000 } },
    required: ['text'],
    additionalProperties: false,
  },
  annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: false },
  async handler(args, ctx) {
    const current = await readNotes(ctx)
    const text = (args.text as string).trim()
    const notes = current.trim() ? `${current.replace(/\s+$/, '')}\n${text}` : text
    const { error } = await ctx.sb
      .from('settings')
      .upsert({ key: NOTES_KEY, value: notes, updated_at: new Date(ctx.now()).toISOString() }, { onConflict: 'key' })
    if (error) fail('Could not save notes', error)
    return { notes }
  },
}

// ─── Social posts ───────────────────────────────────────────────────────────

const listSocialPosts: McpTool<McpContext> = {
  name: 'list_social_posts',
  title: 'List social posts',
  description: 'List social media posts, newest first, optionally by status.',
  inputSchema: {
    type: 'object',
    properties: {
      status: { type: 'string', enum: POST_STATUSES },
      limit: { type: 'integer', minimum: 1, maximum: MAX_ROWS, description: 'Default 50' },
    },
    additionalProperties: false,
  },
  annotations: { readOnlyHint: true, openWorldHint: false },
  async handler(args, ctx) {
    let q = ctx.sb.from('social_posts').select('*')
    if (typeof args.status === 'string') q = q.eq('status', args.status)
    const { data, error } = await q.order('created_at', { ascending: false }).limit(limitOf(args))
    if (error) fail('Could not read social posts', error)
    const posts = ((data ?? []) as Row[]).map(r => ({
      id: r.id as string,
      content: r.content as string,
      platforms: (r.platforms as string[] | null) ?? [],
      status: r.status as string,
      category: (r.category as string | null) ?? undefined,
      scheduledFor: iso(r.scheduled_for),
      postedAt: iso(r.posted_at),
      createdAt: iso(r.created_at),
    }))
    return { count: posts.length, posts }
  },
}

export const TAGETT_TOOLS: McpTool<McpContext>[] = [
  pipelineSummary,
  listDeals,
  getDeal,
  createDeal,
  updateDeal,
  listClients,
  createClient,
  updateClient,
  listInvoices,
  getNotes,
  appendNote,
  listSocialPosts,
]
