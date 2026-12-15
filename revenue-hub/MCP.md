# Tagett MCP server

Tagett has an MCP (Model Context Protocol) server at `/api/mcp`, so AI tools such
as Claude Code can read and update the CRM. It runs inside the same Next.js app
and deploys with it on Vercel. Nothing extra to host.

## Tools

| Tool | What it does |
| --- | --- |
| `pipeline_summary` | Deals and GHS value per stage, open vs closed value, follow-ups due |
| `list_deals` | Deals, newest first; filter by stage, name, or follow-up due |
| `get_deal` | One deal in full, with WhatsApp, email and DM history and call log |
| `create_deal` | Add a deal (starts in `found` unless a stage is given) |
| `update_deal` | Move stage, set value or contact details, set or clear follow-up, mark contacted |
| `list_clients` | Clients, newest first; filter by name |
| `create_client` / `update_client` | Add or change a client |
| `list_invoices` | Invoices with paid and outstanding GHS, and total outstanding |
| `get_notes` / `append_note` | Read the pinned notes, or add a line to them |
| `list_social_posts` | Social posts, newest first; filter by status |

There are no tools that delete anything or send email, WhatsApp or DMs.

## Setup

1. Make a long random token (at least 32 characters):

   ```sh
   openssl rand -hex 32
   ```

2. In Vercel, add it to the Tagett project as the environment variable
   `TAGETT_MCP_TOKEN` (Production), then redeploy. Without it, `/api/mcp`
   answers 503 to everything.

3. Connect Claude Code (replace the domain and token):

   ```sh
   claude mcp add --transport http tagett https://YOUR-TAGETT-DOMAIN/api/mcp \
     --header "Authorization: Bearer YOUR_TOKEN"
   ```

4. Check it from a terminal:

   ```sh
   curl -s https://YOUR-TAGETT-DOMAIN/api/mcp \
     -H "Authorization: Bearer YOUR_TOKEN" \
     -H "Content-Type: application/json" \
     -H "Accept: application/json, text/event-stream" \
     -d '{"jsonrpc":"2.0","id":1,"method":"tools/call","params":{"name":"pipeline_summary"}}'
   ```

Anyone with the token can read and change the CRM, so keep it out of the repo
and out of chats. To revoke it, change the value in Vercel and redeploy.

## Good to know

- The dashboard saves its whole list of deals, and the pinned notes, back to
  Supabase whenever you edit them. Deals reload from Supabase when the tab gets
  focus, but pinned notes only reload when the page loads. So after an MCP
  change, click into a Tagett tab that was in the background before editing
  deals, and reload the page before editing the pinned notes, or the tab's
  older copy can overwrite the change.
- The server is stateless: every POST is answered on its own with JSON. `GET`
  and `DELETE` answer 405, as the MCP spec allows for servers with no event
  stream.
- The Claude app's custom connectors need an OAuth sign-in rather than a fixed
  token. That can be added later on top of this route.
- Code: `lib/mcp/protocol.ts` (JSON-RPC and MCP), `lib/mcp/tools.ts` (the tools),
  `lib/mcp/auth.ts` (token check), `app/api/mcp/route.ts` (the endpoint),
  `tests/mcp.test.ts`.
