// Teamwork Graph: find the human who should countersign an agent's request.
// The graph knows which goals a work item contributes to and who owns them, so the request goes to
// the person accountable for the outcome rather than whoever happens to be assigned.
import api from '@forge/api';
import { getProject, getUser } from './jira.js';

const ARI_USER = /^ari:cloud:identity::user\/(.+)$/;

export function issueAri(cloudId, issueId) {
  return `ari:cloud:jira:${cloudId}:issue/${issueId}`;
}

function accountIdFromAri(ari) {
  const m = ARI_USER.exec(String(ari || ''));
  return m ? m[1] : null;
}

// Operation names must look like `<company>_<operation>` for the Teamwork Graph gateway.
export async function twg(query, variables = {}, who = 'user', operationName) {
  const client = who === 'user' ? api.asUser() : api.asApp();
  if (typeof client.requestTeamworkGraph !== 'function') {
    throw new Error('Teamwork Graph API is not available in this runtime');
  }
  const op = operationName || /query\s+([A-Za-z0-9_]+)/.exec(query)?.[1];
  let body;
  for (let attempt = 0; attempt < 3; attempt++) {
    const res = await client.requestTeamworkGraph(query, variables, op);
    body = typeof res.json === 'function' ? await res.json() : res;
    const transient = (body?.errors || []).some((e) => /temporarily unavailable|retry after/i.test(e.message || ''));
    if (!transient) break;
    await new Promise((r) => setTimeout(r, 600 * (attempt + 1)));
  }
  if (body?.errors?.length) {
    const msg = body.errors.map((e) => e.message).join('; ');
    const err = new Error(`Teamwork Graph: ${msg}`);
    err.graphErrors = body.errors;
    err.partial = body.data;
    throw err;
  }
  return body?.data;
}

// Goals that a work item contributes to, with their owners.
const GOALS_QUERY = `
query countersign_workItemGoals($id: ID!) {
  jiraWorkItemGoals(id: $id, first: 5) {
    edges {
      node {
        __typename
        ... on AtlassianGoal {
          id
          name
          key
          url
          owner { __typename id name ... on AtlassianUser { accountId } }
        }
      }
    }
  }
}`;

export async function goalsForIssue(cloudId, issueId, who = 'user') {
  const data = await twg(GOALS_QUERY, { id: issueAri(cloudId, issueId) }, who);
  const edges = data?.jiraWorkItemGoals?.edges || [];
  return edges
    .map((e) => e?.node)
    .filter((g) => g && g.__typename === 'AtlassianGoal')
    .map((g) => ({
      id: g.id,
      key: g.key || null,
      name: g.name || 'Goal',
      url: g.url || null,
      ownerAccountId: g.owner?.accountId || accountIdFromAri(g.owner?.id),
      ownerName: g.owner?.name || null,
    }));
}

// Teams a person belongs to (shown as context on the approver card).
const TEAMS_QUERY = `
query countersign_userTeams($userId: ID!) {
  atlassianUserInTeams(userId: $userId, first: 5) {
    edges { node { __typename ... on AtlassianTeam { id displayName } } }
  }
}`;

export async function teamsForUser(accountId) {
  const data = await twg(TEAMS_QUERY, { userId: `ari:cloud:identity::user/${accountId}` });
  return (data?.atlassianUserInTeams?.edges || [])
    .map((e) => e?.node)
    .filter((t) => t && t.__typename === 'AtlassianTeam')
    .map((t) => ({ id: t.id, name: t.displayName || 'Team' }));
}

// Goals a person owns or contributes to (used to offer a goal link in the demo).
const MY_GOALS_QUERY = `
query countersign_userGoals($userId: ID!) {
  atlassianUserGoalsAndProjects(userId: $userId, first: 10) {
    edges { node { __typename ... on AtlassianGoal { id name key url owner { name ... on AtlassianUser { accountId } } } } }
  }
}`;

export async function goalsForUser(accountId) {
  const data = await twg(MY_GOALS_QUERY, { userId: `ari:cloud:identity::user/${accountId}` });
  return (data?.atlassianUserGoalsAndProjects?.edges || [])
    .map((e) => e?.node)
    .filter((g) => g && g.__typename === 'AtlassianGoal')
    .map((g) => ({ id: g.id, name: g.name, key: g.key, url: g.url, ownerAccountId: g.owner?.accountId, ownerName: g.owner?.name }));
}

// Picks the approver for an agent's request, then adds the approver's teams from the Teamwork Graph.
// Returns { accountId, displayName, why, source, goals, teams }.
export async function suggestApprover(args) {
  const approver = await pickApprover(args);
  if (args.useGraph !== false && args.graphWho !== 'app' && approver.accountId) {
    try {
      approver.teams = (await teamsForUser(approver.accountId)).map((t) => t.name).slice(0, 3);
    } catch (err) {
      console.log('Teamwork Graph team lookup unavailable:', err.message);
    }
  }
  return approver;
}

async function pickApprover({ cloudId, issue, requesterAccountId, useGraph = true, graphWho = 'user' }) {
  let goals = [];
  if (useGraph && cloudId && issue?.id) {
    try {
      goals = await goalsForIssue(cloudId, issue.id, graphWho);
    } catch (err) {
      console.log('Teamwork Graph goal lookup unavailable:', err.message);
    }
  }
  const owned = goals.find((g) => g.ownerAccountId);
  if (owned) {
    return {
      accountId: owned.ownerAccountId,
      displayName: owned.ownerName || 'Goal owner',
      why: `Owns the goal "${owned.name}" that ${issue.key} contributes to (Teamwork Graph)`,
      source: 'teamwork-graph',
      goals,
    };
  }
  const assignee = issue?.assignee;
  if (assignee?.accountId && assignee.accountType !== 'app') {
    return {
      accountId: assignee.accountId,
      displayName: assignee.displayName,
      why: `Assigned to ${issue.key}`,
      source: 'assignee',
      goals,
    };
  }
  try {
    const project = await getProject(issue.projectKey);
    if (project?.lead?.accountId) {
      return {
        accountId: project.lead.accountId,
        displayName: project.lead.displayName,
        why: `Leads project ${issue.projectKey}`,
        source: 'project-lead',
        goals,
      };
    }
  } catch (err) {
    console.log('project lead lookup failed', err.message);
  }
  if (requesterAccountId) {
    const u = await getUser(requesterAccountId);
    return {
      accountId: requesterAccountId,
      displayName: u?.displayName || 'You',
      why: 'No goal owner, assignee or project lead found, so the agent’s own operator decides',
      source: 'operator',
      goals,
    };
  }
  return { accountId: null, displayName: 'A project admin', why: 'No approver found', source: 'none', goals };
}
