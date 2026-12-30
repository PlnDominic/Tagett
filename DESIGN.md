# Tagett: design

Written from the code on 24th December 2026.

## Architecture

```
Browser (Next.js 14 PWA, one large client page)
   |-- Supabase Auth (session cookie only)
   |-- /api/* --> middleware (session check) --> route handlers --> Supabase (service role)
                                             --> LLM providers, search and email-finding APIs, SMTP, Web Push
AI tools --> /api/mcp (bearer token)
Vercel cron --> notify, agent run, follow-up, retainer billing, social nudge, weekly report
Render --> scraper/ (FastAPI + Playwright + ScrapeGraphAI), called by Find Email
```

- `revenue-hub/app/page.tsx` holds most of the UI and the agent definitions.
- `revenue-hub/lib/` holds logic that can be unit tested; new logic belongs there, not in the page.
- LLM calls fall back across providers; model names are environment overrides.

## Data model

`deals` (the pipeline, with message and call history as JSON), `clients`, `invoices` and
`invoice_milestones`, `proposals`, `portals`, `retainers`, `social_posts`, `website_projects`,
`case_studies`, `conversations`, `workspace`, `settings`, `agent_runs`, `push_subscriptions`,
`email_log`, `email_optouts`.

Schema lives in two hand-run SQL files: `supabase-schema.sql` and `revenue-hub/supabase-setup.sql`.
Writes to `deals` tolerate a missing column (`lib/supabase.ts`) and log what was dropped.

## Sync

The page keeps deals, invoices and posts in `localStorage` and saves changes to the server after a short
delay. New and deleted deals are written at once, and the bulk deal save only inserts or updates, so an
old tab cannot delete another device's deals.

## UI conventions

- Theme tokens in `app/globals.css` (`--bg`, `--surface`, `--border`, `--text`, `--muted`); light is the default, dark through `data-theme="dark"`.
- Accent is coral red `#E84040` (the constant is still named `GOLD`).
- Fonts: Inter, with Space Grotesk.
- Phone first: separate mobile tabs (Home, Work, Agents, More) and iOS safe areas.

## Decisions to keep

- One shared-link page per audience, read-only, with unguessable ids.
- The service role key stays on the server.
- Sending stays a manual action.

## Open questions

- Split `app/page.tsx` (over 10,000 lines) by view?
- Merge the two SQL files into ordered migrations?
- CI uses Node 20, which Vercel no longer accepts for new deployments. Move to 22 or newer?
