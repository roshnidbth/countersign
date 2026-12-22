// The Countersign verdict engine.
// Pure functions: given Jira change history, mandates and gateway records, decide for every
// change who pressed go. No Forge imports here so it can be unit tested with plain Node.
import { same, slug, DAY } from './util.js';

export const VERDICT = {
  HUMAN: 'human',
  COUNTERSIGNED: 'countersigned', // executed by Countersign's gateway under a mandate
  MANDATED: 'mandated', // an agent acted directly, and a human mandate covered it
  SUPERVISED: 'supervised', // a built-in agent acted while a person was working with it in a chat
  OUT_OF_SCOPE: 'out-of-scope', // the agent had a mandate, but not for this
  UNMANDATED: 'unmandated', // no human authorized this agent change
  SYSTEM: 'system',
};

export const NEEDS_REVIEW = new Set([VERDICT.UNMANDATED, VERDICT.OUT_OF_SCOPE]);
export const AUTHORIZED = new Set([VERDICT.COUNTERSIGNED, VERDICT.MANDATED, VERDICT.SUPERVISED]);

// ---------- identities ----------

export function delegateAgentId(accountId, agentName) {
  return `delegate:${accountId || 'unknown'}:${slug(agentName || 'agent')}`;
}

// The account that operates a delegate agent. Account IDs can contain a colon; the agent's name never does.
export function operatorOf(agentId) {
  const id = String(agentId || '');
  return id.startsWith('delegate:') ? id.slice('delegate:'.length, id.lastIndexOf(':')) : null;
}

export function agentKindLabel(kind) {
  switch (kind) {
    case 'automation':
      return 'Automation rule';
    case 'app':
      return 'App';
    case 'service':
      return 'Service account';
    case 'delegate':
      return 'AI agent';
    default:
      return 'Agent';
  }
}

// Classifies a Jira author object ({ accountId, accountType, displayName }).
export function classifyActor(author, { appAccountId, agentAccounts = [] } = {}) {
  if (!author || !author.accountId) {
    return { id: 'jira-system', name: 'Jira', type: 'system', kind: 'system' };
  }
  const base = {
    id: author.accountId,
    name: author.displayName || 'Unknown',
    avatar: author.avatarUrls?.['24x24'] || null,
  };
  if (appAccountId && author.accountId === appAccountId) {
    return { ...base, name: 'Countersign', type: 'countersign', kind: 'countersign' };
  }
  if (agentAccounts.some((a) => a.accountId === author.accountId)) {
    return { ...base, type: 'agent', kind: 'service' };
  }
  if (author.accountType === 'app') {
    const kind = /automation/i.test(author.displayName || '') ? 'automation' : 'app';
    return { ...base, type: 'agent', kind };
  }
  return { ...base, type: 'human', kind: author.accountType === 'customer' ? 'customer' : 'human' };
}

// ---------- capabilities ----------

export const CAPABILITIES = ['transition', 'edit', 'assign', 'comment', 'create'];

export function capabilityOf(fieldName, fieldId) {
  const f = String(fieldId || fieldName || '').toLowerCase();
  const n = String(fieldName || '').toLowerCase();
  if (f === 'status' || n === 'status') return 'transition';
  if (f === 'assignee' || n === 'assignee') return 'assign';
  if (n === 'comment') return 'comment';
  if (n === 'work item' || n === 'issue created') return 'create';
  return 'edit';
}

export function describeChange(entry) {
  const field = entry.field || 'field';
  switch (entry.capability) {
    case 'transition':
      return `moved it from ${entry.from || '—'} to ${entry.to || '—'}`;
    case 'assign':
      return entry.to ? `assigned it to ${entry.to}` : 'unassigned it';
    case 'comment':
      return 'commented';
    case 'create':
      return 'created the work item';
    default:
      if (!entry.from && entry.to) return `set ${field} to ${entry.to}`;
      if (entry.from && !entry.to) return `cleared ${field} (was ${entry.from})`;
      return `changed ${field} from ${entry.from || '—'} to ${entry.to || '—'}`;
  }
}

// ---------- mandates ----------

export function mandateState(m, at = Date.now()) {
  if (m.revokedAt && m.revokedAt <= at) return 'revoked';
  if (m.expiresAt && m.expiresAt < at) return 'expired';
  if (m.maxUses && (m.uses || 0) >= m.maxUses) return 'used';
  if (m.createdAt && m.createdAt > at) return 'pending';
  return 'active';
}

function fieldMatches(list, change) {
  if (!list || list.length === 0) return true;
  return list.some((f) => same(f, change.field) || (change.fieldId && same(f, change.fieldId)));
}

function statusMatches(list, change) {
  if (!list || list.length === 0) return true;
  return list.some((s) => same(s, change.to));
}

const DOING = { transition: 'moving work between statuses', edit: 'editing fields', assign: 'assigning work', comment: 'commenting' };

// Does mandate `m` cover `change` at time `change.ts`? Returns { ok, reason }.
// `strictUses` is used for live gateway checks; historic ledger checks ignore use counts.
export function covers(m, change, { strictUses = false } = {}) {
  if (m.projectKey && change.projectKey && !same(m.projectKey, change.projectKey)) {
    return { ok: false, reason: `mandate is for project ${m.projectKey}` };
  }
  if (m.issueKey && change.issueKey && !same(m.issueKey, change.issueKey)) {
    return { ok: false, reason: `mandate only covers ${m.issueKey}` };
  }
  const ts = change.ts ?? Date.now();
  if (m.createdAt && ts < m.createdAt - 1000) return { ok: false, reason: 'mandate was granted after this change' };
  if (m.revokedAt && ts >= m.revokedAt) return { ok: false, reason: 'mandate had been revoked' };
  if (m.expiresAt && ts > m.expiresAt) return { ok: false, reason: 'mandate had expired' };
  if (strictUses && isSpent(m)) return { ok: false, reason: 'mandate was already used' };
  const caps = m.capabilities || [];
  if (!caps.includes(change.capability)) {
    return { ok: false, reason: `mandate does not allow ${DOING[change.capability] || change.capability}` };
  }
  if (change.capability === 'edit' && !fieldMatches(m.fields, change)) {
    return { ok: false, reason: `mandate does not allow editing ${change.field}` };
  }
  if (change.capability === 'transition' && !statusMatches(m.statuses, change)) {
    return { ok: false, reason: `mandate does not allow moving to ${change.to}` };
  }
  return { ok: true, reason: 'covered' };
}

const isSpent = (m) => Boolean(m.maxUses && (m.uses || 0) >= m.maxUses);
const inForceAt = (m, ts) => !(m.createdAt && ts < m.createdAt - 1000) && !(m.revokedAt && ts >= m.revokedAt) && !(m.expiresAt && ts > m.expiresAt);

// The pause in force at time `ts`, if any. Pauses are { from, to|null, byName, reason }.
export function pauseAt(pauses, ts = Date.now()) {
  return (pauses || []).find((p) => ts >= p.from && (!p.to || ts < p.to)) || null;
}

// Evaluates an agent change against all mandates. Returns { verdict, mandate, reason }.
// While agents are paused no mandate counts.
export function evaluateAgentChange(agentId, change, mandates, opts = {}) {
  const pause = pauseAt(opts.pauses, change.ts ?? Date.now());
  if (pause) {
    return {
      verdict: VERDICT.UNMANDATED,
      mandate: null,
      paused: true,
      reason: `Agents were paused by ${pause.byName || 'a teammate'}${pause.reason ? ` (${pause.reason})` : ''}`,
    };
  }
  const ts = change.ts ?? Date.now();
  let best = null; // the mandate in force that came closest
  let lapsed = null; // why a mandate that would have covered this change did not count
  for (const m of mandates.filter((x) => x.agentId === agentId)) {
    const res = covers(m, change, opts);
    if (res.ok) return { verdict: VERDICT.MANDATED, mandate: m, reason: 'Covered by a mandate' };
    if (inForceAt(m, ts) && !isSpent(m)) {
      // Prefer explaining the mandate that came closest (same issue/project scope).
      if (!best || (m.issueKey && same(m.issueKey, change.issueKey))) best = { m, reason: res.reason };
    } else if (!lapsed && covers({ ...m, createdAt: null, revokedAt: null, expiresAt: null }, change).ok) {
      lapsed = res.reason;
    }
  }
  if (best) {
    return { verdict: VERDICT.OUT_OF_SCOPE, mandate: best.m, reason: `This agent has a mandate, but ${best.reason.replace(/^mandate /, 'it ')}` };
  }
  // A mandate that was revoked, expired, used up or not yet signed is no mandate at all.
  return { verdict: VERDICT.UNMANDATED, mandate: null, reason: lapsed ? `Its ${lapsed}` : 'No human has granted this agent a mandate here' };
}

// ---------- gateway matching ----------

const MATCH_WINDOW = 5 * 60 * 1000;

// Finds the gateway record that explains a change made by the Countersign app account.
export function matchGateway(entry, records, used = new Set()) {
  let best = null;
  let bestDelta = Infinity;
  for (const g of records) {
    if (used.has(g.id)) continue;
    if (!same(g.issueKey, entry.issueKey)) continue;
    const fields = g.fields || [];
    const fieldOk = fields.some((f) => same(f, entry.field) || (entry.fieldId && same(f, entry.fieldId)));
    if (!fieldOk) continue;
    const delta = Math.abs((g.ts || 0) - entry.ts);
    if (delta > MATCH_WINDOW) continue;
    if (delta < bestDelta) {
      best = g;
      bestDelta = delta;
    }
  }
  if (best) used.add(best.id);
  return best;
}

// ---------- ledger ----------

// Jira returns times as ISO strings from most endpoints, but as epoch milliseconds from the bulk changelog API.
export function toTs(value) {
  if (typeof value === 'number') return value;
  if (/^\d{10,}$/.test(String(value || ''))) return Number(value);
  const t = Date.parse(value);
  return Number.isFinite(t) ? t : 0;
}

// Not every line in Jira's history is a change someone made. A move to the status an item is already in changes nothing,
// and a move to a done status makes Jira set the resolution too: that is one action, not two.
export function isChange(item, items = []) {
  const still = (it) => (it.from ?? null) === (it.to ?? null) && (it.fromString ?? null) === (it.toString ?? null);
  return !still(item) && !(same(item.field, 'resolution') && items.some((it) => same(it.field, 'status') && !still(it)));
}

// Turns Jira change histories for one issue into flat ledger entries.
export function entriesFromHistories(issue, histories, ctx) {
  const entries = [];
  const projectKey = issue.projectKey;
  for (const h of histories || []) {
    const actor = classifyActor(h.author, ctx);
    const ts = toTs(h.created);
    (h.items || []).forEach((it, idx) => {
      const field = it.field;
      if (!field) return;
      if (!isChange(it, h.items)) return;
      // Countersign's own housekeeping label is not a change anyone needs to review.
      if (actor.type === 'countersign' && same(field, 'labels') && String(it.toString || '').includes('countersign-')) {
        const added = String(it.toString || '').split(' ').filter((l) => !String(it.fromString || '').split(' ').includes(l));
        if (added.every((l) => l.startsWith('countersign-'))) return;
      }
      entries.push({
        id: `${h.id}-${idx}`,
        historyId: String(h.id),
        ts,
        issueKey: issue.key,
        issueId: issue.id,
        issueSummary: issue.summary,
        projectKey,
        actor,
        field,
        fieldId: it.fieldId || null,
        from: it.fromString ?? it.from ?? null,
        to: it.toString ?? it.to ?? null,
        fromRaw: it.from ?? null,
        toRaw: it.to ?? null,
        capability: capabilityOf(field, it.fieldId),
      });
    });
  }
  return entries;
}

export function creationEntry(issue, ctx) {
  if (!issue.created) return null;
  const actor = classifyActor(issue.creator || issue.reporter, ctx);
  return {
    id: `${issue.id}-created`,
    historyId: 'created',
    ts: toTs(issue.created),
    issueKey: issue.key,
    issueId: issue.id,
    issueSummary: issue.summary,
    projectKey: issue.projectKey,
    actor,
    field: 'Work item',
    fieldId: null,
    from: null,
    to: issue.summary,
    capability: 'create',
  };
}

export function commentEntries(issue, comments, ctx) {
  const out = [];
  for (const c of comments || []) {
    const actor = classifyActor(c.author, ctx);
    if (actor.type === 'countersign') continue; // our own notices; gateway comments come from records
    if (actor.type !== 'agent') continue; // human comments are not interesting for provenance
    out.push({
      id: `c${c.id}`,
      historyId: `comment-${c.id}`,
      ts: toTs(c.created),
      issueKey: issue.key,
      issueId: issue.id,
      issueSummary: issue.summary,
      projectKey: issue.projectKey,
      actor,
      field: 'Comment',
      fieldId: 'comment',
      from: null,
      to: null,
      capability: 'comment',
    });
  }
  return out;
}

const BUILT_IN_NAMES = { rovo_chat: 'Rovo', rovo: 'Rovo', rovo_dev: 'Rovo Dev' };

export function builtInAgentName(type) {
  const t = String(type || '').toLowerCase();
  if (BUILT_IN_NAMES[t]) return BUILT_IN_NAMES[t];
  return t
    .split(/[_\s]+/)
    .filter(Boolean)
    .map((w) => w[0].toUpperCase() + w.slice(1))
    .join(' ') || 'Built-in agent';
}

const ATTRIBUTION_WINDOW = 3000;

// Jira marks changes its built-in agents made with a person's login. Re-attribute those entries to the agent.
export function applyAttributions(entries, byIssue) {
  for (const e of entries) {
    if (e.actor.type !== 'human') continue;
    const field = e.capability === 'create' ? 'created' : e.fieldId || e.field;
    const a = (byIssue?.get(e.issueKey) || []).find((x) => same(x.fieldId, field) && Math.abs(x.ts - e.ts) <= ATTRIBUTION_WINDOW);
    if (!a) continue;
    const operator = { id: a.operatorId || e.actor.id, name: a.operatorName || e.actor.name };
    e.attribution = { ...a, operatorId: operator.id, operatorName: operator.name };
    e.actor = {
      id: `builtin:${String(a.agentType).toLowerCase()}:${operator.id}`,
      name: a.agentName || builtInAgentName(a.agentType),
      type: 'agent',
      kind: 'assistant',
      via: 'jira',
      delegateName: operator.name,
    };
  }
  return entries;
}

// Assigns a verdict to every entry. Mutates and returns entries, newest first.
export function judge(entries, { mandates = [], gateway = [], reviews = [], pauses = [] } = {}) {
  const used = new Set();
  const reviewById = new Map(reviews.map((r) => [r.changeId, r]));
  const sorted = [...entries].sort((a, b) => a.ts - b.ts);
  for (const e of sorted) {
    e.review = reviewById.get(e.id) || null;
    if (e.actor.type === 'system') {
      e.verdict = VERDICT.SYSTEM;
      e.reason = 'Made by Jira itself';
      continue;
    }
    if (e.actor.type === 'human') {
      e.verdict = VERDICT.HUMAN;
      e.reason = `Made with ${e.actor.name}'s account`;
      continue;
    }
    if (e.actor.type === 'countersign') {
      const g = matchGateway(e, gateway, used);
      if (g && g.kind === 'revert') {
        e.verdict = VERDICT.HUMAN;
        e.actor = { id: g.byAccountId, name: g.byName || 'A teammate', type: 'human', kind: 'human', via: 'Countersign revert' };
        e.reason = `${g.byName || 'A teammate'} reverted an agent change through Countersign`;
        e.gateway = g;
        continue;
      }
      if (g && g.kind === 'perform') {
        e.actor = {
          id: g.agentId,
          name: g.agentName,
          type: 'agent',
          kind: g.agentKind || 'delegate',
          via: g.channel,
          delegateName: g.delegateName || null,
        };
        e.gateway = g;
        e.verdict = VERDICT.COUNTERSIGNED;
        e.mandate = mandates.find((m) => m.id === g.mandateId) || g.mandateSnapshot || null;
        e.reason = g.approvedByName
          ? `${g.approvedByName} countersigned this request`
          : `Executed under a mandate from ${e.mandate?.grantedByName || 'a teammate'}`;
        continue;
      }
      if (g && g.kind === 'bypass') {
        e.actor = { id: g.agentId, name: g.agentName, type: 'agent', kind: g.agentKind || 'delegate', via: 'direct API call' };
        e.gateway = g;
        const res = evaluateAgentChange(g.agentId, e, mandates, { pauses });
        e.verdict = res.verdict === VERDICT.MANDATED ? VERDICT.MANDATED : res.verdict;
        e.mandate = res.mandate;
        e.reason = res.verdict === VERDICT.MANDATED ? res.reason : `Bypassed Countersign. ${res.reason}`;
        continue;
      }
      // Countersign changed something without a record: housekeeping, never an agent action.
      e.verdict = VERDICT.SYSTEM;
      e.reason = 'Countersign housekeeping';
      continue;
    }
    // A built-in agent that a person was working with in a chat: the person was in the loop.
    if (e.attribution && e.attribution.mode === 'INTERACTIVE') {
      e.verdict = VERDICT.SUPERVISED;
      e.reason = `Made in a chat with ${e.attribution.operatorName}`;
      continue;
    }
    // Agent, automation or app acting directly in Jira.
    const res = evaluateAgentChange(e.actor.id, e, mandates, { pauses });
    e.verdict = res.verdict;
    e.mandate = res.mandate;
    e.reason = res.reason;
  }
  return sorted.reverse();
}

export function needsReview(e) {
  return NEEDS_REVIEW.has(e.verdict) && !e.review;
}

// Aggregates verdicts for dashboards.
export function summarize(entries, { days = 14, now = Date.now() } = {}) {
  const counts = { human: 0, countersigned: 0, mandated: 0, supervised: 0, 'out-of-scope': 0, unmandated: 0, system: 0 };
  const agents = new Map();
  let needs = 0;
  let reviewed = 0;
  for (const e of entries) {
    counts[e.verdict] = (counts[e.verdict] || 0) + 1;
    if (needsReview(e)) needs++;
    if (e.review) reviewed++;
    if (e.actor.type === 'agent') {
      const key = e.actor.id;
      const a = agents.get(key) || {
        id: key,
        name: e.actor.name,
        kind: e.actor.kind,
        via: e.actor.via || null,
        delegateName: e.actor.delegateName || null,
        total: 0,
        authorized: 0,
        unauthorized: 0,
        lastSeen: 0,
        issues: new Set(),
      };
      a.total++;
      if (AUTHORIZED.has(e.verdict)) a.authorized++;
      else a.unauthorized++;
      a.lastSeen = Math.max(a.lastSeen, e.ts);
      a.issues.add(e.issueKey);
      agents.set(key, a);
    }
  }
  const authorized = counts.countersigned + counts.mandated + counts.supervised;
  const agentChanges = authorized + counts['out-of-scope'] + counts.unmandated;
  const coverage = agentChanges ? Math.round((authorized / agentChanges) * 100) : 100;

  // Daily series for the last `days` days.
  const start = new Date(now - (days - 1) * DAY);
  start.setUTCHours(0, 0, 0, 0);
  const series = [];
  for (let i = 0; i < days; i++) {
    const dayStart = start.getTime() + i * DAY;
    series.push({ day: new Date(dayStart).toISOString().slice(0, 10), human: 0, authorized: 0, unauthorized: 0 });
  }
  for (const e of entries) {
    const idx = Math.floor((e.ts - start.getTime()) / DAY);
    if (idx < 0 || idx >= days) continue;
    if (e.verdict === VERDICT.HUMAN) series[idx].human++;
    else if (AUTHORIZED.has(e.verdict)) series[idx].authorized++;
    else if (e.verdict === VERDICT.UNMANDATED || e.verdict === VERDICT.OUT_OF_SCOPE) series[idx].unauthorized++;
  }

  return {
    counts,
    total: entries.length,
    agentChanges,
    authorized,
    coverage,
    needsReview: needs,
    reviewed,
    agents: [...agents.values()]
      .map((a) => ({ ...a, issues: a.issues.size, trust: a.total ? Math.round((a.authorized / a.total) * 100) : 100 }))
      .sort((x, y) => y.total - x.total),
    series,
  };
}

// Who stands behind a project's agent changes, in plain words, most changes first (used by Rovo and MCP replies).
export function whoPressedGo(entries) {
  const people = new Map();
  const note = (person, did, agent) => {
    if (!person) return;
    const acts = people.get(person) || new Map();
    const key = JSON.stringify([did, agent]);
    people.set(person, acts.set(key, (acts.get(key) || 0) + 1));
  };
  for (const e of entries) {
    if (e.actor.type !== 'agent') continue;
    const signed = e.verdict === VERDICT.COUNTERSIGNED || e.verdict === VERDICT.MANDATED;
    if (signed) note(e.gateway?.approvedByName || e.mandate?.grantedByName, 'authorized', e.actor.name);
    if (e.verdict === VERDICT.SUPERVISED) note(e.attribution?.operatorName, 'was in the chat for', e.actor.name);
    if (e.review) note(e.review.byName, e.review.decision === 'reverted' ? 'reverted' : 'signed after the fact for', e.actor.name);
  }
  const total = (acts) => [...acts.values()].reduce((n, c) => n + c, 0);
  return [...people]
    .sort(([, a], [, b]) => total(b) - total(a))
    .map(([person, acts]) => {
      const said = [...acts].map(([key, n]) => {
        const [did, agent] = JSON.parse(key);
        return `${did} ${n} change${n === 1 ? '' : 's'} by ${agent}`;
      });
      return `${person}: ${said.join('; ')}`;
    });
}

// A plain-language chain of custody for one work item (used by Rovo and MCP replies).
// Moves the workflow gate stopped are part of the story too: someone tried, and nothing changed.
export function narrate(issueKey, entries, stops = []) {
  const agentEntries = entries.filter((e) => e.actor.type === 'agent');
  if (!entries.length && !stops.length) return `${issueKey} has no recorded changes yet.`;
  const lines = [];
  const at = (ts) => new Date(ts).toISOString().replace('T', ' ').slice(0, 16);
  const humans = new Set(entries.filter((e) => e.verdict === VERDICT.HUMAN).map((e) => e.actor.name));
  lines.push(
    `${issueKey}: ${entries.length} change(s). ${agentEntries.length} by agents, ${entries.length - agentEntries.length} from people's accounts (${[...humans].join(', ') || 'none'}). An agent that uses a person's login without Jira labeling it would appear as that person.`,
  );
  const told = [];
  for (const e of agentEntries.slice(0, 12)) {
    let who;
    if (e.verdict === VERDICT.COUNTERSIGNED) {
      who = e.gateway?.approvedByName
        ? `countersigned by ${e.gateway.approvedByName}`
        : `under ${e.mandate?.grantedByName || 'a teammate'}'s mandate`;
    } else if (e.verdict === VERDICT.SUPERVISED) {
      who = `in a chat with ${e.attribution?.operatorName || 'a person'}`;
    } else if (e.verdict === VERDICT.MANDATED) {
      who = `under ${e.mandate?.grantedByName || 'a teammate'}'s mandate`;
    } else {
      who = `NO human authorization (${e.reason})`;
    }
    const review = e.review ? `; later ${e.review.decision} by ${e.review.byName}` : '';
    told.push({ ts: e.ts, line: `- ${at(e.ts)} UTC: ${e.actor.name} ${describeChange(e)}: ${who}${review}.` });
  }
  for (const s of [...stops].sort((a, b) => b.ts - a.ts).slice(0, 8)) {
    told.push({
      ts: s.ts,
      line: `- ${at(s.ts)} UTC: ${s.actorName} tried to move it from ${s.from} to ${s.to}. The workflow gate stopped it, so nothing changed (${s.reason}).${
        s.outcome ? ` ${s.outcome}.` : s.askedName ? ` ${s.askedName} was asked to sign for it.` : ''
      }`,
    });
  }
  lines.push(...told.sort((a, b) => b.ts - a.ts).map((t) => t.line));
  return lines.join('\n');
}
