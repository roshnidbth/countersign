// Builds ledgers (who pressed go on every change) for one work item or a whole project.
import { getIssue, getChangelog, getComments, searchIssues, bulkChangelogs } from './jira.js';
import { keys, listValues } from './store.js';
import { getSettings, getAppAccount } from './settings.js';
import { listMandates } from './mandates.js';
import { pauseState, pauseWindows } from './pause.js';
import {
  entriesFromHistories,
  creationEntry,
  commentEntries,
  applyAttributions,
  judge,
  summarize,
  needsReview,
} from './engine.js';
import { agentAttributions } from './attribution.js';
import { DAY, GatewayError, isProjectKey } from './util.js';

export function normalizeIssue(raw) {
  const f = raw.fields || {};
  return {
    id: String(raw.id),
    key: raw.key,
    summary: f.summary || '',
    status: f.status?.name || null,
    statusCategory: f.status?.statusCategory?.key || null,
    projectKey: f.project?.key || String(raw.key).split('-')[0],
    projectName: f.project?.name || null,
    issueType: f.issuetype?.name || null,
    issueTypeIcon: f.issuetype?.iconUrl || null,
    priority: f.priority?.name || null,
    assignee: f.assignee
      ? { accountId: f.assignee.accountId, displayName: f.assignee.displayName, accountType: f.assignee.accountType }
      : null,
    reporter: f.reporter || null,
    creator: f.creator || null,
    created: f.created,
    updated: f.updated,
    labels: f.labels || [],
    fixVersions: (f.fixVersions || []).map((v) => ({ id: v.id, name: v.name })),
    signOff: raw.properties?.countersign || null, // what Jira's search knows so far
  };
}

async function context() {
  const [settings, app] = await Promise.all([getSettings(), getAppAccount()]);
  return { settings, appAccountId: app.accountId, agentAccounts: settings.agentAccounts };
}

export async function loadRecords(projectKey, issueKey) {
  const [mandates, gateway, reviews, stops, pause] = await Promise.all([
    listMandates(projectKey),
    listValues(keys.gatewayPrefix(projectKey, issueKey), 2000),
    listValues(keys.reviewPrefix(projectKey, issueKey), 2000),
    listValues(keys.stopPrefix(projectKey, issueKey), 500),
    pauseState(projectKey),
  ]);
  return { mandates, gateway, reviews, stops, pause, pauses: pauseWindows(pause) };
}

export async function issueLedger(issueKey, { who = 'user', includeComments = true, cloudId = null } = {}) {
  const raw = await getIssue(issueKey, who);
  const issue = normalizeIssue(raw);
  const ctx = await context();
  const [histories, comments, records, attributions] = await Promise.all([
    getChangelog(issue.key, who),
    includeComments ? getComments(issue.key, who).catch(() => []) : [],
    loadRecords(issue.projectKey, issue.key),
    agentAttributions(cloudId, [issue.key], who),
  ]);
  const entries = [
    creationEntry(issue, ctx),
    ...entriesFromHistories(issue, histories, ctx),
    ...commentEntries(issue, comments, ctx),
    ...gatewayComments(issue, records.gateway),
  ].filter(Boolean);
  const judged = judge(applyAttributions(entries, attributions.byIssue), records);
  return {
    issue,
    entries: judged,
    seesBuiltInAgents: attributions.available,
    summary: summarize(judged),
    records,
    mandates: records.mandates.filter((m) => !m.issueKey || m.issueKey === issue.key),
  };
}

// Comments posted through the gateway are recorded by Countersign directly.
function gatewayComments(issue, gateway) {
  return gateway
    .filter((g) => g.kind === 'perform' && g.action === 'comment')
    .map((g) => ({
      id: `gc-${g.id}`,
      historyId: `gateway-${g.id}`,
      ts: g.ts,
      issueKey: issue.key,
      issueId: issue.id,
      issueSummary: issue.summary,
      projectKey: issue.projectKey,
      actor: { id: 'countersign', name: 'Countersign', type: 'countersign', kind: 'countersign' },
      field: 'Comment',
      fieldId: 'comment',
      from: null,
      to: g.value ? String(g.value).slice(0, 140) : null,
      capability: 'comment',
    }));
}

// Ledger for every work item updated in the last `days` days (default 30), or the whole history of `rawIssues`.
export async function projectLedger(projectKey, { days = 30, max = 100, jql, rawIssues = null, who = 'user', cloudId = null } = {}) {
  if (!isProjectKey(projectKey)) throw new GatewayError('That is not a Jira project key');
  const query = jql || `project = "${projectKey}" AND updated >= -${Math.max(1, Math.round(Number(days)) || 30)}d ORDER BY updated DESC`;
  const issues = (rawIssues || (await searchIssues(query, { who, max }))).map(normalizeIssue);
  const ctx = await context();
  const [logs, records, attributions] = await Promise.all([
    bulkChangelogs(issues.map((i) => i.id), who),
    loadRecords(projectKey),
    agentAttributions(cloudId, issues.map((i) => i.key), who),
  ]);
  const since = jql || rawIssues ? 0 : Date.now() - days * DAY;
  const entries = [];
  for (const issue of issues) {
    const histories = logs.get(String(issue.id)) || [];
    const created = creationEntry(issue, ctx);
    if (created && created.ts >= since) entries.push(created);
    for (const e of entriesFromHistories(issue, histories, ctx)) if (e.ts >= since) entries.push(e);
    for (const e of gatewayComments(issue, records.gateway.filter((g) => g.issueKey === issue.key))) {
      if (e.ts >= since) entries.push(e);
    }
  }
  const judged = judge(applyAttributions(entries, attributions.byIssue), records);
  return { issues, entries: judged, summary: summarize(judged), records, seesBuiltInAgents: attributions.available };
}

export function reviewQueue(entries) {
  return entries.filter(needsReview);
}
