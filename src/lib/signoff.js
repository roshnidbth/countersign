// Makes sign-off searchable in Jira. A work item that agents touched carries a small property, and Jira indexes it
// (see jira:entityProperty in the manifest), so these work wherever Jira takes JQL:
//
//   unsignedAgentChanges > 0      agent changes nobody has signed for
//   waitingForSignature > 0       an agent is waiting for a person
//   pressedGo = currentUser()     work I was the last to sign for (and pressedGoAt >= -7d says when)
//   agentChanges > 0              work an agent changed at all
//
// It is written from a queue (see src/signoffs.js), so it can never slow down or break a signature. It is for search only:
// Jira lets anyone who can edit a work item edit its properties, so nothing in Countersign ever decides by it.
import { Queue } from '@forge/events';
import { needsReview, VERDICT } from './engine.js';
import { isIssueKey } from './util.js';

const queue = new Queue({ key: 'sign-offs' });
const PER_JOB = 50;

// The person whose signature stands behind an agent change, or null. Undoing a change is not signing for it.
function signatureOn(e) {
  if (e.review) return e.review.decision === 'acknowledged' ? { by: e.review.byAccountId, at: e.review.ts } : null;
  if (e.gateway?.approvedBy) return { by: e.gateway.approvedBy, at: e.ts };
  const covered = e.verdict === VERDICT.COUNTERSIGNED || e.verdict === VERDICT.MANDATED;
  return covered && e.mandate?.grantedBy ? { by: e.mandate.grantedBy, at: e.ts } : null;
}

// `entries` are one work item's judged changes, `waiting` is how many requests on it are open.
export function signOffOf(entries, waiting = 0) {
  const byAgents = entries.filter((e) => e.actor.type === 'agent');
  const last = byAgents.map(signatureOn).filter((s) => s?.by).sort((a, b) => b.at - a.at)[0];
  return {
    agentChanges: byAgents.length,
    unsigned: byAgents.filter(needsReview).length,
    waiting,
    ...(last ? { pressedGo: last.by, pressedGoAt: `${new Date(last.at).toISOString().slice(0, 19)}Z` } : {}), // Jira does not index milliseconds
  };
}

export const sameSignOff = (a, b) => Boolean(a) && ['agentChanges', 'unsigned', 'waiting', 'pressedGo', 'pressedGoAt'].every((k) => (a[k] ?? null) === (b[k] ?? null));

// Whether a project's ledger (which covers a limited number of days) shows more than Jira's search knows.
function isBehind(known, seen) {
  if (!known) return seen.agentChanges > 0 || seen.waiting > 0;
  return seen.agentChanges > known.agentChanges || seen.unsigned > known.unsigned || seen.waiting !== known.waiting;
}

// Asks for these work items to be brought up to date. Never throws: search is a bonus, signatures are not.
export async function noteSignOff(issueKeys) {
  const wanted = [...new Set([issueKeys].flat())].filter(isIssueKey).slice(0, PER_JOB);
  if (!wanted.length) return;
  try {
    await queue.push({ body: { issueKeys: wanted }, delayInSeconds: 2 });
  } catch (err) {
    console.warn('sign-off search not updated', err.message);
  }
}

// Catches work items from before Countersign was installed, and requests that have expired since.
export async function catchUpSignOffs({ issues, entries }, pending) {
  const behind = issues.filter((i) =>
    isBehind(i.signOff, signOffOf(entries.filter((e) => e.issueKey === i.key), pending.filter((r) => r.issueKey === i.key).length)),
  );
  await noteSignOff(behind.map((i) => i.key));
}
