# Tagett: product

Written from the code on 24th December 2026. Items under "Open questions" are not settled by the code.

## What it is

The operator dashboard of Ecstasy Technologies: find businesses that need a website or software, contact
them, move them through a sales pipeline, and follow the money. It runs on the web and as an installed
app on a phone.

## Users

- **The owner** (the only signed-in user; the app is single-operator by design).
- **Prospects and clients**, who only open a shared proposal (`/p/<id>`) or project portal (`/c/<id>`) link.
- **AI tools**, which can read and update the CRM through `/api/mcp`.

## Key flows

1. **Find leads:** agents and searches (maps, directories, social posts, online stores), then check whether the business has a website and find its email and social profiles.
2. **Contact:** drafted WhatsApp messages, DMs and email. Email goes out only on a Send click, with a daily limit, an opt-out list and a consent rule per market.
3. **Pipeline:** Found, Contacted, Interested, Proposal Sent, Negotiating, Closed or Lost, with follow-up dates and a day 3, 7 and 14 touch sequence.
4. **Close and bill:** proposal link, invoices with payment milestones, client portal, monthly retainers.
5. **Market:** social content calendar, social listening, portfolio publishing to the company website, case studies.
6. **Run on a schedule:** overnight agent run, follow-up reminders by push, retainer billing, weekly report (see `revenue-hub/vercel.json`).

## Product rules

- Nothing is sent to a prospect on its own; sending is a deliberate click.
- No em dashes in anything a client or reader sees (`revenue-hub/lib/text.ts`).
- Ghana first (GH₵), with other markets kept in their own currency and converted.

## Open questions

- Should Tagett stay single-operator, or will a salesperson ever join?
- Is AI calling in use? The route exists, and there is no plan here for consent or call logging rules.
- Which agents are used weekly, and which could be removed?
- What is the current monthly revenue goal? It is written into the code.
