// Countersign's own audit trail: who granted, approved, denied, revoked or reviewed what.
// Mandates are themselves "go" decisions, so they get a chain of custody too.
import { keys, set, list, get } from './store.js';
import { uid } from './util.js';

export async function recordAudit(event) {
  const ts = Date.now();
  const id = uid('E');
  const value = { id, ts, ...event };
  try {
    await set(keys.audit(ts, id), value);
  } catch (err) {
    console.warn('audit write failed', err.message);
  }
  return value;
}

export async function listAudit({ projectKey, max = 200 } = {}) {
  const rows = await list(keys.auditPrefix(), 2000);
  const values = rows.map((r) => r.value).filter((e) => !projectKey || e.projectKey === projectKey);
  return values.sort((a, b) => b.ts - a.ts).slice(0, max);
}

// Registry of agents seen per project, so people can grant mandates by picking from a list.
// The whole id, never shortened: two agents run by the same person differ only at the end.
const agentKey = (agentId) => String(agentId).toLowerCase().replace(/[^a-z0-9]+/g, '-').slice(0, 300);

export async function rememberAgent(projectKey, agent) {
  if (!projectKey || !agent?.agentId) return;
  const key = keys.agent(projectKey, agentKey(agent.agentId));
  const prev = (await get(key)) || {};
  const value = {
    agentId: agent.agentId,
    agentName: agent.agentName || prev.agentName || 'Agent',
    agentKind: agent.agentKind || prev.agentKind || 'agent',
    delegateOf: agent.delegateOf ?? prev.delegateOf ?? null,
    delegateName: agent.delegateName ?? prev.delegateName ?? null,
    channel: agent.channel || prev.channel || null,
    firstSeen: prev.firstSeen || Date.now(),
    lastSeen: Date.now(),
  };
  try {
    await set(key, value);
  } catch (err) {
    console.warn('agent registry write failed', err.message);
  }
}

export async function listKnownAgents(projectKey) {
  const rows = await list(keys.agentPrefix(projectKey), 500);
  const byId = new Map();
  for (const { value } of rows) {
    const seen = byId.get(value.agentId);
    if (!seen || (seen.lastSeen || 0) < (value.lastSeen || 0)) byId.set(value.agentId, value);
  }
  return [...byId.values()].sort((a, b) => b.lastSeen - a.lastSeen);
}
