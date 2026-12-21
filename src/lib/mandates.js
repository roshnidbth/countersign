import { keys, get, set, listValues } from './store.js';
import { uid, DAY, toList, clampText, slug } from './util.js';
import { CAPABILITIES, mandateState } from './engine.js';
import { recordAudit } from './audit.js';

export async function listMandates(projectKey) {
  const all = await listValues(keys.mandatePrefix(projectKey), 1000);
  const now = Date.now();
  return all
    .map((m) => ({ ...m, state: mandateState(m, now) }))
    .sort((a, b) => b.createdAt - a.createdAt);
}

export async function getMandate(projectKey, id) {
  return get(keys.mandate(projectKey, id));
}

// Creates a mandate. `grantor` must come from the Forge context (never from an LLM input).
export async function createMandate(input, grantor, { source = 'manual', requestId = null } = {}) {
  if (!grantor?.accountId) throw new Error('Only a signed-in person can grant a mandate');
  const projectKey = String(input.projectKey || '').toUpperCase();
  if (!projectKey) throw new Error('Choose a project for the mandate');
  if (!input.agentId || !input.agentName) throw new Error('Choose which agent the mandate is for');
  const capabilities = toList(input.capabilities).filter((c) => CAPABILITIES.includes(c));
  if (!capabilities.length) throw new Error('Pick at least one thing the agent may do');
  const days = Number(input.days ?? 7);
  const now = Date.now();
  const expiresAt = input.expiresAt
    ? Number(input.expiresAt)
    : now + Math.max(1 / 24, Math.min(365, Number.isFinite(days) ? days : 7)) * DAY;
  const mandate = {
    id: uid('M'),
    agentId: String(input.agentId),
    agentName: clampText(input.agentName, 80),
    agentKind: input.agentKind || 'agent',
    delegateOf: input.delegateOf || null,
    delegateName: input.delegateName || null,
    projectKey,
    issueKey: input.issueKey ? String(input.issueKey).toUpperCase() : null,
    capabilities,
    fields: toList(input.fields),
    statuses: toList(input.statuses),
    reason: clampText(input.reason || '', 500),
    contextUrl: input.contextUrl ? clampText(input.contextUrl, 500) : null,
    grantedBy: grantor.accountId,
    grantedByName: grantor.displayName || 'A teammate',
    createdAt: now,
    expiresAt,
    maxUses: input.maxUses ? Number(input.maxUses) : null,
    uses: 0,
    revokedAt: null,
    revokedBy: null,
    revokedByName: null,
    source,
    requestId,
  };
  await set(keys.mandate(projectKey, mandate.id), mandate);
  await recordAudit({
    type: 'mandate.granted',
    projectKey,
    issueKey: mandate.issueKey,
    byAccountId: grantor.accountId,
    byName: mandate.grantedByName,
    subject: mandate.agentName,
    detail: describeMandate(mandate),
    mandateId: mandate.id,
  });
  return { ...mandate, state: 'active' };
}

export async function revokeMandate(projectKey, id, by) {
  const m = await get(keys.mandate(projectKey, id));
  if (!m) throw new Error('Mandate not found');
  if (m.revokedAt) return m;
  m.revokedAt = Date.now();
  m.revokedBy = by.accountId;
  m.revokedByName = by.displayName || 'A teammate';
  await set(keys.mandate(projectKey, id), m);
  await recordAudit({
    type: 'mandate.revoked',
    projectKey,
    issueKey: m.issueKey,
    byAccountId: by.accountId,
    byName: m.revokedByName,
    subject: m.agentName,
    detail: describeMandate(m),
    mandateId: m.id,
  });
  return { ...m, state: 'revoked' };
}

export async function useMandate(mandate) {
  const m = await get(keys.mandate(mandate.projectKey, mandate.id));
  if (!m) return;
  m.uses = (m.uses || 0) + 1;
  m.lastUsedAt = Date.now();
  await set(keys.mandate(m.projectKey, m.id), m);
}

export function describeMandate(m) {
  const what = m.capabilities
    .map((c) => {
      if (c === 'transition') return m.statuses?.length ? `move work to ${m.statuses.join(' / ')}` : 'move work between statuses';
      if (c === 'edit') return m.fields?.length ? `edit ${m.fields.join(', ')}` : 'edit fields';
      if (c === 'assign') return 'assign work';
      if (c === 'comment') return 'comment';
      if (c === 'create') return 'create work items';
      return c;
    })
    .join(', ');
  const scope = m.issueKey ? m.issueKey : `project ${m.projectKey}`;
  const limit = m.maxUses ? ` (${m.maxUses} use${m.maxUses === 1 ? '' : 's'})` : '';
  return `${m.agentName} may ${what} in ${scope}${limit}`;
}

export function mandateAgentSlug(agentId) {
  return slug(agentId);
}
