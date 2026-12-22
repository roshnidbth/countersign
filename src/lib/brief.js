// Loads the facts behind "Before you sign": what the change touches in Jira, the goal it counts toward,
// and how this agent's earlier changes turned out.
import { visibleIssues } from './access.js';
import { keys, listValues, cached } from './store.js';
import { goalsForIssue } from './graph.js';
import { buildBrief, trackRecord } from './insight.js';

export const BRIEF_FIELDS = ['status', 'priority', 'issuelinks', 'subtasks', 'fixVersions', 'duedate'];

async function factsFor(issueKeys) {
  try {
    return await visibleIssues(issueKeys, BRIEF_FIELDS);
  } catch (err) {
    console.log('brief: work item facts unavailable', err.message);
    return new Map();
  }
}

// The workflow gate and some MCP clients have no user session, so they cannot ask the Teamwork Graph which goal the
// work counts toward. The person reading the request can, so the goal is looked up when they open it.
async function goalsFor(requests, cloudId) {
  const found = new Map();
  if (!cloudId) return found;
  const missing = requests.filter((r) => ['gate', 'mcp'].includes(r.channel) && !r.goals?.length && r.issueId).slice(0, 8);
  await Promise.all(
    missing.map(async (r) => {
      try {
        found.set(r.id, await cached(`goals:${r.issueKey}`, 10 * 60 * 1000, () => goalsForIssue(cloudId, r.issueId)));
      } catch (err) {
        console.log('brief: goal lookup unavailable', err.message);
      }
    }),
  );
  return found;
}

// Adds `brief` to every pending request, for the person reading it. `unsignedByIssue` is optional and comes from a
// ledger; `facts` are work items that were already loaded with BRIEF_FIELDS.
export async function withBriefs(requests, all, { unsignedByIssue = {}, cloudId = null, facts: loaded = null } = {}) {
  const pending = requests.filter((r) => r.status === 'pending');
  if (!pending.length) return requests;
  const projectKey = pending[0].projectKey;
  const [facts, gateway, reviews, goals] = await Promise.all([
    loaded || factsFor(pending.map((r) => r.issueKey)),
    listValues(keys.gatewayPrefix(projectKey), 2000).catch(() => []),
    listValues(keys.reviewPrefix(projectKey), 2000).catch(() => []),
    goalsFor(pending, cloudId),
  ]);
  return requests.map((r) => {
    if (r.status !== 'pending') return r;
    const record = trackRecord(r, { requests: all.filter((x) => x.id !== r.id), gateway, reviews });
    return {
      ...r,
      brief: buildBrief({ request: r.goals?.length ? r : { ...r, goals: goals.get(r.id) || [] }, fields: facts.get(r.issueKey) || null, record, unsigned: unsignedByIssue[r.issueKey] || 0 }),
    };
  });
}
