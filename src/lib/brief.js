// Loads the facts behind "Before you sign": what the change touches in Jira, the goal it counts toward,
// and how this agent's earlier changes turned out.
import { searchIssues } from './jira.js';
import { keys, listValues, cached } from './store.js';
import { goalsForIssue } from './graph.js';
import { buildBrief, trackRecord } from './insight.js';

const FIELDS = ['status', 'priority', 'issuelinks', 'subtasks', 'fixVersions', 'duedate'];

async function factsFor(issueKeys, who) {
  const wanted = [...new Set(issueKeys)].slice(0, 50);
  try {
    const issues = await searchIssues(`key in (${wanted.join(', ')})`, { who, max: 50, fields: FIELDS });
    return new Map(issues.map((i) => [i.key, i.fields || {}]));
  } catch (err) {
    console.log('brief: work item facts unavailable', err.message);
    return new Map();
  }
}

// The workflow gate has no user session, so it cannot ask the Teamwork Graph which goal the work counts toward.
// The person reading the request can, so the goal is looked up when they open it.
async function goalsFor(requests, cloudId, who) {
  const found = new Map();
  if (!cloudId || who !== 'user') return found;
  const missing = requests.filter((r) => r.channel === 'gate' && !r.goals?.length && r.issueId).slice(0, 8);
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

// Adds `brief` to every pending request. `unsignedByIssue` is optional and comes from a ledger.
export async function withBriefs(requests, all, { who = 'user', unsignedByIssue = {}, cloudId = null } = {}) {
  const pending = requests.filter((r) => r.status === 'pending');
  if (!pending.length) return requests;
  const projectKey = pending[0].projectKey;
  const [facts, gateway, reviews, goals] = await Promise.all([
    factsFor(pending.map((r) => r.issueKey), who),
    listValues(keys.gatewayPrefix(projectKey), 2000).catch(() => []),
    listValues(keys.reviewPrefix(projectKey), 2000).catch(() => []),
    goalsFor(pending, cloudId, who),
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
