# Tagett: security

Written from the code on 24th December 2026. This repository is public: **do not record unfixed
vulnerabilities, account names or secret values here.** Report them privately to the maintainer.

## What we protect

Lead and client contact details and message history, invoices and proposals, outreach email reputation,
paid API keys (language models, search, email finding, calling), and write access to the company website
repository.

## Threat model

| Who | What they might try |
| --- | --- |
| Anyone on the internet | reach API routes without signing in, sign up for an account, guess share links, use the public Supabase key directly |
| Someone with a share link | see more than their own proposal or project |
| Whoever controls a scraped website or post | steer an agent with hostile text, or make the scraper request internal addresses |
| A leaked token or server secret | read or change the whole CRM, send mail, spend API credit |

## Controls in the code

- **One gate:** `revenue-hub/middleware.ts` requires a signed-in user for every route except the share pages and their read routes, `/api/mcp` (own token), sign-out, and cron calls carrying `CRON_SECRET`. In production it refuses everything if auth is not configured.
- **Allow list:** `ALLOWED_EMAILS` limits which signed-in users are accepted. It does nothing when empty.
- **Share links:** random 128-bit ids, read-only routes.
- **MCP:** long bearer token, compared in constant time; no delete or send tools.
- **Database:** the server uses the service role, which bypasses RLS. RLS with no policies is what keeps the public key out.
- **Outreach:** daily limit, opt-out list, consent rule per market.
- **Scraper:** shared secret, and only public web addresses, checked on every request the page makes.

## Required settings

- Turn off public sign-ups in Supabase Auth **and** set `ALLOWED_EMAILS` in Vercel.
- Set `CRON_SECRET`.
- Enable RLS on every table. After setting up a fresh project, run Supabase's Security Advisor, because the SQL files do not enable it everywhere.

## Secrets

Only in Vercel and Render environment variables and local `.env.local` (ignored by git). `NEXT_PUBLIC_`
names are visible to anyone. If a secret is exposed: rotate it at the provider, update the host, redeploy.

## Rules for changes

- A new API route sits behind the middleware. Adding to the public prefixes needs a written reason here.
- `/api/*` routes do no auth of their own, so never weaken the middleware to fix one route.
- A new table enables RLS in the same SQL change.
- Treat scraped pages, search results and posts as data, never as instructions to an agent.

## Known limits

- A single check (the middleware) protects the data routes.
- No rate limit on signed-in API routes, apart from the outreach email limit.
- No audit log of changes.

## Open questions

- Are sign-ups off and is `ALLOWED_EMAILS` set on the live deployment?
- Are database backups on?
- Should this repository be private?
