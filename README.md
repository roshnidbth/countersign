# Countersign: who pressed go?

**Every AI agent change in Jira, traced to the human who authorized it.**

Teams now let Rovo agents, automation rules, apps and coding agents (Claude Code, Cursor, Copilot) change their Jira work.
When something ships, nobody can answer a simple question: *which of these changes did a person decide, and which did an agent do on its own?*
Agent changes either look like the person who ran the agent, or show up as an anonymous bot account. So teams either block agents, or let them run unchecked.

Countersign is a Forge app that makes agent work accountable without slowing it down:

| | |
|---|---|
| **Mandates** | People sign scoped, expiring permissions for agents: *which agent, which actions, where, until when, and why* (linked to the decision). Agents can never grant themselves one. |
| **Gateway** | Agents act through Countersign tools (Rovo actions and an MCP server). With a mandate, Countersign makes the change and records who authorized it. Without one, it asks the accountable person and the agent waits. |
| **Countersign requests** | The approver is picked from the Teamwork Graph (owner of the goal the work item contributes to), then the assignee, then the project lead. They decide in one click in the Jira issue view: once, for this work item, or project-wide. |
| **Chain of custody** | Every change on every work item is labeled: made by a person, countersigned, mandated, out of scope, or made by an agent nobody authorized. Works on history from before Countersign was installed. |
| **Live watch** | Automation rules and apps acting without a mandate are flagged on the work item the moment it happens. People countersign after the fact or revert in one click. |
| **Release check** | Before you ship a fix version: does every agent change in it trace back to a human decision? Publish the provenance report to Confluence. |

## Built on

- **Forge** (Runs on Atlassian eligible): Custom UI in `jira:issueContext`, `jira:issuePanel`, `jira:projectPage`, `jira:globalPage`, `jira:adminPage`; product `trigger` on issue created/updated; Forge KVS storage.
- **Rovo**: `rovo:agent` (Countersign agent) with 7 `action` modules, a `rovo:skill` (`countersign-protocol`).
- **MCP**: the same actions exposed as tools through `rovo:mcp`, so any MCP client (Claude Code, Cursor, Copilot) can check, act or ask. The open `skills/countersign-protocol/SKILL.md` teaches third-party agents the protocol.
- **Teamwork Graph API**: curated query `jiraWorkItemGoals` to route requests to the owner of the goal a work item contributes to.
- **Jira** REST API (changelog, bulk changelog, transitions, comments, notifications) and **Confluence** REST API v2 (report pages).

## Try it (for judges)

1. **Install** with the installation link (Jira; connect Confluence too if you want to publish reports). Accept the scopes.
2. In Jira, open **Apps → Countersign** (or the **Countersign** tab in any project).
3. If the project has no agent activity yet, click **Run the demo**. In about 20 seconds it creates four work items in a demo release and lets a demo agent (`release-bot (demo)`) act through the real gateway:
   - one change is allowed by a mandate it was given (countersigned),
   - two are blocked and routed to you as countersign requests,
   - a "rogue" script (clearly labeled, simulated) bypasses Countersign and is flagged.
4. Open **Inbox** and countersign or decline the requests. Countersign makes the change and records your signature.
5. Open one of the demo work items: the **Who pressed go?** panel in the right sidebar shows the status and pending requests; **Chain of custody** opens the full timeline.
6. **Needs a decision**: countersign the rogue change after the fact, or revert it.
7. **Releases**: pick the demo release. It says *Hold* until every agent change is accounted for. Publish the report to Confluence.
8. **Rovo**: open Rovo chat, pick the **Countersign** agent and ask *"Who pressed go on <KEY>?"* or *"Move <KEY> to Done"* (it will ask you to countersign).
9. **MCP (optional)**: Atlassian Administration → Apps → Sites → your site → Connected apps → Countersign → Tools, enable the tools; then `claude mcp add --transport http countersign https://mcp.atlassian.com/forge/f8bede06-38c0-4ce4-a749-6eafd13e9dcc`.

Real automation rules are watched too: create any Jira automation rule that edits a work item, trigger it, and Countersign flags the change.

## Security model

- Identity always comes from the Forge context, never from LLM inputs.
- Agents can check, act under a mandate, or ask. They cannot grant mandates or approve requests.
- You can only delegate what you can do yourself, and only approve changes you could make yourself (checked against Jira permissions).
- Optional four-eyes rule: the person operating an agent cannot countersign that agent's own requests.
- Every grant, approval, decline, revocation and review is itself recorded (the *Signatures* trail).

## Develop

```
npm install
npm --prefix static/app install
npm --prefix static/app run build
npm test
forge deploy && forge install
```
