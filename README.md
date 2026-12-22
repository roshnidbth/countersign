# Countersign: who pressed go?

**Agents ask, people sign, and Jira shows who pressed go.**

[Watch the demo (2:33)](https://youtu.be/-w2LD69b8Vw)

AI agents, automation rules and apps now change Jira work: they move items, raise priorities, close tickets. Jira shows *what* changed, and often *which* bot did it. It doesn't show *who allowed it*. So when something ships, nobody can answer a simple question: *who pressed go?*

Countersign is a Forge app that gives agents their own accountable way to change Jira. Agents ask before they act, people sign off, and every change made through Countersign carries that signature. It also watches automation rules, apps and built-in agents that act without asking.

| | |
|---|---|
| **Mandates** | People sign scoped, expiring permissions for agents: *which agent, which actions, where, until when, and why*. Agents can never grant themselves one. |
| **Gateway** | Agents act through Countersign tools (a Rovo agent and an MCP server). With a mandate, Countersign makes the change as itself and records who authorized it. Without one, nothing changes and the accountable person is asked. |
| **Requests** | The approver is the owner of the goal the work item contributes to (Teamwork Graph), then the assignee, then the project lead. They decide in one click on the work item: once, for this item, or project-wide. |
| **Chain of custody** | A timeline on every work item: changes from people's accounts, and agent changes that were countersigned, mandated, made with a person in the chat, out of scope, or authorized by nobody. |
| **Live watch** | Automation rules, apps and marked service accounts that act without a mandate are flagged on the work item within seconds. People countersign after the fact, or revert in one click. |
| **Release check** | Before shipping a fix version: does every recorded agent change trace back to a human decision? Publish the report to Confluence. |

## What Countersign can and can't see

- **Sees and attributes:** agents acting through Countersign (Rovo or any MCP client), Jira automation rules, Forge and Connect apps, accounts an admin marks as bots, and built-in agents such as Rovo chat, using the agent label Jira itself records.
- **Can't see:** an outside agent that uses a person's own login without Jira labeling it. It looks like that person. Routing agents through Countersign closes that gap.

## Built on

- **Forge** (eligible for Runs on Atlassian): Custom UI in `jira:issueContext`, `jira:issuePanel`, `jira:projectPage`, `jira:globalPage` and `jira:adminPage`; a product `trigger` on issue created/updated; Forge KVS storage. No external servers, no egress.
- **Rovo**: a `rovo:agent` with 7 `action` modules and a `rovo:skill`.
- **MCP**: the same actions exposed through `rovo:mcp`, plus an open skill file, [`skills/countersign-protocol/SKILL.md`](skills/countersign-protocol/SKILL.md), that teaches any agent the protocol: check, act under a mandate, or ask.
- **Teamwork Graph API**: `jiraWorkItemGoals` finds the goal owner who should approve; `atlassianUserInTeams` shows the approver's teams.
- **Jira** REST API (changelog, bulk changelog, transitions, comments), Atlassian GraphQL (`agentAttribution` for built-in agents) and **Confluence** REST API v2 (reports).

## Try it (for judges)

1. **Install:** open the link in the submission as a site admin and click **Get app**. Choose a site with Jira, tick Confluence too if you want to publish release reports, and install.
2. In Jira, open **Apps → Countersign** and pick any software project. Click **Run the demo**. In about 15 seconds it creates a small release and lets a demo agent act through the real gateway:
   - one change is allowed by its mandate,
   - two are blocked and sent to you as requests,
   - a script that bypasses Countersign (simulated, and labeled so) is flagged.
3. **Inbox:** countersign or decline the requests. Countersign makes the change and records your signature.
4. Open a demo work item. In the right sidebar, under **Apps**, expand **Countersign** to see its status, then open **Chain of custody**.
5. **Needs a decision:** revert the flagged change, or countersign it after the fact.
6. **Releases:** pick the demo release to see what still needs a human decision, then publish the report to Confluence.
7. **Rovo:** open Rovo chat, switch to the **Countersign** agent, and ask *"Who pressed go on KEY-1?"* or *"Move KEY-1 to Done"*. Without a mandate it asks you to countersign instead of acting.
8. **Teamwork Graph routing:** link a work item to a goal (the **Goals** field), then ask the Countersign agent to change it. The request goes to the goal's owner.
9. **Automation:** turn on any Jira automation rule that edits a work item, trigger it, and watch Countersign flag the change.
10. **MCP:** Atlassian Administration → Apps → Sites → your site → Connected apps → Countersign, scroll down to Tools and click **Enable tools**, then connect your MCP client to `https://mcp.atlassian.com/forge/f8bede06-38c0-4ce4-a749-6eafd13e9dcc`. The **Connect agents** tab has ready-made setup for Claude Code and Cursor. Ask your agent to move a work item: nothing changes until a person signs.

## Security model

- The person behind a request comes from the Forge context, never from the AI's input. The agent's own name is self-reported, so mandates bind to the operator and the name together.
- Agents can check, act under a mandate, or ask. They cannot grant mandates or approve requests.
- You can only delegate what you can do yourself, and only approve changes you could make yourself (checked against Jira permissions).
- Optional four-eyes rule: the person operating an agent cannot countersign that agent's requests.
- Grants, approvals, declines, revocations and reviews are recorded in Countersign's own audit trail.

## Develop

```
npm install
npm --prefix static/app install
npm --prefix static/app run build
npm test
forge deploy && forge install
```

[Privacy policy](PRIVACY.md) · [MIT license](LICENSE)
