// Small shared helpers. Pure functions only, so they can be unit tested outside Forge.

export const DAY = 24 * 60 * 60 * 1000;

export function uid(prefix = '') {
  const rand = Math.random().toString(36).slice(2, 8);
  const time = Date.now().toString(36).slice(-5);
  return `${prefix}${time}${rand}`;
}

// KVS keys sort lexicographically, so pad timestamps to keep chronological order.
export function padTs(ts) {
  return String(Math.max(0, Math.floor(ts))).padStart(15, '0');
}

// The same, newest first: storage only lists keys in ascending order.
export function padNewestFirst(ts) {
  return padTs(999999999999999 - Math.max(0, Math.floor(ts)));
}

export function slug(text) {
  return String(text || '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 48) || 'agent';
}

export function same(a, b) {
  return String(a ?? '').trim().toLowerCase() === String(b ?? '').trim().toLowerCase();
}

export function clampText(text, max = 280) {
  const s = String(text ?? '');
  return s.length > max ? `${s.slice(0, max - 1)}…` : s;
}

export function toList(value) {
  if (Array.isArray(value)) return value.map((v) => String(v).trim()).filter(Boolean);
  if (value === undefined || value === null || value === '') return [];
  return String(value)
    .split(/[,;\n]/)
    .map((v) => v.trim())
    .filter(Boolean);
}

export function isIssueKey(value) {
  return /^[A-Z][A-Z0-9_]+-\d+$/.test(String(value || '').trim().toUpperCase());
}

export function isProjectKey(value) {
  return /^[A-Z][A-Z0-9_]+$/.test(String(value || ''));
}

export function projectOf(issueKey) {
  return String(issueKey || '').split('-')[0].toUpperCase();
}

export function fmtDuration(ms) {
  if (ms <= 0) return 'expired';
  const days = Math.floor(ms / DAY);
  if (days >= 1) return `${days} day${days === 1 ? '' : 's'}`;
  const hours = Math.max(1, Math.round(ms / 3600000));
  return `${hours} hour${hours === 1 ? '' : 's'}`;
}

// Atlassian Document Format helpers for comments.
export function adfText(text, marks) {
  const node = { type: 'text', text: String(text) };
  if (marks) node.marks = marks;
  return node;
}

export function adfMention(accountId, name) {
  return { type: 'mention', attrs: { id: accountId, text: `@${name || 'user'}` } };
}

export function adfDoc(paragraphs) {
  return {
    version: 1,
    type: 'doc',
    content: paragraphs.map((p) =>
      Array.isArray(p) ? { type: 'paragraph', content: p.filter(Boolean) } : p,
    ),
  };
}

export function adfPanel(panelType, paragraphs) {
  return {
    type: 'panel',
    attrs: { panelType },
    content: paragraphs.map((p) => ({ type: 'paragraph', content: p.filter(Boolean) })),
  };
}

// An error whose text is written for the person or agent who caused it.
export class GatewayError extends Error {
  constructor(message) {
    super(message);
    this.userMessage = message;
  }
}

// Atlassian shows people its own "Allow access" screen when it sees this error, so nothing may swallow it.
export function needsConsent(err) {
  return err?.name === 'NEEDS_AUTHENTICATION_ERR';
}

export function errorMessage(err) {
  if (!err) return 'Unknown error';
  if (typeof err === 'string') return err;
  return err.userMessage || err.message || String(err);
}
