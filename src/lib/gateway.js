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
  addComment,
  myIssuePermissions,
} from './jira.js';
import { keys, set, get, del } from './store.js';
import { listMandates, useMandate } from './mandates.js';
import { pauseState, pauseWindows } from './pause.js';
import { evaluateAgentChange, delegateAgentId, VERDICT, capabilityOf } from './engine.js';
import { normalizeIssue } from './ledger.js';
import { uid, same, adfDoc, adfText, isIssueKey } from './util.js';

export const ACTIONS = ['transition', 'edit', 'assign', 'comment'];

export class GatewayError extends Error {
  constructor(message) {
    super(message);
    this.userMessage = message;
  }
}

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
export async function resolveChange({ issueKey, action, field, value }) {
  if (!isIssueKey(issueKey)) throw new GatewayError(`"${issueKey}" is not a Jira work item key like PROJ-123`);
  const key = String(issueKey).trim().toUpperCase();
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
  }
  return { issue, change };
}

export async function checkAuthorization({ issueKey, action, field, value, agentName, operator }) {
  const { issue, change } = await resolveChange({ issueKey, action, field, value });
  const agentId = delegateAgentId(operator?.accountId, agentName);
  const [all, pause] = await Promise.all([listMandates(issue.projectKey), pauseState(issue.projectKey)]);
  const mandates = all.filter((m) => m.state === 'active');
  const res = evaluateAgentChange(agentId, change, mandates, { strictUses: true, pauses: pauseWindows(pause) });
  let operatorCanDoIt = null;
  if (operator?.accountId && operator.canUseAsUser !== false) {
    try {
      const perms = await myIssuePermissions(issue.key, ['EDIT_ISSUES', 'TRANSITION_ISSUES', 'ASSIGN_ISSUES', 'ADD_COMMENTS']);
      const needed = { transition: 'TRANSITION_ISSUES', edit: 'EDIT_ISSUES', assign: 'ASSIGN_ISSUES', comment: 'ADD_COMMENTS' }[
        change.capability
      ];
      operatorCanDoIt = perms[needed];
    } catch {
      operatorCanDoIt = null; // asUser is not always available (for example from some MCP clients)
    }
  }
  return {
    allowed: res.verdict === VERDICT.MANDATED && operatorCanDoIt !== false,
    paused: Boolean(res.paused),
    verdict: res.verdict,
    reason: res.paused ? res.reason : operatorCanDoIt === false ? 'The person operating this agent does not have permission to do this in Jira' : res.reason,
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
    return record;
  } catch (err) {
    record.status = 'failed';
    record.error = err.userMessage || err.message;
    await set(key, record);
    throw err instanceof GatewayError ? err : new GatewayError(`Jira refused the change: ${record.error}`);
  }
}

async function findAccountId(query) {
  if (/^[0-9a-f]{24}$|^\d+:[0-9a-f-]{20,}$/i.test(String(query))) return String(query);
  const res = await jira('app', route`/rest/api/3/user/search?query=${query}&maxResults=5`);
  const human = (res || []).find((u) => u.accountType === 'atlassian');
  if (!human) throw new GatewayError(`No Jira user matches "${query}"`);
  return human.accountId;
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
      const accountId = value ? await findAccountId(value) : null;
      await assignIssue(issue.key, accountId, 'app');
      return accountId ? `Assigned ${issue.key}` : `Unassigned ${issue.key}`;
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

export async function getGatewayRecord(projectKey, issueKey, ts, id) {
  return get(keys.gateway(projectKey, issueKey, ts, id));
}

export { capabilityOf };
