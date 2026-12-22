# Countersign: who pressed go?

**Agents ask, people sign, and Jira shows who pressed go.**

[Watch the demo (3:31)](https://youtu.be/_i1Sz89lmkA) · [![tests](https://github.com/roshnidbth/countersign/actions/workflows/tests.yml/badge.svg)](https://github.com/roshnidbth/countersign/actions/workflows/tests.yml)

AI agents, automation rules and apps now change Jira work: they move items, raise priorities, close tickets. Jira shows *what* changed, and often *which* bot did it. It doesn't show *who allowed it*. So when something ships, nobody can answer a simple question: *who pressed go?*

Countersign is a Forge app that answers it. Agents ask before they act, people sign with the facts in front of them, and every change made through Countersign carries that signature. Agents that don't ask are stopped at the workflow, before anything changes, or flagged within seconds.

![The Countersign overview in Jira: 15 of 26 agent changes in this project trace back to a person, and one request is waiting](docs/overview.jpg)

| | |
|---|---|
| ![In Rovo, the Countersign agent says a change is not done yet and names the person who has been asked](docs/agent-asks.jpg) | ![A request to move CHK-1 to Done, with the release, the goal and the agent's record above the Countersign button](docs/person-signs.jpg) |
| ![On a blocked work item, an automation rule was stopped at the gate and its attempt became a request](docs/rule-stopped.jpg) | ![Jira's own search, listing the work items the current user signed for today](docs/search.jpg) |

## How it works

```mermaid
flowchart TD
  A["Rovo agent or MCP client"] -->|asks Countersign| G{"Is there a<br/>signed mandate?"}
  B["Automation rule, app or script"] -->|moves work through<br/>the Countersign gate| G
  B -->|edits a field| F["Flagged within seconds.<br/>Sign it or revert it"]
  G -->|yes| J["The change is made and<br/>carries the signature"]
  G -->|no| R["Nothing changes.<br/>The right person is asked"]
  R -->|they countersign| J
  R -->|they decline| X["Nothing changes"]
```

| | |
|---|---|
| **Requests** | An agent with no permission changes nothing. The right person is asked instead: the owner of the goal the work contributes to (Teamwork Graph), then the assignee, then the project lead. They decide in one click on the work item: once, for this item, or project-wide. |
| **Before you sign** | Every request comes with a brief: what still blocks the work item, open subtasks, unsigned agent changes, whether it moved since the agent asked, the release and its due date, the goal, and this agent's record. What the signer saw is kept with their decision. |
| **Workflow gate** | A Jira workflow rule. Add it to a transition, and Jira checks with Countersign *before* anything moves through it. Automations, apps and scripts without a mandate are refused, and their attempt becomes a request for the assignee or project lead. People pass, unless the work item carries agent changes nobody signed. |
| **Mandates** | People sign scoped, expiring permissions: *which agent, which actions, where, until when, and why*. Agents can never grant themselves one. |
| **Earned trust** | Sign the same thing three times in a row and Countersign suggests a 7-day mandate. A decline, a revert or a revoke starts the count again, and a revert under a mandate suggests taking it back. |
| **Pause** | One switch suspends every mandate in a project. The gate turns agents away until the person who paused them, or a project admin, resumes them. |
| **Chain of custody** | A timeline on every work item: changes from people's accounts, and agent changes that were countersigned, mandated, made with a person in the chat, out of scope, or authorized by nobody. Stopped attempts are there too. |
| **Live watch** | Field edits, and moves without a gate, are checked as they happen. Changes without a mandate are flagged on the work item within seconds. People countersign after the fact, or revert in one click. |
| **Release check** | Before shipping a fix version: does every recorded agent change trace back to a human decision? Publish the report to Confluence. |
| **Search and export** | Sign-offs are fields in Jira's own search: `pressedGo = currentUser()`, `pressedGoAt >= -7d`, `unsignedAgentChanges > 0`, `waitingForSignature > 0` and `agentChanges > 0`. Save one as a filter, or build a board from it. For an audit, the last 30 days of changes and the audit trail download as CSV. |

## What Countersign can and can't see

- **Sees and attributes:** agents acting through Countersign (Rovo or any MCP client), Jira automation rules, Forge and Connect apps, accounts an admin marks as bots, and built-in agents such as Rovo chat, using the agent label Jira itself records.
- **Can stop before it happens:** status changes, on transitions that have the gate. Jira has no such check for field edits, so those are flagged right after.
- **Can't see:** an outside agent that uses a person's own login without Jira labeling it. It looks like that person. Routing agents through Countersign closes that gap.

## What an MCP client sees

From the log of a live test on 22 December 2026, with a separate MCP client that had no mandate. Answers are shortened.

```
cs-check       CHK-4 → In Progress
               "No. No human has granted this agent a mandate here."

cs-perform     CHK-4 → In Progress
               "Not done yet: no human has authorized mcp-test-client to move CHK-4 to In Progress …
                Do not retry or work around this; tell the user the change is waiting for a human."

               (the assignee countersigns in Jira, and Countersign makes the move)

cs-perform     CHK-4 → Done
               "Not done yet … This agent has a mandate, but it does not allow moving to Done …"

cs-provenance  CHK-4
               "mcp-test-client moved it from To Do to In Progress: countersigned by …"
```

## Built on

- **Forge** (eligible for Runs on Atlassian): Custom UI in `jira:issueContext`, `jira:issuePanel`, `jira:projectPage`, `jira:globalPage` and `jira:adminPage`; a `jira:workflowValidator` for the gate; a product `trigger` on issue created/updated; two `consumer` queues, for the gate's follow-up work and for search; a `jira:entityProperty` that adds sign-offs to JQL; Forge KVS storage. No external servers, no egress.
- **Rovo**: a `rovo:agent` with 7 `action` modules and a `rovo:skill`.
- **MCP**: the same actions exposed through `rovo:mcp`, plus an open skill file, [`skills/countersign-protocol/SKILL.md`](skills/countersign-protocol/SKILL.md), that teaches any agent the protocol: check, act under a mandate, or ask.
- **Teamwork Graph API**: `jiraWorkItemGoals` finds the goal owner who should approve; `atlassianUserInTeams` shows the approver's teams.
- **Jira** REST API (changelog, bulk changelog, transitions, comments), Atlassian GraphQL (`agentAttribution` for built-in agents) and **Confluence** REST API v2 (reports).

Where to look in the code:

| | |
|---|---|
| [`src/lib/engine.js`](src/lib/engine.js) | The rules engine: classifies who acted, and decides whether a mandate covered each change. Pure functions. |
| [`src/gate.js`](src/gate.js), [`src/lib/gaterules.js`](src/lib/gaterules.js) | The workflow gate and its rules. |
| [`src/lib/insight.js`](src/lib/insight.js) | The brief, agent track records and earned-mandate suggestions. Pure functions. |
| [`src/lib/gateway.js`](src/lib/gateway.js) | Makes signed changes for agents and records who authorized them. |
| [`src/lib/access.js`](src/lib/access.js), [`src/lib/signrules.js`](src/lib/signrules.js) | Who may see what, and who may sign what. |
| [`src/lib/signoff.js`](src/lib/signoff.js) | What Jira's search knows about each work item. |
| [`src/triggers.js`](src/triggers.js) | The live watch. |
| [`src/actions.js`](src/actions.js) | The seven tools shared by the Rovo agent and the MCP server. |

## Try it (for judges)

1. **Install:** open the link in the submission as a site admin and click **Get app**. Choose a site with Jira, tick Confluence too if you want to publish release reports, and install.
2. In Jira, open **Apps → Countersign**, pick any software project and click **Run the demo**. In about 15 seconds it creates a small release and lets a demo agent act through the real gateway: one change is allowed by its mandate, two are blocked and sent to you as requests, and a script that bypasses Countersign (simulated, and labeled so) is flagged.
3. **Follow the five-step tour** on the Overview. It ticks itself off as you answer the agent's requests, decide on the change nobody signed for, check the release, pause the agents and add the gate.
4. **The gate** takes about a minute to add. On **Controls**, open the workflow and add the **Countersign gate** rule to the transition into Done (the exact clicks are listed there). Then press **Let a rogue script try it**: a script tries to close a work item without asking, and Jira refuses.
5. **Pause:** press **Pause agents** at the top of the page, and see on the **Mandates** tab that nothing counts any more. Then resume.
6. **On the work item:** open a demo item. In the right sidebar, under **Apps**, expand **Countersign**, then open **Chain of custody**.
7. **Search:** on the **Ledger** tab, click a tile under **Search it in Jira**. Jira's own search opens with the query filled in. **Download CSV** saves what is on screen, and **Signatures** shows the audit trail.
8. **Rovo:** open Rovo chat, switch to the **Countersign** agent, and ask *"Who pressed go in KEY?"*, *"Who pressed go on KEY-1?"* or *"Move KEY-1 to Done"*. Without a mandate it asks you to countersign instead of acting.
9. **Teamwork Graph:** link a work item to a goal (the **Goals** field), then ask the Countersign agent to change it. The request goes to the goal's owner.
10. **Automation:** turn on any Jira automation rule that edits a work item, trigger it, and watch Countersign flag the change. If the rule moves work through a gated transition, Jira refuses the move instead.
11. **MCP:** Atlassian Administration → Apps → Sites → your site → Connected apps → Countersign, scroll down to Tools and click **Enable tools**, then connect your MCP client to `https://mcp.atlassian.com/forge/f8bede06-38c0-4ce4-a749-6eafd13e9dcc`. The **Connect agents** tab has ready-made setup for Claude Code and Cursor. Ask your agent to move a work item: nothing changes until a person signs.

## Security model

- The person behind a request comes from the Forge context, never from the AI's input. The agent's own name is self-reported, so mandates bind to the operator and the name together.
- Agents can check, act under a mandate, or ask. They cannot grant mandates or approve requests.
- Every read, tool call and signature is checked against that person's own Jira permissions, including work items hidden by a security level. An agent never sees more than the person running it, and a mandate never lets it do more than that person could.
- You can only sign for, decline or delegate changes you could make yourself.
- A call from an MCP client can arrive without the person's Jira session. Countersign then asks Jira what that account may do, leaves out every work item with a restriction of its own, and treats no answer as a no.
- Even Countersign's own login gets no free pass at the gate. Each signed move needs a short-lived pass written for that exact work item and status.
- If Countersign fails or takes too long, people are never locked out of Jira, and agents it has recognized have to wait.
- Optional four-eyes rule: the person operating an agent cannot sign for it. That covers its requests, its mandates, and signing after the fact. They can still decline or revert.
- The search fields are for finding work, not for deciding. Anyone who can edit a work item can edit its properties, so Countersign never relies on them.
- Grants, approvals, declines, revocations, pauses and reviews are recorded in Countersign's own audit trail.

## Develop

```
npm install
npm --prefix static/app install
npm --prefix static/app run build
npm test
forge deploy && forge install
```

The tests cover the rules engine, the gate, pausing, the brief, the suggestions, who may see or sign what, search, and the exported record. They run on Node 24 and don't need a Jira site.

[Privacy policy](PRIVACY.md) · [MIT license](LICENSE)
