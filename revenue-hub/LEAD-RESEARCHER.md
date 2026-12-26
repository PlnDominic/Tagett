# Lead researcher (AI employee)

One job: find small businesses with no website and report them. It can only search and read the web, and look up names in Tagett.
It cannot send, call, edit or spend.

## Run it

From the top folder of this repository, start Claude Code as the researcher:

```sh
claude --agent lead-researcher
```

Then ask, for example: "Find 5 salons in Atonsu" or "Check whether Example Cake Shop still has no website".
Inside a normal Claude Code session you can also say "Use the lead-researcher to find 5 salons in Atonsu".

To add its leads, open ContentBot in Tagett, press "Paste leads" and paste the list. Pick the ones you
want; ContentBot then drafts a message for each. Nothing is sent until you send it.

To have it skip businesses already in Tagett, connect the Tagett MCP server under the name `tagett`
(steps in [MCP.md](MCP.md)). Without it, the researcher still works and says it did not check.

## Its parts

- Job description and tool limits: `.claude/agents/lead-researcher.md`
- Skills: `.claude/skills/find-leads/` and `.claude/skills/check-lead/`

Read each lead before you contact anyone. Under Ghana's Data Protection Act, direct marketing to a
person can need their consent first, and they can tell you to stop.
