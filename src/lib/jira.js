// Thin wrapper over the Jira Cloud REST API.
// `who` is 'user' (runs with the current user's permissions) or 'app' (runs as the Countersign app account).
import api, { route } from '@forge/api';

function client(who) {
  return who === 'user' ? api.asUser() : api.asApp();
}

export class JiraError extends Error {
  constructor(status, body, path) {
    const detail = summarize(body);
    super(`Jira returned ${status}${detail ? `: ${detail}` : ''}`);
    this.status = status;
    this.body = body;
    this.path = path;
    this.userMessage = detail || `Jira returned ${status}`;
  }
}

function summarize(body) {
  if (!body) return '';
  if (typeof body === 'string') return body.slice(0, 300);
  const msgs = [...(body.errorMessages || [])];
  if (body.errors && typeof body.errors === 'object') {
    for (const [k, v] of Object.entries(body.errors)) msgs.push(`${k}: ${v}`);
  }
  if (body.message) msgs.push(body.message);
  return msgs.join('; ').slice(0, 300);
}

export async function jira(who, path, { method = 'GET', body, headers = {} } = {}) {
  const res = await client(who).requestJira(path, {
    method,
    headers: {
      Accept: 'application/json',
      ...(body !== undefined ? { 'Content-Type': 'application/json' } : {}),
      ...headers,
    },
    ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
  });
  if (res.status === 204) return null;
  const text = await res.text();
  let data = null;
  if (text) {
    try {
      data = JSON.parse(text);
    } catch {
      data = text;
    }
  }
  if (!res.ok) throw new JiraError(res.status, data, String(path));
  return data;
}

// ---------- users ----------

export async function myself(who = 'user') {
  return jira(who, route`/rest/api/3/myself`);
}

export async function getUser(accountId) {
  try {
    return await jira('app', route`/rest/api/3/user?accountId=${accountId}`);
  } catch {
    return null;
  }
}

export async function searchUsers(query) {
  const res = await jira('user', route`/rest/api/3/user/search?query=${query}&maxResults=10`);
  return (res || []).map((u) => ({
    accountId: u.accountId,
    displayName: u.displayName,
    accountType: u.accountType,
    avatar: u.avatarUrls?.['24x24'],
  }));
}

export async function hasGlobalAdmin() {
  try {
    const res = await jira('user', route`/rest/api/3/mypermissions?permissions=ADMINISTER`);
    return Boolean(res?.permissions?.ADMINISTER?.havePermission);
  } catch {
    return false;
  }
}

export async function myIssuePermissions(issueKey, permissions = ['EDIT_ISSUES', 'TRANSITION_ISSUES', 'BROWSE_PROJECTS']) {
  const list = permissions.join(',');
  const res = await jira('user', route`/rest/api/3/mypermissions?issueKey=${issueKey}&permissions=${list}`);
  const out = {};
  for (const p of permissions) out[p] = Boolean(res?.permissions?.[p]?.havePermission);
  return out;
}

export async function myProjectPermissions(projectKey, permissions = ['ADMINISTER_PROJECTS', 'BROWSE_PROJECTS']) {
  const list = permissions.join(',');
  const res = await jira('user', route`/rest/api/3/mypermissions?projectKey=${projectKey}&permissions=${list}`);
  const out = {};
  for (const p of permissions) out[p] = Boolean(res?.permissions?.[p]?.havePermission);
  return out;
}

// Whether an account holds a permission on a work item or in a project. The app asks, so it works without a session.
// Jira does not count security levels here (see isRestricted).
export async function accountHas(accountId, permission, { issueKey, projectKey }) {
  try {
    const res = await jira(
      'app',
      issueKey
        ? route`/rest/api/3/user/permission/search?permissions=${permission}&issueKey=${issueKey}&accountId=${accountId}`
        : route`/rest/api/3/user/permission/search?permissions=${permission}&projectKey=${projectKey}&accountId=${accountId}`,
    );
    return (res || []).some((u) => u.accountId === accountId);
  } catch (err) {
    if ([400, 404].includes(err.status)) return false;
    throw err;
  }
}

// ---------- projects ----------

export async function listProjects(who = 'user') {
  const found = [];
  for (let page = 0; page < 6; page++) {
    const res = await jira(who, route`/rest/api/3/project/search?startAt=${found.length}&maxResults=50&orderBy=name&expand=lead`);
    found.push(...(res?.values || []));
    if (res?.isLast !== false || !res?.values?.length) break;
  }
  return found.map((p) => ({
    id: p.id,
    key: p.key,
    name: p.name,
    avatar: p.avatarUrls?.['24x24'],
    lead: p.lead ? { accountId: p.lead.accountId, displayName: p.lead.displayName } : null,
    style: p.style,
  }));
}

// Projects the current user viewed most recently (most recent first).
export async function recentProjects() {
  try {
    const res = await jira('user', route`/rest/api/3/project/recent?maxResults=10`);
    return (res || []).map((p) => p.key);
  } catch {
    return [];
  }
}

export async function getProject(projectKey, who = 'app') {
  return jira(who, route`/rest/api/3/project/${projectKey}?expand=lead`);
}

// Every status work in this project can be in, once each.
export async function projectStatuses(projectKey) {
  const res = await jira('user', route`/rest/api/3/project/${projectKey}/statuses`);
  const byName = new Map();
  for (const type of res || []) {
    for (const s of type.statuses || []) if (!byName.has(s.name)) byName.set(s.name, { id: s.id, name: s.name, category: s.statusCategory?.key || null });
  }
  const order = { new: 0, indeterminate: 1, done: 2 };
  return [...byName.values()].sort((a, b) => (order[a.category] ?? 1) - (order[b.category] ?? 1));
}

export async function getVersions(projectKey, who = 'user') {
  const res = await jira(who, route`/rest/api/3/project/${projectKey}/versions`);
  return (res || []).map((v) => ({
    id: v.id,
    name: v.name,
    released: Boolean(v.released),
    archived: Boolean(v.archived),
    releaseDate: v.releaseDate || null,
  }));
}

export async function createVersion(projectId, name, description, releaseDate) {
  return jira('user', route`/rest/api/3/version`, {
    method: 'POST',
    body: { projectId: Number(projectId), name, description, ...(releaseDate ? { releaseDate } : {}) },
  });
}

export async function getCreateIssueTypes(projectKey) {
  const res = await jira('user', route`/rest/api/3/issue/createmeta/${projectKey}/issuetypes?maxResults=50`);
  return res?.issueTypes || res?.values || [];
}

// ---------- issues ----------

const ISSUE_FIELDS = 'summary,status,project,issuetype,priority,assignee,reporter,creator,created,updated,labels,fixVersions';
const SIGN_OFF = 'countersign'; // the work item property that Jira indexes for search (see signoff.js)

// A work item can be limited to some of the people who see its project. The app itself sees them all, so lists it
// reads for someone else leave those out.
const RESTRICTIONS = ['security', 'issuerestriction'];
const isRestricted = ({ fields = {} }) => Boolean(fields.security) || Object.values(fields.issuerestriction?.issuerestrictions || {}).some((v) => v?.length);
const fieldsFor = (who, fields) => (who === 'app' ? [...fields, ...RESTRICTIONS] : fields);
const forReader = (who, issues) => (who === 'app' ? issues.filter((i) => !isRestricted(i)) : issues);

export async function getIssue(issueKey, who = 'user') {
  return jira(who, route`/rest/api/3/issue/${issueKey}?fields=${ISSUE_FIELDS}`);
}

export async function searchIssues(jql, { who = 'user', max = 100, fields = ISSUE_FIELDS.split(',') } = {}) {
  const issues = [];
  let nextPageToken;
  do {
    const body = { jql, fields: fieldsFor(who, fields), properties: [SIGN_OFF], maxResults: Math.min(100, max - issues.length) };
    if (nextPageToken) body.nextPageToken = nextPageToken;
    const res = await jira(who, route`/rest/api/3/search/jql`, { method: 'POST', body });
    issues.push(...(res?.issues || []));
    nextPageToken = res?.nextPageToken;
  } while (nextPageToken && issues.length < max);
  return forReader(who, issues);
}

// Up to 100 work items by key. Jira leaves out the ones that are gone or that `who` cannot see.
export async function bulkIssues(issueKeys, fields, who = 'user') {
  if (!issueKeys.length) return [];
  const res = await jira(who, route`/rest/api/3/issue/bulkfetch`, { method: 'POST', body: { issueIdsOrKeys: issueKeys, fields: fieldsFor(who, fields) } });
  return forReader(who, res?.issues || []);
}

// Reads work items to update their own property, so nothing is left out here and nothing is shown to anyone.
export async function issuesForSignOff(issueKeys) {
  const res = await jira('app', route`/rest/api/3/issue/bulkfetch`, { method: 'POST', body: { issueIdsOrKeys: issueKeys, fields: ISSUE_FIELDS.split(','), properties: [SIGN_OFF] } });
  return res?.issues || [];
}

export async function setSignOff(issueKey, value) {
  return jira('app', route`/rest/api/3/issue/${issueKey}/properties/${SIGN_OFF}`, { method: 'PUT', body: value });
}

export async function getChangelog(issueKey, who = 'user') {
  const histories = [];
  let startAt = 0;
  for (let page = 0; page < 10; page++) {
    const res = await jira(who, route`/rest/api/3/issue/${issueKey}/changelog?startAt=${startAt}&maxResults=100`);
    const values = res?.values || [];
    histories.push(...values);
    if (res?.isLast || values.length === 0) break;
    startAt += values.length;
  }
  return histories;
}

// Fetches changelogs for many issues at once. Returns Map(issueId -> histories[]).
export async function bulkChangelogs(issueIds, who = 'user') {
  const map = new Map(issueIds.map((id) => [String(id), []]));
  if (!issueIds.length) return map;
  try {
    for (let i = 0; i < issueIds.length; i += 1000) {
      const chunk = issueIds.slice(i, i + 1000).map(String);
      let nextPageToken;
      let guard = 0;
      do {
        const body = { issueIdsOrKeys: chunk, maxResults: 1000 };
        if (nextPageToken) body.nextPageToken = nextPageToken;
        const res = await jira(who, route`/rest/api/3/changelog/bulkfetch`, { method: 'POST', body });
        for (const log of res?.issueChangeLogs || []) {
          const key = String(log.issueId);
          if (!map.has(key)) map.set(key, []);
          map.get(key).push(...(log.changeHistories || []));
        }
        nextPageToken = res?.nextPageToken;
        guard++;
      } while (nextPageToken && guard < 20);
    }
    return map;
  } catch (err) {
    // Fall back to one call per issue (slower, but works everywhere).
    for (const id of issueIds) {
      try {
        map.set(String(id), await getChangelog(String(id), who));
      } catch {
        map.set(String(id), []);
      }
    }
    return map;
  }
}

export async function getComments(issueKey, who = 'user') {
  const res = await jira(who, route`/rest/api/3/issue/${issueKey}/comment?maxResults=100&orderBy=created`);
  return res?.comments || [];
}

export async function getTransitions(issueKey, who = 'app') {
  const res = await jira(who, route`/rest/api/3/issue/${issueKey}/transitions`);
  return res?.transitions || [];
}

export async function getStatus(statusId, who = 'app') {
  const s = await jira(who, route`/rest/api/3/status/${statusId}`);
  return { id: String(s.id), name: s.name, category: s.statusCategory?.key || null };
}

export async function linkIssues(blockerKey, blockedKey, who = 'user') {
  return jira(who, route`/rest/api/3/issueLink`, {
    method: 'POST',
    body: { type: { name: 'Blocks' }, inwardIssue: { key: blockerKey }, outwardIssue: { key: blockedKey } },
  });
}

export async function transitionIssue(issueKey, transitionId, who = 'app') {
  return jira(who, route`/rest/api/3/issue/${issueKey}/transitions`, {
    method: 'POST',
    body: { transition: { id: String(transitionId) } },
  });
}

export async function editIssue(issueKey, payload, who = 'app') {
  return jira(who, route`/rest/api/3/issue/${issueKey}?notifyUsers=false`, { method: 'PUT', body: payload });
}

export async function assignIssue(issueKey, accountId, who = 'app') {
  return jira(who, route`/rest/api/3/issue/${issueKey}/assignee`, { method: 'PUT', body: { accountId } });
}

export async function addComment(issueKey, adfBody, who = 'app') {
  return jira(who, route`/rest/api/3/issue/${issueKey}/comment`, { method: 'POST', body: { body: adfBody } });
}

export async function createIssue(fields, who = 'user') {
  return jira(who, route`/rest/api/3/issue`, { method: 'POST', body: { fields } });
}

export async function notifyUsers(issueKey, subject, textBody, accountIds) {
  if (!accountIds?.length) return;
  try {
    await jira('app', route`/rest/api/3/issue/${issueKey}/notify`, {
      method: 'POST',
      body: {
        subject,
        textBody,
        to: { users: accountIds.map((accountId) => ({ accountId })) },
      },
    });
  } catch (err) {
    console.warn('notify failed', err.message);
  }
}

export function browseUrl(baseUrl, issueKey) {
  return baseUrl ? `${baseUrl.replace(/\/$/, '')}/browse/${issueKey}` : `/browse/${issueKey}`;
}

// The site base URL (for links in comments, reports and Rovo replies).
export async function siteBaseUrl() {
  try {
    const res = await jira('app', route`/rest/api/3/serverInfo`);
    return res?.baseUrl || '';
  } catch {
    return '';
  }
}
