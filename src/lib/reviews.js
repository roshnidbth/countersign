// Human review of agent changes that nobody authorized: acknowledge (countersign after the fact) or revert.
import { keys, set, get, del } from './store.js';
import { recordAudit } from './audit.js';
import { getTransitions, transitionIssue, editIssue, assignIssue, myIssuePermissions } from './jira.js';
import { issueLedger } from './ledger.js';
import { describeChange } from './engine.js';
import { GatewayError } from './gateway.js';
import { same, clampText } from './util.js';

export function canRevert(entry) {
  if (!entry) return false;
  if (entry.capability === 'transition') return Boolean(entry.from);
  if (entry.capability === 'assign') return true;
  if (entry.capability === 'edit') return ['priority', 'labels', 'summary', 'duedate'].includes(String(entry.fieldId || entry.field).toLowerCase());
  return false;
}

async function revert(entry) {
  const key = entry.issueKey;
  if (entry.capability === 'transition') {
    const transitions = await getTransitions(key, 'user');
    const t = transitions.find((x) => same(x.to?.name, entry.from));
    if (!t) throw new GatewayError(`Jira has no transition back to "${entry.from}" from the current status`);
    // If the workflow gate guards this transition, let the person undoing an unsigned change through.
    await set(keys.pass(key), { issueKey: key, to: t.to?.name || entry.from, toId: t.to?.id || null, ts: Date.now(), kind: 'revert' });
    try {
      await transitionIssue(key, t.id, 'user');
    } finally {
      await del(keys.pass(key));
    }
    return `Moved ${key} back to ${entry.from}`;
  }
  if (entry.capability === 'assign') {
    await assignIssue(key, entry.fromRaw || null, 'user');
    return entry.fromRaw ? `Gave ${key} back to ${entry.from}` : `Unassigned ${key} again`;
  }
  const field = String(entry.fieldId || entry.field).toLowerCase();
  if (field === 'priority') {
    if (!entry.fromRaw) throw new GatewayError('The previous priority is unknown');
    await editIssue(key, { fields: { priority: { id: String(entry.fromRaw) } } }, 'user');
    return `Restored priority ${entry.from} on ${key}`;
  }
  if (field === 'labels') {
    const before = String(entry.from || '').split(/\s+/).filter(Boolean);
    await editIssue(key, { fields: { labels: before } }, 'user');
    return `Restored labels on ${key}`;
  }
  if (field === 'summary') {
    await editIssue(key, { fields: { summary: entry.from || '' } }, 'user');
    return `Restored the summary of ${key}`;
  }
  if (field === 'duedate') {
    await editIssue(key, { fields: { duedate: entry.fromRaw || null } }, 'user');
    return `Restored the due date of ${key}`;
  }
  throw new GatewayError('Countersign cannot revert this kind of change automatically');
}

export async function reviewChange({ issueKey, changeId, decision, note }, by) {
  if (!['acknowledged', 'reverted'].includes(decision)) throw new GatewayError('Unknown review decision');
  const ledger = await issueLedger(issueKey);
  const entry = ledger.entries.find((e) => e.id === changeId);
  if (!entry) throw new GatewayError('That change is no longer in the work item history');
  const perms = await myIssuePermissions(issueKey, ['EDIT_ISSUES', 'TRANSITION_ISSUES']);
  if (!perms.EDIT_ISSUES && !perms.TRANSITION_ISSUES) {
    throw new GatewayError('You need edit permission on this work item to review agent changes');
  }
  const existing = await get(keys.review(entry.projectKey, entry.issueKey, entry.id));
  if (existing) return existing;
  let detail = null;
  if (decision === 'reverted') {
    if (!canRevert(entry)) throw new GatewayError('This change cannot be reverted automatically; edit it in Jira instead');
    detail = await revert(entry);
  }
  const review = {
    changeId: entry.id,
    issueKey: entry.issueKey,
    projectKey: entry.projectKey,
    decision,
    note: note ? clampText(note, 400) : null,
    byAccountId: by.accountId,
    byName: by.displayName,
    ts: Date.now(),
    detail,
    agentId: entry.actor.id,
    agentName: entry.actor.name,
    change: describeChange(entry),
  };
  await set(keys.review(entry.projectKey, entry.issueKey, entry.id), review);
  await recordAudit({
    type: decision === 'reverted' ? 'change.reverted' : 'change.acknowledged',
    projectKey: entry.projectKey,
    issueKey: entry.issueKey,
    byAccountId: by.accountId,
    byName: by.displayName,
    subject: `${entry.actor.name} ${describeChange(entry)}`,
    detail: note || detail || '',
  });
  return review;
}
