// Local preview only (vite --mode mock). Stands in for @forge/bridge with realistic data produced by the
// real verdict engine, so the UI can be designed and screenshotted without a Jira site.
import {
  entriesFromHistories,
  creationEntry,
  judge,
  summarize,
  delegateAgentId,
} from '../../../../src/lib/engine.js';

const params = new URLSearchParams(window.location.search);
const TYPE = params.get('type') || 'jira:projectPage';
const MODAL = params.get('modal');
const NOW = Date.now();
const H = 3600000;
const ago = (h) => NOW - h * H;

const people = {
  maya: { accountId: 'u-maya', accountType: 'atlassian', displayName: 'Maya Chen' },
  arjun: { accountId: 'u-arjun', accountType: 'atlassian', displayName: 'Arjun Rao' },
  lena: { accountId: 'u-lena', accountType: 'atlassian', displayName: 'Lena Fischer' },
};
const automation = { accountId: 'a-auto', accountType: 'app', displayName: 'Automation for Jira' };
const app = { accountId: 'a-cs', accountType: 'app', displayName: 'Countersign' };
const claude = delegateAgentId('u-arjun', 'Claude Code');
const rovo = delegateAgentId('u-maya', 'Rovo');
const rogue = delegateAgentId('u-lena', 'nightly-cleanup-bot');

const mandates = [
  {
    id: 'M8k2q', agentId: claude, agentName: 'Claude Code', agentKind: 'delegate', delegateOf: 'u-arjun', delegateName: 'Arjun Rao',
    projectKey: 'PAY', issueKey: null, capabilities: ['transition', 'comment'], fields: [], statuses: ['In Review', 'In Progress'],
    reason: 'Coding agents may move their own work to review (eng sync, 18 Dec)', contextUrl: 'https://example.atlassian.net/wiki/x/decision',
    grantedBy: 'u-maya', grantedByName: 'Maya Chen', createdAt: ago(70), expiresAt: ago(70) + 7 * 24 * H, uses: 3, state: 'active', source: 'manual',
  },
  {
    id: 'M3x9a', agentId: 'a-auto', agentName: 'Automation for Jira', agentKind: 'automation',
    projectKey: 'PAY', issueKey: null, capabilities: ['edit'], fields: ['labels'], statuses: [],
    reason: 'Triage rule “label payments-api tickets” approved in CAB-112', grantedBy: 'u-lena', grantedByName: 'Lena Fischer',
    createdAt: ago(200), expiresAt: ago(200) + 30 * 24 * H, uses: 0, state: 'active', source: 'manual',
  },
  {
    id: 'M1old', agentId: rovo, agentName: 'Rovo', agentKind: 'delegate', delegateOf: 'u-maya', delegateName: 'Maya Chen',
    projectKey: 'PAY', issueKey: 'PAY-41', capabilities: ['edit'], fields: ['priority'], statuses: [],
    reason: 'Countersigned request: incident follow-up', grantedBy: 'u-arjun', grantedByName: 'Arjun Rao',
    createdAt: ago(140), expiresAt: ago(116), uses: 1, maxUses: 1, state: 'used', source: 'request',
  },
];
mandates.forEach((m) => (m.description = describeM(m)));
function describeM(m) {
  const what = m.capabilities.map((c) => (c === 'transition' ? `move work to ${m.statuses.join(' / ') || 'any status'}` : c === 'edit' ? `edit ${m.fields.join(', ') || 'fields'}` : c)).join(', ');
  return `${m.agentName} may ${what} in ${m.issueKey || `project ${m.projectKey}`}`;
}

function hist(id, author, hoursAgo, items) {
  return { id, author, created: new Date(ago(hoursAgo)).toISOString(), items };
}

const issues = [
  { id: '1041', key: 'PAY-41', summary: 'Checkout times out when 3-D Secure challenge takes > 30s', projectKey: 'PAY', created: new Date(ago(300)).toISOString(), creator: people.lena },
  { id: '1042', key: 'PAY-42', summary: 'Rotate the payment gateway API keys before release 2.4', projectKey: 'PAY', created: new Date(ago(160)).toISOString(), creator: people.maya },
  { id: '1043', key: 'PAY-43', summary: 'Raise the fraud-score threshold to 0.82', projectKey: 'PAY', created: new Date(ago(90)).toISOString(), creator: people.arjun },
  { id: '1044', key: 'PAY-44', summary: 'Disable promo-code stacking (hotfix)', projectKey: 'PAY', created: new Date(ago(60)).toISOString(), creator: people.lena },
];

const histories = {
  'PAY-41': [
    hist('h1', people.lena, 290, [{ field: 'priority', fieldId: 'priority', fromString: 'Medium', toString: 'High', from: '3', to: '2' }]),
    hist('h2', app, 139.9, [{ field: 'priority', fieldId: 'priority', fromString: 'High', toString: 'Highest', from: '2', to: '1' }]),
    hist('h3', automation, 30, [{ field: 'labels', fieldId: 'labels', fromString: '', toString: 'payments-api' }]),
    hist('h4', automation, 6, [{ field: 'priority', fieldId: 'priority', fromString: 'Highest', toString: 'Low', from: '1', to: '4' }]),
  ],
  'PAY-42': [
    hist('h5', people.maya, 150, [{ field: 'assignee', fieldId: 'assignee', fromString: null, toString: 'Arjun Rao', to: 'u-arjun' }]),
    hist('h6', app, 47.99, [{ field: 'status', fieldId: 'status', fromString: 'To Do', toString: 'In Progress' }]),
    hist('h7', app, 3.99, [{ field: 'status', fieldId: 'status', fromString: 'In Progress', toString: 'In Review' }]),
  ],
  'PAY-43': [hist('h8', people.arjun, 80, [{ field: 'summary', fieldId: 'summary', fromString: 'Fraud threshold', toString: 'Raise the fraud-score threshold to 0.82' }])],
  'PAY-44': [
    hist('h9', app, 1.99, [{ field: 'labels', fieldId: 'labels', fromString: 'countersign-demo', toString: 'countersign-demo skip-qa' }]),
    hist('h10', automation, 20, [{ field: 'status', fieldId: 'status', fromString: 'To Do', toString: 'Done' }]),
  ],
};

const gateway = [
  { id: 'G1', kind: 'perform', issueKey: 'PAY-41', ts: ago(139.9) - 900, fields: ['priority'], agentId: rovo, agentName: 'Rovo', agentKind: 'delegate', delegateName: 'Maya Chen', channel: 'rovo', mandateId: 'M1old', approvedByName: 'Arjun Rao', mandateSnapshot: mandates[2] },
  { id: 'G2', kind: 'perform', issueKey: 'PAY-42', ts: ago(47.99) - 700, fields: ['status'], agentId: claude, agentName: 'Claude Code', agentKind: 'delegate', delegateName: 'Arjun Rao', channel: 'mcp', mandateId: 'M8k2q' },
  { id: 'G3', kind: 'perform', issueKey: 'PAY-42', ts: ago(3.99) - 600, fields: ['status'], agentId: claude, agentName: 'Claude Code', agentKind: 'delegate', delegateName: 'Arjun Rao', channel: 'mcp', mandateId: 'M8k2q' },
  { id: 'B1', kind: 'bypass', issueKey: 'PAY-44', ts: ago(1.99) - 500, fields: ['labels'], agentId: rogue, agentName: 'nightly-cleanup-bot', agentKind: 'delegate', delegateName: 'Lena Fischer' },
];
const reviews = [{ changeId: 'h10-0', issueKey: 'PAY-44', decision: 'reverted', byName: 'Lena Fischer', ts: ago(18), note: 'Hotfix is not verified yet' }];

const ctx = { appAccountId: 'a-cs', agentAccounts: [] };
function ledgerFor(list) {
  const entries = [];
  for (const i of list) {
    entries.push(creationEntry(i, ctx));
    entries.push(...entriesFromHistories(i, histories[i.key] || [], ctx));
  }
  return judge(entries.filter(Boolean), { mandates: mandates.map((m) => ({ ...m, createdAt: m.createdAt - 9e7 })), gateway, reviews });
}

const requests = [
  {
    id: 'R7d1', status: 'pending', createdAt: ago(0.4), issueKey: 'PAY-43', issueSummary: issues[2].summary, projectKey: 'PAY',
    action: 'transition', field: 'status', from: 'In Progress', to: 'Done', value: 'Done',
    rationale: 'All fraud-model checks passed in staging; closing so release 2.4 can be cut tonight.',
    agentId: claude, agentName: 'Claude Code', delegateOf: 'u-arjun', delegateName: 'Arjun Rao', channel: 'mcp',
    blockedBecause: 'Has a mandate, but mandate does not allow moving to Done',
    approver: { accountId: 'u-maya', displayName: 'Maya Chen', why: 'Owns the goal “Cut checkout fraud losses 20% in Q1” that PAY-43 contributes to (Teamwork Graph)', source: 'teamwork-graph' },
  },
  {
    id: 'R7d2', status: 'pending', createdAt: ago(1.2), issueKey: 'PAY-41', issueSummary: issues[0].summary, projectKey: 'PAY',
    action: 'edit', field: 'priority', from: 'Low', to: 'Highest', value: 'Highest',
    rationale: 'Three customers reported 3-D Secure timeouts in the last hour; this should be picked up today.',
    agentId: rovo, agentName: 'Rovo', delegateOf: 'u-maya', delegateName: 'Maya Chen', channel: 'rovo',
    approver: { accountId: 'u-lena', displayName: 'Lena Fischer', why: 'Assigned to PAY-41', source: 'assignee' },
  },
  {
    id: 'R6zz', status: 'approved', createdAt: ago(140), decidedAt: ago(139.9), decidedByName: 'Arjun Rao', issueKey: 'PAY-41', projectKey: 'PAY',
    action: 'edit', field: 'priority', to: 'Highest', value: 'Highest', rationale: 'Incident follow-up from INC-311.', agentName: 'Rovo', delegateName: 'Maya Chen', channel: 'rovo',
    approver: { displayName: 'Arjun Rao', why: 'Leads project PAY' }, execution: { status: 'done' },
  },
];

const audit = [
  { id: 'e1', type: 'request.created', byName: 'Claude Code', subject: 'move PAY-43 to Done', detail: requests[0].rationale, ts: ago(0.4) },
  { id: 'e2', type: 'change.reverted', byName: 'Lena Fischer', subject: 'Automation for Jira moved PAY-44 from To Do to Done', detail: 'Hotfix is not verified yet', ts: ago(18) },
  { id: 'e3', type: 'mandate.granted', byName: 'Maya Chen', subject: 'Claude Code', detail: mandates[0].description, ts: ago(70) },
  { id: 'e4', type: 'request.approved', byName: 'Arjun Rao', subject: 'set priority on PAY-41 to “Highest”', detail: 'One-time; executed', ts: ago(139.9) },
];

const projectEntries = ledgerFor(issues);
const projectSummary = summarize(projectEntries, { days: 14 });

const responses = {
  bootstrap: () => ({
    me: { accountId: 'u-maya', displayName: 'Maya Chen' },
    isAdmin: true,
    settings: { mode: 'flag', agentAccounts: [{ accountId: 'u-ci', displayName: 'ci-deploy-bot' }], defaultDays: 7, requireSeparateApprover: false, commentOnRequests: true },
    projects: [{ key: 'PAY', name: 'Payments' }, { key: 'OPS', name: 'Platform Ops' }],
    baseUrl: 'https://example.atlassian.net',
    mcpEndpoint: 'https://mcp.atlassian.com/forge/3f1c2a9e-7d4b-4b8e-9a51-2c6e0d8f4a17',
    demoSteps: ['setup', 'mandate', 'agent', 'rogue', 'human'],
  }),
  'project.overview': () => ({
    summary: projectSummary,
    issuesScanned: issues.length,
    pending: requests.filter((r) => r.status === 'pending'),
    recentRequests: requests,
    activeMandates: 2,
    mandates,
    reviewQueue: projectEntries.filter((e) => (e.verdict === 'unmandated' || e.verdict === 'out-of-scope') && !e.review).map((e) => ({ ...e, revertable: true })),
    recentAgentChanges: projectEntries.filter((e) => e.actor.type === 'agent').slice(0, 12),
    audit,
    liveFindings: [],
  }),
  'audit.list': () => audit,
  'project.ledger': () => ({ entries: projectEntries.map((e) => ({ ...e, revertable: true })), summary: projectSummary, issuesScanned: issues.length }),
  'issue.ledger': ({ issueKey }) => {
    const i = issues.find((x) => x.key === issueKey) || issues[0];
    const entries = ledgerFor([i]).map((e) => ({ ...e, revertable: true }));
    return {
      issue: { ...i, status: 'In Progress', projectKey: 'PAY' },
      entries,
      summary: summarize(entries),
      pending: requests.filter((r) => r.status === 'pending' && r.issueKey === i.key),
      mandates: mandates.filter((m) => !m.issueKey || m.issueKey === i.key),
    };
  },
  'requests.list': () => requests,
  'mandates.list': () => mandates,
  'agents.list': () => [
    { agentId: claude, agentName: 'Claude Code', agentKind: 'delegate', delegateName: 'Arjun Rao' },
    { agentId: 'a-auto', agentName: 'Automation for Jira', agentKind: 'automation' },
  ],
  'releases.list': () => [{ id: '10010', name: 'Release 2.4', released: false }],
  'releases.report': () => ({
    version: { id: '10010', name: 'Release 2.4' },
    ready: false,
    verdict: 'Hold: 2 agent changes in this release have no human authorization.',
    totals: { workItems: 4, changes: 14, agentChanges: 8, authorized: 4, open: 2, coverage: 67 },
    agents: projectSummary.agents,
    items: issues.map((i, n) => ({
      key: i.key, summary: i.summary, status: ['In Progress', 'In Review', 'In Progress', 'Done'][n], agentChanges: [3, 2, 0, 2][n],
      openFindings: [1, 0, 0, 1][n], signers: [['Arjun Rao'], ['Maya Chen'], [], []][n], humans: [],
      findings: n === 0 ? [{ id: 'x', agent: 'Automation for Jira', change: 'changed priority from Highest to Low' }] : n === 3 ? [{ id: 'y', agent: 'nightly-cleanup-bot', change: 'set labels to skip-qa' }] : [],
    })),
  }),
  'confluence.spaces': () => [{ id: '1', name: 'Payments Engineering' }],
};

export async function invoke(name, payload) {
  await new Promise((r) => setTimeout(r, 250));
  const fn = responses[name];
  if (!fn) return { ok: true, data: null };
  return { ok: true, data: fn(payload || {}) };
}

export const view = {
  theme: { enable: async () => {} },
  getContext: async () => ({
    extension: MODAL
      ? { modal: { view: MODAL, issueKey: 'PAY-41', projectKey: 'PAY' } }
      : { type: TYPE, issue: { key: params.get('issue') || 'PAY-41' }, project: { key: 'PAY' } },
  }),
  close: async () => console.log('[mock] view.close'),
};

export class Modal {
  constructor(opts) {
    this.opts = opts;
  }
  open() {
    console.log('[mock] Modal.open', this.opts);
  }
}

export const router = { open: (u) => console.log('[mock] router.open', u), navigate: (u) => console.log('[mock] router.navigate', u) };
export const events = { on: () => ({ unsubscribe() {} }), emit: () => {} };
export const requestJira = async () => ({ ok: true, json: async () => ({}) });
