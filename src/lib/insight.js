// What a person should know before they sign, and what their past signatures suggest.
// Pure functions, no Forge imports, so they can be unit tested with plain Node.
import { same, DAY } from './util.js';
import { covers } from './engine.js';

// ---------- an agent's record here ----------

const isAgents = (agentId, agentName) => (x) => (x.agentId ? x.agentId === agentId : Boolean(agentName) && x.agentName === agentName);

export function trackRecord(agent, { requests = [], gateway = [], reviews = [] } = {}) {
  const mine = isAgents(agent.agentId, agent.agentName);
  const asked = requests.filter(mine);
  return {
    asked: asked.length,
    signed: asked.filter((r) => r.status === 'approved').length,
    declined: asked.filter((r) => r.status === 'denied').length,
    made: gateway.filter((g) => mine(g) && g.kind === 'perform' && g.status === 'done').length,
    reverted: reviews.filter((v) => mine(v) && v.decision === 'reverted').length,
  };
}

// ---------- the brief: what the signer should see ----------

// Open work on either side of a "blocks" link, and open subtasks.
export function linkFacts(fields = {}) {
  const blockers = [];
  const waiting = [];
  const isOpen = (i) => i?.fields?.status?.statusCategory?.key !== 'done';
  for (const l of fields.issuelinks || []) {
    if (!/block/i.test(`${l.type?.name || ''} ${l.type?.inward || ''}`)) continue;
    if (l.inwardIssue && isOpen(l.inwardIssue)) blockers.push({ key: l.inwardIssue.key, status: l.inwardIssue.fields?.status?.name || null });
    if (l.outwardIssue && isOpen(l.outwardIssue)) waiting.push({ key: l.outwardIssue.key, status: l.outwardIssue.fields?.status?.name || null });
  }
  return { blockers, waiting, openSubtasks: (fields.subtasks || []).filter(isOpen).map((s) => s.key) };
}

function keysText(list, max = 3) {
  const k = list.map((x) => x.key || x);
  if (k.length === 1) return k[0];
  if (k.length <= max) return `${k.slice(0, -1).join(', ')} and ${k[k.length - 1]}`;
  return `${k.slice(0, max - 1).join(', ')} and ${k.length - max + 1} more`;
}

const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

function dayOf(date) {
  const m = /^(\d{4})-(\d{2})-(\d{2})/.exec(String(date || ''));
  return m ? { ts: Date.UTC(+m[1], +m[2] - 1, +m[3]), text: `${+m[3]} ${MONTHS[+m[2] - 1]}` } : null;
}

function releaseText(version, now) {
  const due = dayOf(version.releaseDate);
  if (!due) return { tone: 'info', text: `Ships in ${version.name}.` };
  const days = Math.round((due.ts - Math.floor(now / DAY) * DAY) / DAY);
  if (days < 0) return { tone: 'warn', text: `Ships in ${version.name}, which was due on ${due.text}.` };
  const when = days === 0 ? 'today' : days === 1 ? 'tomorrow' : days <= 14 ? `in ${days} days (${due.text})` : `on ${due.text}`;
  return { tone: 'info', text: `Ships in ${version.name}, due ${when}.` };
}

function recordText(name, t) {
  if (!t.made && !t.signed && !t.declined && !t.reverted) return { tone: 'info', text: `First time ${name} has asked for anything here.` };
  const parts = [`${t.made} signed change${t.made === 1 ? '' : 's'} here`];
  if (t.declined) parts.push(`${t.declined} declined`);
  parts.push(t.reverted ? `${t.reverted} reverted` : 'none reverted');
  return { tone: t.reverted + t.declined > t.made ? 'warn' : 'info', text: `${name}’s record: ${parts.join(', ')}.` };
}

const CLOSED = /^(done|closed|resolved|released|complete[d]?|shipped)$/i;

// Facts from Jira and the Teamwork Graph that bear on one request, most important first.
export function buildBrief({ request, fields = null, record = null, unsigned = 0, now = Date.now() }) {
  const items = [];
  const add = (tone, kind, text) => items.push({ tone, kind, text });
  const moving = request.action === 'transition';
  const closing = moving && (request.toCategory ? request.toCategory === 'done' : CLOSED.test(String(request.to || '')));
  if (fields) {
    const status = fields.status?.name;
    if (moving && status && same(status, request.to)) add('warn', 'already', `${request.issueKey} is already in ${status}, so there is nothing left to sign.`);
    else if (moving && status && request.from && !same(status, request.from)) {
      add('warn', 'changed', `${request.issueKey} has moved since the agent asked: it was ${request.from}, now it is ${status}.`);
    }
    if (request.action === 'edit' && same(request.field, 'priority') && fields.priority?.name && same(fields.priority.name, request.value)) {
      add('warn', 'already', `${request.issueKey} already has ${fields.priority.name} priority, so there is nothing left to sign.`);
    }
    const { blockers, waiting, openSubtasks } = linkFacts(fields);
    if (closing && blockers.length) {
      add('warn', 'blocked', `Still blocked by ${keysText(blockers)}, which ${blockers.length === 1 ? 'is' : 'are'} not done.`);
    } else if (blockers.length) add('info', 'blocked', `Blocked by ${keysText(blockers)}.`);
    if (closing && openSubtasks.length) {
      add('warn', 'subtasks', `${openSubtasks.length} subtask${openSubtasks.length === 1 ? ' is' : 's are'} still open: ${keysText(openSubtasks)}.`);
    }
    if (unsigned) add('warn', 'unsigned', `${unsigned} earlier agent change${unsigned === 1 ? '' : 's'} here still ${unsigned === 1 ? 'has' : 'have'} no signature.`);
    if (waiting.length) add('info', 'waiting', closing ? `Closing it unblocks ${keysText(waiting)}.` : `${keysText(waiting)} ${waiting.length === 1 ? 'is' : 'are'} waiting on it.`);
    const version = (fields.fixVersions || []).find((v) => !v.released) || (fields.fixVersions || [])[0];
    if (version) {
      const r = releaseText(version, now);
      add(r.tone, 'release', r.text);
    }
  }
  const goal = (request.goals || [])[0];
  if (goal?.name) add('info', 'goal', `Counts toward the goal “${goal.name}”${goal.ownerName ? `, owned by ${goal.ownerName}` : ''}.`);
  if (record) {
    const r = recordText(request.agentName, record);
    add(r.tone, 'record', r.text);
  }
  return [...items.filter((i) => i.tone === 'warn'), ...items.filter((i) => i.tone !== 'warn')].slice(0, 6);
}

// ---------- earned trust ----------

const WHAT = {
  transition: (v) => `move work to ${v}`,
  edit: (v) => `edit ${v}`,
  assign: () => 'assign work',
  comment: () => 'comment',
};

const people = (names) => (names.length === 1 ? names[0] : `${names.slice(0, -1).join(', ')} and ${names[names.length - 1]}`);

// Turns a run of identical signatures into a mandate someone can grant with one more, and points at
// standing mandates whose agent has had changes reverted since. People decide; nothing is automatic.
export function suggestMandates({ projectKey, requests = [], mandates = [], reviews = [], now = Date.now(), min = 3, windowDays = 30 }) {
  const since = now - windowDays * DAY;
  const groups = new Map();
  for (const r of requests) {
    if (!['approved', 'denied'].includes(r.status) || (r.decidedAt || 0) < since || !WHAT[r.action]) continue;
    const value = r.action === 'transition' ? r.to : r.action === 'edit' ? r.field : '';
    const key = `${r.agentId}|${r.action}|${String(value || '').toLowerCase()}`;
    if (!groups.has(key)) groups.set(key, { key, value, action: r.action, agent: r, list: [] });
    groups.get(key).list.push(r);
  }
  const active = mandates.filter((m) => m.state === 'active');
  const out = [];
  for (const g of groups.values()) {
    // Taking a mandate back starts the count again: never suggest what someone just revoked.
    const takenBack = Math.max(
      0,
      ...mandates
        .filter((m) => m.revokedAt && !m.maxUses && m.agentId === g.agent.agentId)
        .filter((m) => covers(m, { projectKey, capability: g.action, field: g.action === 'edit' ? g.value : null, to: g.value, ts: m.createdAt }).ok)
        .map((m) => m.revokedAt),
    );
    const latest = g.list.filter((r) => r.decidedAt > takenBack).sort((a, b) => b.decidedAt - a.decidedAt);
    const stop = latest.findIndex((r) => r.status === 'denied');
    const run = stop === -1 ? latest : latest.slice(0, stop);
    if (run.length < min) continue;
    const start = run[run.length - 1].decidedAt;
    const mine = isAgents(g.agent.agentId, g.agent.agentName);
    if (reviews.some((v) => mine(v) && v.decision === 'reverted' && v.ts >= start)) continue;
    const change = { projectKey, capability: g.action, field: g.action === 'edit' ? g.value : null, to: g.value, ts: now };
    if (active.some((m) => m.agentId === g.agent.agentId && !m.issueKey && !m.maxUses && covers(m, change).ok)) continue;
    const signers = [...new Set(run.map((r) => r.decidedByName).filter(Boolean))];
    out.push({
      id: `grant:${g.key}:${run.length}`,
      kind: 'grant',
      agentId: g.agent.agentId,
      agentName: g.agent.agentName,
      agentKind: g.agent.agentKind,
      delegateOf: g.agent.delegateOf || null,
      delegateName: g.agent.delegateName || null,
      capability: g.action,
      value: g.value || null,
      count: run.length,
      signers,
      text: `${people(signers) || 'People'} signed this ${run.length} times in a row: ${g.agent.agentName} may ${WHAT[g.action](g.value)}.`,
      reason: `Earned: signed ${run.length} times in a row by ${people(signers) || 'the team'}`,
    });
  }
  for (const m of active) {
    if (m.maxUses) continue;
    const mine = isAgents(m.agentId, m.agentName);
    const bad = reviews.filter((v) => mine(v) && v.decision === 'reverted' && v.ts >= Math.max(since, m.createdAt || 0));
    if (!bad.length) continue;
    out.push({
      id: `revoke:${m.id}:${bad.length}`,
      kind: 'revoke',
      mandateId: m.id,
      agentName: m.agentName,
      count: bad.length,
      text: `${bad.length === 1 ? 'A change' : `${bad.length} changes`} by ${m.agentName} ${bad.length === 1 ? 'was' : 'were'} reverted since it got a mandate.`,
    });
  }
  return out.sort((a, b) => (a.kind === b.kind ? b.count - a.count : a.kind === 'revoke' ? -1 : 1)).slice(0, 4);
}
