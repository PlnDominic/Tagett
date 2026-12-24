---
name: verify
description: Start Tagett and check a change end to end. Use before saying work is done, and when asked to run, test or verify the app.
---

# Verify Tagett

The app is in `revenue-hub/` (Next.js 14, TypeScript, Supabase). `scraper/` is a small Python service.
CI (`.github/workflows/ci.yml`) uses Node 20.

## 1. Install and configure

```bash
cd revenue-hub
npm ci
```

Put variables in `revenue-hub/.env.local` by hand. Never print or commit values.
**Use a separate Supabase project.** The app writes to whatever database it is pointed at.

| Names | Needed for |
| --- | --- |
| `NEXT_PUBLIC_SUPABASE_URL`, `NEXT_PUBLIC_SUPABASE_ANON_KEY` | sign-in |
| `SUPABASE_URL`, `SUPABASE_SERVICE_ROLE_KEY` | every data route |
| `ALLOWED_EMAILS` | who may sign in |
| `CRON_SECRET` | scheduled jobs in `vercel.json` |
| `TAGETT_MCP_TOKEN` | `/api/mcp` (see `revenue-hub/MCP.md`) |
| `GROQ_API_KEY`, `GEMINI_API_KEY`, `MISTRAL_API_KEY`, `CEREBRAS_API_KEY` | agents (at least one) |
| `SERPAPI_KEY`, `APIFY_TOKEN`, `HUNTER_API_KEY`, `SNOV_CLIENT_ID`, `SNOV_CLIENT_SECRET`, `TOMBA_KEY`, `TOMBA_SECRET`, `GEONAMES_USERNAME`, `PAGESPEED_API_KEY` | lead finding and website checks |
| `SCRAPEGRAPH_URL`, `SCRAPEGRAPH_SECRET` | the website scraper |
| `OUTREACH_SMTP_HOST`, `OUTREACH_SMTP_USER`, `OUTREACH_SMTP_PASS` (also `OUTREACH_FROM`, `OUTREACH_DAILY_LIMIT`) | outreach email |
| `EMAIL_HOST`, `EMAIL_PORT`, `EMAIL_USER`, `EMAIL_PASS`, `EMAIL_TO` | reports to the owner |
| `VAPID_PUBLIC_KEY`, `VAPID_PRIVATE_KEY`, `VAPID_SUBJECT`, `NEXT_PUBLIC_VAPID_PUBLIC_KEY` | push notifications |
| `BUFFER_ACCESS_TOKEN`, `GITHUB_WEBSITE_TOKEN`, `GITHUB_WEBSITE_REPO` | social posting, portfolio publishing |
| `ELEVENLABS_API_KEY`, `ELEVENLABS_AGENT_ID`, `ELEVENLABS_FROM_NUMBER` | AI phone calls |

**While testing, leave the outreach, Buffer, GitHub website and ElevenLabs variables empty.** They send
real email, publish real posts or pages, and place real calls.

Database setup on a fresh project: run `supabase-schema.sql`, then `revenue-hub/supabase-setup.sql`, in the
SQL Editor. Then enable row level security on `proposals`, `portals` and `retainers` (the files do not).

## 2. Automated checks

```bash
npm run typecheck
npm run lint
npm test            # vitest, tests/*.test.ts
npm run build
```

## 3. Check it in a browser

```bash
npm run dev         # http://localhost:3000
```

With no Supabase variables, development mode skips the login gate, which is enough to check layout.
Data will not load or save properly, so check data flows against the test project.

1. The screen you changed, at desktop width and about 390 px, in light and dark theme.
2. No errors in the browser console or the terminal.
3. If you changed leads or deals: add one, change its stage, reload, and confirm it persisted.
4. If you changed auth or middleware: signed out, `/` goes to `/login` and `/api/deals` is refused; `/p/<id>` and `/c/<id>` still open.
5. If you changed proposals or portals: open the shared link in a private window.
6. Do not press Send on email, Call, or Publish while testing.

## 4. Scraper (only if `scraper/` changed)

See `scraper/README.md` ("Run locally"). There are no automated tests for it.

## 5. Report

Say which commands you ran and their results, which screens you opened, and what you could not check.
Say if a SQL change has to be run by hand on the live project.
