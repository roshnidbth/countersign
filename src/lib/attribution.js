// Built-in agents such as Rovo chat act with a person's login, so the REST changelog shows only the person.
// Jira does record the agent, in the GraphQL `agentAttribution` field. This reads it, so those changes are
// shown as the agent's. If the field is unavailable, the ledger simply works without it.
import api from '@forge/api';

const PAGE = 20; // work items per request
const MAX_KEYS = 60;

const QUERY = `
query countersign_agentHistory($cloudId: ID!, $keys: [String!]!) {
  jira {
    issuesByKey(cloudId: $cloudId, keys: $keys) {
      key
      groupedActivities(first: 50) {
        edges {
          node {
            __typename
            ... on JiraHistoryChangeGroup {
              timestamp
              actor { accountId name }
              sections {
                changes {
                  historyItem { fieldId timestamp }
                  agentAttribution { agentType operationMode agentAccountId agent { name accountId } }
                }
              }
            }
          }
        }
      }
    }
  }
}`;

async function fetchPage(cloudId, keys, who) {
  const client = who === 'user' ? api.asUser() : api.asApp();
  const res = await client.requestGraph(QUERY, { cloudId, keys });
  const body = await res.json();
  if (!body?.data?.jira?.issuesByKey) {
    throw new Error((body?.errors || []).map((e) => e.message).join('; ').slice(0, 300) || `status ${res.status}`);
  }
  return body.data.jira.issuesByKey;
}

// Returns { available, byIssue: Map(issueKey -> [{ ts, fieldId, agentType, mode, agentName, operatorId, operatorName }]) }.
export async function agentAttributions(cloudId, issueKeys, who = 'user') {
  const byIssue = new Map();
  const keys = [...new Set(issueKeys)].slice(0, MAX_KEYS);
  if (!cloudId || !keys.length) return { available: false, byIssue };
  const pages = [];
  for (let i = 0; i < keys.length; i += PAGE) pages.push(keys.slice(i, i + PAGE));
  const results = await Promise.allSettled(pages.map((p) => fetchPage(cloudId, p, who)));
  let available = false;
  for (const r of results) {
    if (r.status === 'rejected') {
      console.log('agent attribution unavailable:', r.reason?.message);
      continue;
    }
    available = true;
    for (const issue of r.value || []) {
      if (!issue?.key) continue;
      const found = [];
      for (const edge of issue.groupedActivities?.edges || []) {
        const node = edge?.node;
        if (node?.__typename !== 'JiraHistoryChangeGroup') continue;
        for (const section of node.sections || []) {
          for (const change of section?.changes || []) {
            const a = change?.agentAttribution;
            if (!a?.agentType) continue;
            found.push({
              ts: Number(change.historyItem?.timestamp || node.timestamp) || 0,
              fieldId: change.historyItem?.fieldId || null,
              agentType: a.agentType,
              mode: a.operationMode || null,
              agentName: a.agent?.name || null,
              operatorId: node.actor?.accountId || null,
              operatorName: node.actor?.name || null,
            });
          }
        }
      }
      byIssue.set(issue.key, found);
    }
  }
  return { available, byIssue };
}
