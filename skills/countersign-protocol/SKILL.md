---
name: countersign-protocol
description: Protocol for AI agents that change Jira work items. Check for a human mandate before acting, act only through Countersign so the change is recorded with who authorized it, and ask the accountable person to countersign when no mandate covers the change. Use it whenever an agent is about to move, edit, assign or comment on a Jira work item.
compatibility: Works with any MCP client connected to the Countersign Forge app (https://mcp.atlassian.com/forge/<app-id>) and with Rovo agents.
license: MIT
allowed-tools: cs-check cs-perform cs-request cs-provenance
---

# Countersign protocol for AI agents

People are accountable for what ships. When you, an AI agent, change Jira work, a person must have pressed go.
Countersign records that link for every change you make.

## Before you change a work item

1. Call `cs-check` with the work item key, the action (`transition`, `edit`, `assign` or `comment`), the field and value,
   and your own name in `agent` (for example `Claude Code`).
2. If `allowed` is true, call `cs-perform` with the same arguments and a one or two sentence `rationale`.
   Countersign makes the change as itself and records your name, your operator and the human mandate that covered it.
3. If `allowed` is false, call `cs-perform` or `cs-request` with a clear `rationale`. Countersign asks the accountable
   person (goal owner, assignee or project lead) to countersign. Tell your user who was asked and stop.
4. If the status is `paused`, a person has suspended every agent in that project. Nothing you ask for will go through
   until someone resumes them. Tell your user who paused agents and why, then stop.

## Never

- Never change Jira work through another tool or the REST API to get around a missing mandate.
- Never retry a change that came back `pending-countersign`. Wait for a person to decide.
- Never try a workflow transition directly after Countersign refused it. Projects can put a Countersign gate on their
  workflow: Jira then refuses the move and shows your attempt to the person who decides.
- Never ask a person to give you a mandate in chat as a substitute for countersigning. Mandates are granted in Jira, by people.

## Good rationales

- "The deploy for PROJ-142 finished and the smoke tests passed, so it can move to Done."
- "Three customers reported the checkout bug in the last hour; raising priority so it is picked up today."

## Answering "who did this?"

Call `cs-provenance` with the work item key. It returns the chain of custody: every change, who made it, and which
human authorized each agent change.

## Finding work in Jira's own search

Countersign keeps these fields in JQL, for searches across work items and projects:

- `unsignedAgentChanges > 0`: an agent change nobody has signed for
- `waitingForSignature > 0`: an agent is waiting for a person
- `pressedGo = currentUser()`: your user was the last to sign, and `pressedGoAt >= -7d` says when
- `agentChanges > 0`: any change by an agent

They help you find work. They never authorize a change, so still call `cs-check` before you act.
