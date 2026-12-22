import { get, set, keys } from './store.js';
import { jira } from './jira.js';
import { route } from '@forge/api';

export const DEFAULT_SETTINGS = {
  // observe: record only. flag: also comment on the work item and notify the approver.
  mode: 'flag',
  // Human-type accounts that are really bots or service accounts (for example a CI user).
  agentAccounts: [],
  // Default lifetime of a new mandate, in days.
  defaultDays: 7,
  // When true, the person whose agent asked cannot countersign their own agent's request.
  requireSeparateApprover: false,
  // Post a comment on the work item when an agent asks for a countersign.
  commentOnRequests: true,
  // Workflow gate: also hold people while agent changes on the work item are unsigned.
  gateHoldsPeople: true,
};

export async function getSettings() {
  const stored = (await get(keys.settings())) || {};
  return { ...DEFAULT_SETTINGS, ...stored };
}

export async function saveSettings(patch) {
  const current = await getSettings();
  const next = { ...current };
  if (patch.mode && ['observe', 'flag'].includes(patch.mode)) next.mode = patch.mode;
  if (Array.isArray(patch.agentAccounts)) {
    next.agentAccounts = patch.agentAccounts
      .filter((a) => a && a.accountId)
      .map((a) => ({ accountId: String(a.accountId), displayName: String(a.displayName || a.accountId) }))
      .slice(0, 50);
  }
  if (patch.defaultDays !== undefined) {
    const d = Number(patch.defaultDays);
    if (Number.isFinite(d) && d >= 1 && d <= 365) next.defaultDays = Math.round(d);
  }
  if (patch.requireSeparateApprover !== undefined) next.requireSeparateApprover = Boolean(patch.requireSeparateApprover);
  if (patch.commentOnRequests !== undefined) next.commentOnRequests = Boolean(patch.commentOnRequests);
  if (patch.gateHoldsPeople !== undefined) next.gateHoldsPeople = Boolean(patch.gateHoldsPeople);
  await set(keys.settings(), next);
  return next;
}

// The Countersign app's own Jira account. Changes it makes are gateway executions.
export async function getAppAccount() {
  const hit = await get(keys.appAccount());
  if (hit?.accountId) return hit;
  try {
    const me = await jira('app', route`/rest/api/3/myself`);
    const value = { accountId: me.accountId, displayName: me.displayName || 'Countersign' };
    await set(keys.appAccount(), value);
    return value;
  } catch (err) {
    console.warn('could not resolve app account', err.message);
    return { accountId: null, displayName: 'Countersign' };
  }
}
