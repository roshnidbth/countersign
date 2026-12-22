export const VERDICTS = {
  human: { label: 'Human', tone: '', short: 'Person', icon: 'person' },
  countersigned: { label: 'Countersigned', tone: 'okbold', short: 'Countersigned', icon: 'pen' },
  mandated: { label: 'Mandated', tone: 'ok', short: 'Mandated', icon: 'shield' },
  supervised: { label: 'With a person', tone: 'info', short: 'With a person', icon: 'person' },
  'out-of-scope': { label: 'Out of scope', tone: 'warn', short: 'Out of scope', icon: 'alert' },
  unmandated: { label: 'No mandate', tone: 'badbold', short: 'No mandate', icon: 'alert' },
  stopped: { label: 'Stopped at the gate', tone: 'purplebold', short: 'Stopped', icon: 'gate' },
  held: { label: 'Held at the gate', tone: 'purple', short: 'Held', icon: 'gate' },
  system: { label: 'System', tone: '', short: 'System', icon: 'gear' },
};

export const KIND_LABEL = {
  automation: 'Automation rule',
  app: 'App',
  service: 'Service account',
  delegate: 'AI agent',
  assistant: 'Built-in agent',
  agent: 'Agent',
  countersign: 'Countersign',
  human: 'Person',
  customer: 'Customer',
  system: 'Jira',
};

export const CHANNEL_LABEL = {
  mcp: 'via MCP',
  rovo: 'via Rovo',
  demo: 'in the demo',
  direct: 'direct API call',
  jira: 'in Jira',
  agent: 'via Countersign',
  gate: 'stopped at the workflow gate',
};

// How an entry in Countersign's own audit trail reads, between the person and what it was about.
export const AUDIT_VERB = {
  'agents.paused': 'paused',
  'agents.resumed': 'resumed',
  'gate.stopped': 'was stopped at the gate, trying to',
  'gate.held': 'was held at the gate, trying to',
  'mandate.granted': 'granted a mandate:',
  'mandate.revoked': 'revoked a mandate:',
  'request.created': 'asked to',
  'request.approved': 'countersigned:',
  'request.denied': 'declined:',
  'request.closed': 'closed as already done:',
  'change.reverted': 'reverted',
  'change.acknowledged': 'countersigned after the fact:',
  'report.published': 'published',
};

export function timeAgo(ts) {
  if (!ts) return '';
  const s = Math.round((Date.now() - ts) / 1000);
  if (s < 0) return 'just now';
  if (s < 45) return 'just now';
  if (s < 90) return '1 min ago';
  const m = Math.round(s / 60);
  if (m < 60) return `${m} min ago`;
  const h = Math.round(m / 60);
  if (h < 24) return `${h} hr${h === 1 ? '' : 's'} ago`;
  const d = Math.round(h / 24);
  if (d < 14) return `${d} day${d === 1 ? '' : 's'} ago`;
  return new Date(ts).toLocaleDateString(undefined, { month: 'short', day: 'numeric', year: 'numeric' });
}

export function timeLeft(ts) {
  if (!ts) return 'no expiry';
  const ms = ts - Date.now();
  if (ms <= 0) return 'expired';
  const h = ms / 3600000;
  if (h < 1) return `${Math.max(1, Math.round(ms / 60000))} min left`;
  if (h < 48) return `${Math.round(h)} hrs left`;
  return `${Math.round(h / 24)} days left`;
}

export function dayLabel(ts) {
  const d = new Date(ts);
  const today = new Date();
  const yesterday = new Date(Date.now() - 86400000);
  if (d.toDateString() === today.toDateString()) return 'Today';
  if (d.toDateString() === yesterday.toDateString()) return 'Yesterday';
  return d.toLocaleDateString(undefined, { weekday: 'short', month: 'short', day: 'numeric' });
}

export function clock(ts) {
  return new Date(ts).toLocaleTimeString(undefined, { hour: '2-digit', minute: '2-digit' });
}

export function fullDate(ts) {
  return new Date(ts).toLocaleString(undefined, { dateStyle: 'medium', timeStyle: 'short' });
}

export function describeChange(e) {
  const field = (e.field || 'field').replace(/^./, (c) => c.toLowerCase());
  if (e.attempt) return { verb: 'tried to move it', detail: `${e.from || '—'} → ${e.to || '—'}` };
  switch (e.capability) {
    case 'transition':
      return { verb: 'moved it', detail: `${e.from || '—'} → ${e.to || '—'}` };
    case 'assign':
      return { verb: e.to ? 'assigned it' : 'unassigned it', detail: e.to ? `to ${e.to}` : e.from ? `was ${e.from}` : '' };
    case 'comment':
      return { verb: 'commented', detail: e.to ? `“${e.to}”` : '' };
    case 'create':
      return { verb: 'created the work item', detail: '' };
    default:
      if (!e.from && e.to) return { verb: `set ${field}`, detail: `to ${e.to}` };
      if (e.from && !e.to) return { verb: `cleared ${field}`, detail: `was ${e.from}` };
      return { verb: `changed ${field}`, detail: `${e.from || '—'} → ${e.to || '—'}` };
  }
}

// Words around the work item key: "moved KEY", "changed priority on KEY".
export function verbForKey(verb) {
  const bare = verb.replace(/ (it|the work item)$/, '');
  return `${bare}${/^(moved|assigned|unassigned|created|tried to move)$/.test(bare) ? '' : ' on'}`;
}

// Text the signer is putting their name to that does not fit in a sentence. It is shown in full.
export function fullText(r) {
  const text = String(r.value ?? '');
  return r.action === 'comment' || (r.action === 'edit' && text.length > 80) ? text : '';
}

export function describeRequest(r) {
  switch (r.action) {
    case 'transition':
      return `move ${r.issueKey} to ${r.to || r.value}`;
    case 'assign':
      return r.to || r.value ? `assign ${r.issueKey} to ${r.to || r.value}` : `unassign ${r.issueKey}`;
    case 'comment':
      return `comment on ${r.issueKey}`;
    case 'edit':
      return fullText(r) ? `change ${r.field} on ${r.issueKey}` : `set ${r.field} on ${r.issueKey} to “${r.value}”`;
    default:
      return `change ${r.issueKey}`;
  }
}

// Moves the workflow gate stopped, shaped like history entries so the timeline can show them in place.
export function withStops(entries = [], stops = []) {
  const extra = stops.map((s) => {
    const person = s.kind === 'held';
    return {
      id: `stop-${s.id}`,
      ts: s.ts,
      issueKey: s.issueKey,
      field: 'status',
      capability: 'transition',
      from: s.from,
      to: s.to,
      attempt: true,
      actor: { id: s.actorId, name: s.actorName, type: person ? 'human' : 'agent', kind: person ? 'human' : s.actorKind, delegateName: s.delegateName },
      verdict: person ? 'held' : 'stopped',
      reason: s.reason,
      stop: s,
    };
  });
  return extra.length ? [...entries, ...extra].sort((a, b) => b.ts - a.ts) : entries;
}

const PALETTE = ['#6E5DC6', '#1D7AFC', '#22A06B', '#E2B203', '#E56910', '#C9372C', '#2898BD', '#AE4787', '#5B7F24', '#8270DB'];

export function colorFor(text) {
  let h = 0;
  for (const c of String(text || '?')) h = (h * 31 + c.charCodeAt(0)) >>> 0;
  return PALETTE[h % PALETTE.length];
}

export function initials(name) {
  const parts = String(name || '?')
    .replace(/\(.*?\)/g, '')
    .trim()
    .split(/[\s\-_.]+/)
    .filter(Boolean);
  return ((parts[0]?.[0] || '?') + (parts[1]?.[0] || '')).toUpperCase();
}

export function pct(n, d) {
  return d ? Math.round((n / d) * 100) : 100;
}
