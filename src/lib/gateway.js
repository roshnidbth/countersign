// The Countersign gateway: the only path agents need to change Jira.
// Agents ask "may I?", act under a human mandate, and every execution is recorded with who authorized it.
import { route } from '@forge/api';
import {
  jira,
  getIssue,
  getTransitions,
  transitionIssue,
  editIssue,
  assignIssue,
  getUser,
  addComment,
} from './jira.js';
import { keys, set, del } from './store.js';
import { listMandates, useMandate } from './mandates.js';
import { pauseState, pauseWindows } from './pause.js';
import { evaluateAgentChange, delegateAgentId, VERDICT } from './engine.js';
import { normalizeIssue } from './ledger.js';
import { NEEDS } from './signrules.js';
import { noteSignOff } from './signoff.js';
import { uid, same, adfDoc, adfText, isIssueKey, GatewayError } from './util.js';

export const ACTIONS = ['transition', 'edit', 'assign', 'comment'];

// Jira changelog uses these names for the fields Countersign can edit.
const FIELD_ALIASES = {
  priority: 'priority',
  labels: 'labels',
  label: 'labels',
  summary: 'summary',
  title: 'summary',
  duedate: 'duedate',
  'due date': 'duedate',
  due: 'duedate',
  description: 'description',
  status: 'status',
  assignee: 'assignee',
};

export function normalizeAction(action) {
  const a = String(action || '').trim().toLowerCase();
  if (['transition', 'move', 'status'].includes(a)) return 'transition';
  if (['edit', 'update', 'set', 'change'].includes(a)) return 'edit';
  if (['assign', 'reassign'].includes(a)) return 'assign';
  if (['comment', 'reply', 'note'].includes(a)) return 'comment';
  return a;
}

export function normalizeField(field) {
  const f = String(field || '').trim().toLowerCase();
  return FIELD_ALIASES[f] || f;
}

function fieldsFor(action, field) {
  if (action === 'transition') return ['status'];
  if (action === 'assign') return ['assignee'];
  if (action === 'comment') return ['Comment'];
  return [normalizeField(field)];
}

// Resolves what a requested change means concretely (for example, the real target status name).
// `toId` is an assignee that was already settled when the request was made.
export async function resolveChange({ issueKey, action, field, value, toId = null }) {
  if (!isIssueKey(issueKey)) throw new GatewayError(`"${issueKey}" is not a Jira work item key like PROJ-123`);
  const key = String(issueKey).trim().toUpperCase();
  if (String(value ?? '').length > 30000) throw new GatewayError('That text is longer than Jira allows');
  const act = normalizeAction(action);
  if (!ACTIONS.includes(act)) {
    throw new GatewayError(`Unsupported action "${action}". Use one of: ${ACTIONS.join(', ')}`);
  }
  const issue = normalizeIssue(await getIssue(key, 'app'));
  const change = {
    issueKey: issue.key,
    issueId: issue.id,
    projectKey: issue.projectKey,
    capability: act,
    field: act === 'edit' ? normalizeField(field) : fieldsFor(act, field)[0],
    fieldId: act === 'edit' ? normalizeField(field) : null,
    from: null,
    to: value ?? null,
    ts: Date.now(),
  };
  if (act === 'edit' && !field) throw new GatewayError('Say which field to edit (for example priority, labels, summary, duedate)');
  if (act === 'transition' && same(issue.status, value)) {
    return { issue, change: { ...change, from: issue.status, to: issue.status, already: true } };
  }
  if (act === 'transition') {
    const transitions = await getTransitions(issue.key, 'app');
    const t =
      transitions.find((x) => same(x.to?.name, value)) ||
      transitions.find((x) => same(x.name, value));
    if (!t) {
      const options = [...new Set(transitions.map((x) => x.to?.name).filter(Boolean))];
      throw new GatewayError(
        `${issue.key} cannot move to "${value}" from ${issue.status}. Possible statuses: ${options.join(', ') || 'none'}`,
      );
    }
    change.to = t.to?.name || value;
    change.transitionId = t.id;
    change.toId = t.to?.id || null;
    change.toCategory = t.to?.statusCategory?.key || null;
    change.from = issue.status;
  }
  if (act === 'edit') {
    const current = {
      priority: issue.priority,
      summary: issue.summary,
      labels: issue.labels.join(' '),
    }[change.field];
    change.from = current ?? null;
    if (change.field === 'priority' && same(current, value)) change.already = true;
  }
  if (act === 'assign') {
    // Settled now, so the person who signs sees exactly who will get the work.
    const person = toId ? await getUser(toId) : value ? await findPerson(value) : null;
    if (toId && !person) throw new GatewayError(`${value} no longer has an account here`);
    change.from = issue.assignee?.displayName || null;
    change.to = person?.displayName || null;
    change.toId = person?.accountId || null;
  }
  return { issue, change };
}

export function alreadyThere(issue, change) {
  return change.capability === 'transition' ? `${issue.key} is already in ${issue.status}` : `${issue.key} already has ${issue.priority} priority`;
}

// `permissions` is what the person running the agent may do on this work item (see access.js).
export async function checkAuthorization({ issue, change, agentName, operator, permissions }) {
  const agentId = delegateAgentId(operator?.accountId, agentName);
  const [all, pause] = await Promise.all([listMandates(issue.projectKey), pauseState(issue.projectKey)]);
  const mandates = all.filter((m) => m.state === 'active');
  const res = evaluateAgentChange(agentId, change, mandates, { strictUses: true, pauses: pauseWindows(pause) });
  const operatorCanDoIt = Boolean(permissions[NEEDS[change.capability]]);
  return {
    allowed: res.verdict === VERDICT.MANDATED && operatorCanDoIt,
    paused: Boolean(res.paused),
    verdict: res.verdict,
    reason: res.paused || operatorCanDoIt ? res.reason : 'The person operating this agent does not have permission to do this in Jira',
    mandate: res.mandate,
    agentId,
    issue,
    change,
  };
}

// Executes a change as the Countersign app and records who authorized it.
export async function execute({ issue, change, value, agent, mandate, requestId = null, approvedBy = null, channel, seen = null }) {
  const ts = Date.now();
  const record = {
    id: uid('G'),
    kind: 'perform',
    ts,
    issueKey: issue.key,
    projectKey: issue.projectKey,
    action: change.capability,
    field: change.field,
    value: value ?? change.to,
    fields: fieldsFor(change.capability, change.field),
    agentId: agent.agentId,
    agentName: agent.agentName,
    agentKind: agent.agentKind || 'delegate',
    delegateOf: agent.delegateOf || null,
    delegateName: agent.delegateName || null,
    channel: channel || agent.channel || 'agent',
    mandateId: mandate?.id || null,
    mandateSnapshot: mandate
      ? {
          id: mandate.id,
          grantedByName: mandate.grantedByName,
          grantedBy: mandate.grantedBy,
          reason: mandate.reason,
          contextUrl: mandate.contextUrl,
          expiresAt: mandate.expiresAt,
          capabilities: mandate.capabilities,
          issueKey: mandate.issueKey,
          projectKey: mandate.projectKey,
        }
      : null,
    requestId,
    approvedBy: approvedBy?.accountId || null,
    approvedByName: approvedBy?.displayName || null,
    seen, // what the signer was shown when they signed
    status: 'executing',
  };
  const key = keys.gateway(issue.projectKey, issue.key, ts, record.id);
  await set(key, record); // written first, so the change can never appear unexplained
  try {
    const detail = await applyChange(issue, change, value, record);
    record.status = 'done';
    record.detail = detail;
    await set(key, record);
    if (mandate) await useMandate(mandate);
    if (!requestId) await noteSignOff(issue.key); // a signed request is noted once its answer is stored
    return record;
  } catch (err) {
    record.status = 'failed';
    record.error = err.userMessage || err.message;
    await set(key, record);
    throw err instanceof GatewayError ? err : new GatewayError(`Jira refused the change: ${record.error}`);
  }
}

// Finds one person by name, email or account ID. A signature must never cover "one of several people called Sam".
async function findPerson(query) {
  if (/^[0-9a-f]{24}$|^\d+:[0-9a-f-]{20,}$/i.test(String(query))) {
    const known = await getUser(String(query));
    if (known?.accountId) return known;
  }
  const res = await jira('app', route`/rest/api/3/user/search?query=${query}&maxResults=20`);
  const people = (res || []).filter((u) => u.accountType === 'atlassian' && u.active !== false);
  const exact = people.filter((u) => same(u.displayName, query) || same(u.emailAddress, query));
  if (exact.length === 1) return exact[0];
  if (people.length === 1) return people[0];
  if (!people.length) throw new GatewayError(`No Jira user matches "${query}"`);
  throw new GatewayError(`More than one person matches "${query}". Give their full name or email address`);
}

async function applyChange(issue, change, value, record) {
  switch (change.capability) {
    case 'transition':
      // The workflow gate only lets Countersign's own account through with a pass for this exact move.
      await set(keys.pass(issue.key), { issueKey: issue.key, to: change.to, toId: change.toId || null, ts: Date.now(), kind: 'signed', recordId: record.id });
      try {
        await transitionIssue(issue.key, change.transitionId, 'app');
      } finally {
        await del(keys.pass(issue.key));
      }
      return `Moved ${issue.key} to ${change.to}`;
    case 'assign': {
      await assignIssue(issue.key, change.toId || null, 'app');
      return change.toId ? `Assigned ${issue.key} to ${change.to}` : `Unassigned ${issue.key}`;
    }
    case 'comment': {
      const doc = adfDoc([
        [adfText(String(value || ''))],
        [
          adfText(
            `— ${record.agentName}${record.delegateName ? ` (operated by ${record.delegateName})` : ''}, via Countersign${
              record.approvedByName ? `, countersigned by ${record.approvedByName}` : record.mandateSnapshot ? `, under ${record.mandateSnapshot.grantedByName}'s mandate` : ''
            }`,
            [{ type: 'em' }],
          ),
        ],
      ]);
      await addComment(issue.key, doc, 'app');
      return `Commented on ${issue.key}`;
    }
    case 'edit': {
      const field = change.field;
      let payload;
      if (field === 'priority') payload = { fields: { priority: { name: String(value) } } };
      else if (field === 'labels') {
        const ops = String(value || '')
          .split(/[\s,]+/)
          .filter(Boolean)
          .map((l) => (l.startsWith('-') ? { remove: l.slice(1) } : { add: l.replace(/^\+/, '') }));
        payload = { update: { labels: ops } };
      } else if (field === 'summary') payload = { fields: { summary: String(value) } };
      else if (field === 'duedate') payload = { fields: { duedate: String(value) } };
      else if (field === 'description') payload = { fields: { description: adfDoc([[adfText(String(value))]]) } };
      else payload = { fields: { [field]: value } };
      await editIssue(issue.key, payload, 'app');
      return `Updated ${field} on ${issue.key}`;
    }
    default:
      throw new GatewayError(`Unsupported action ${change.capability}`);
  }
}

// Records an agent change that went around the gateway (used by the demo's simulated rogue bot).
export async function recordBypass({ issue, fields, agent, note }) {
  const ts = Date.now();
  const record = {
    id: uid('B'),
    kind: 'bypass',
    ts,
    issueKey: issue.key,
    projectKey: issue.projectKey,
    fields,
    agentId: agent.agentId,
    agentName: agent.agentName,
    agentKind: agent.agentKind || 'delegate',
    delegateOf: agent.delegateOf || null,
    delegateName: agent.delegateName || null,
    channel: 'direct',
    note: note || null,
    status: 'done',
  };
  await set(keys.gateway(issue.projectKey, issue.key, ts, record.id), record);
  return record;
}
