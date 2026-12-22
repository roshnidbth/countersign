// Who may see what. Countersign's storage knows nothing about Jira permissions, so every read and every tool call
// checks the person behind it with Jira first. An agent never sees or does more than the person running it.
//
// Jira is asked with the person's own session. An MCP client can call before Atlassian has set one up; then the app
// asks Jira about that person's account instead, and leaves out every work item with a restriction of its own.
import { accountHas, bulkIssues, myIssuePermissions, myProjectPermissions } from './jira.js';
import { GatewayError, isIssueKey, isProjectKey, needsConsent } from './util.js';
import { NEEDS, SIGNER_PERMISSIONS } from './signrules.js';

const noSession = (err) => [401, 403].includes(err?.status) || /consent|asUser|user context|authenticat|authori/i.test(err?.message || '');
const notThere = (err) => [400, 404].includes(err?.status);

// Without a session the app asks about the account instead, as long as Atlassian says whose account it is.
function accountBehind(err, accountId) {
  if (!noSession(err) || (!accountId && needsConsent(err))) throw err;
  if (!accountId) throw new GatewayError('Atlassian did not say who is asking, so nothing was shown or changed');
  return accountId;
}

const none = (permissions) => Object.fromEntries(permissions.map((p) => [p, false]));

function hidden({ issueKey, projectKey }) {
  return new GatewayError(`${issueKey || `Project ${projectKey}`} does not exist, or you cannot see it`);
}

// `where` is { issueKey } or { projectKey }. `accountId` says whom to ask about if there is no session.
async function permissionsOf(where, permissions, accountId) {
  try {
    return where.issueKey ? await myIssuePermissions(where.issueKey, permissions) : await myProjectPermissions(where.projectKey, permissions);
  } catch (err) {
    if (notThere(err)) return none(permissions);
    accountBehind(err, accountId);
  }
  const [open, ...held] = await Promise.all([
    where.issueKey ? bulkIssues([where.issueKey], ['status'], 'app') : [where],
    ...permissions.map((p) => accountHas(accountId, p, where)),
  ]);
  return open.length ? Object.fromEntries(permissions.map((p, i) => [p, held[i]])) : none(permissions);
}

export const issuePermissions = (issueKey, accountId = null) => permissionsOf({ issueKey }, SIGNER_PERMISSIONS, accountId);

export async function projectPermissions(projectKey, accountId = null) {
  if (!isProjectKey(projectKey)) throw hidden({ projectKey });
  return permissionsOf({ projectKey }, SIGNER_PERMISSIONS, accountId);
}

// Throws unless this person can see the project (and, if asked, change work in it).
export async function requireProject(projectKey, { write = false, accountId = null } = {}) {
  const may = await projectPermissions(projectKey, accountId);
  if (!may.BROWSE_PROJECTS) throw hidden({ projectKey });
  if (write && !may.EDIT_ISSUES && !may.TRANSITION_ISSUES) throw new GatewayError(`You need to be able to change work in ${projectKey} to do this`);
  return may;
}

// What this person may do to a work item. Throws if they cannot even see it.
export async function requireSight(issueKey, accountId) {
  if (!isIssueKey(issueKey)) throw new GatewayError(`"${issueKey}" is not a Jira work item key like PROJ-123`);
  const key = String(issueKey).trim().toUpperCase();
  const may = await issuePermissions(key, accountId);
  if (!may.BROWSE_PROJECTS) throw hidden({ issueKey: key });
  return may;
}

// Reads for an agent: with the session of the person running it, or as the app once Jira says this account may look.
export async function asCaller(accountId, where, read) {
  try {
    return await read('user');
  } catch (err) {
    accountBehind(err, accountId);
    await (where.issueKey ? requireSight(where.issueKey, accountId) : requireProject(where.projectKey, { accountId }));
    return read('app');
  }
}

// The work items out of `issueKeys` that this person can see, with their fields. Jira leaves out the rest.
export async function visibleIssues(issueKeys, fields = ['status'], who = 'user') {
  const wanted = [...new Set(issueKeys.filter(isIssueKey))];
  const pages = [];
  for (let i = 0; i < wanted.length; i += 100) pages.push(bulkIssues(wanted.slice(i, i + 100), fields, who));
  return new Map((await Promise.all(pages)).flat().map((i) => [i.key, i.fields || {}]));
}

// A filter for stored rows: a restriction can hide single work items inside a project a person can see.
// `known` are keys this person has already been shown by Jira.
export async function sightOf(rows, known = [], who = 'user') {
  const already = new Set(known);
  const seen = await visibleIssues(rows.map((r) => r.issueKey).filter((k) => k && !already.has(k)), undefined, who);
  return (row) => !row.issueKey || already.has(row.issueKey) || seen.has(row.issueKey);
}

// Whether someone else could sign for this kind of change. Only decides whom to ask, so a failed lookup counts as yes:
// their own permissions are checked again when they sign.
export async function couldSign(accountId, issueKey, action) {
  try {
    const held = await Promise.all(['BROWSE_PROJECTS', NEEDS[action]].map((p) => accountHas(accountId, p, { issueKey })));
    return held.every(Boolean);
  } catch (err) {
    console.warn('could not check who may sign', err.message);
    return true;
  }
}
