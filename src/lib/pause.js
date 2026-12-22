// The stop button. Pausing a project suspends every mandate in it at once: agents can still ask,
// but nothing an agent does is authorized until a person resumes them.
import { keys, get, set } from './store.js';
import { recordAudit } from './audit.js';
import { clampText } from './util.js';

export { pauseWindows } from './pause-rules.js';

const KEEP = 50;

export async function pauseState(projectKey) {
  const p = (await get(keys.pause(projectKey))) || {};
  return { active: p.active || null, windows: p.windows || [] };
}

export async function pauseAgents(projectKey, reason, by) {
  const state = await pauseState(projectKey);
  if (state.active) return state;
  const active = { from: Date.now(), by: by.accountId, byName: by.displayName || 'A teammate', reason: clampText(reason || '', 200) };
  const next = { ...state, active };
  await set(keys.pause(projectKey), next);
  await recordAudit({
    type: 'agents.paused',
    projectKey,
    byAccountId: by.accountId,
    byName: active.byName,
    subject: `every agent in ${projectKey}`,
    detail: active.reason,
  });
  return next;
}

export async function resumeAgents(projectKey, by) {
  const state = await pauseState(projectKey);
  if (!state.active) return state;
  const closed = { ...state.active, to: Date.now(), resumedByName: by.displayName || 'A teammate' };
  const next = { active: null, windows: [...state.windows, closed].slice(-KEEP) };
  await set(keys.pause(projectKey), next);
  await recordAudit({
    type: 'agents.resumed',
    projectKey,
    byAccountId: by.accountId,
    byName: closed.resumedByName,
    subject: `agents in ${projectKey}`,
    detail: state.active.reason ? `Paused for: ${state.active.reason}` : '',
  });
  return next;
}
