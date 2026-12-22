// The workflow gate. When an admin adds the "Countersign gate" rule to a workflow transition, Jira calls
// this before anything moves through it, whoever or whatever is making the move.
// An agent without a mandate is stopped before the change happens, and its attempt becomes a request
// for the accountable person to sign.
import { Queue } from '@forge/events';
import { getSettings, getAppAccount } from './lib/settings.js';
import { getUser, getIssue, getStatus, getTransitions } from './lib/jira.js';
import { classifyActor, needsReview } from './lib/engine.js';
import { gateDecision, stopMessage } from './lib/gaterules.js';
import { listMandates, useMandate } from './lib/mandates.js';
import { pauseState, pauseWindows } from './lib/pause.js';
import { issueLedger, normalizeIssue } from './lib/ledger.js';
import { createRequest, getRequest, announceRequest } from './lib/requests.js';
import { recordAudit } from './lib/audit.js';
import { keys, get, set } from './lib/store.js';
import { uid, projectOf } from './lib/util.js';

const followups = new Queue({ key: 'gate-followups' });

const DEADLINE = 9000;
const ATTEMPT_TTL = 60 * 1000;

export async function validateTransition(event, context) {
  const known = { actor: null };
  const started = Date.now();
  let timer;
  try {
    const work = decide(event, context, known);
    work.catch(() => {}); // a late failure after the deadline must not surface as an unhandled rejection
    const res = await Promise.race([
      work,
      new Promise((_, reject) => {
        timer = setTimeout(() => reject(new Error('gate deadline passed')), DEADLINE);
      }),
    ]);
    console.log('[countersign] gate', JSON.stringify({ issue: event?.issue?.key, actor: known.actor?.kind, kind: res.kind, allow: res.allow, ms: Date.now() - started }));
    return res.allow ? { result: true } : { result: false, errorMessage: res.message };
  } catch (err) {
    console.error('[countersign] gate failed', err?.message || err, `after ${Date.now() - started} ms`);
    // If Countersign itself has a problem, people are never locked out of Jira. Agents wait.
    if (known.actor && known.actor.type !== 'human') {
      return { result: false, errorMessage: 'Countersign could not check this agent’s mandate just now, so it was not let through. Try again in a minute.' };
    }
    return { result: true };
  } finally {
    clearTimeout(timer);
  }
}

// Runs a moment after the gate stopped an agent, once Jira has let go of the work item.
export async function onGateFollowup(event) {
  const { projectKey, requestId } = event?.body || {};
  if (!projectKey || !requestId) return;
  const request = await getRequest(projectKey, requestId);
  if (request?.status === 'pending') await announceRequest(request);
}

async function targetStatus(issueKey, toId) {
  try {
    return await getStatus(toId);
  } catch {
    const t = (await getTransitions(issueKey, 'app')).find((x) => String(x.to?.id) === String(toId));
    return { id: String(toId), name: t?.to?.name || 'the next status', category: t?.to?.statusCategory?.key || null };
  }
}

async function decide(event, context, known) {
  const issueKey = event?.issue?.key;
  const accountId = event?.user?.accountId || null;
  if (!issueKey) return { allow: true, kind: 'create' }; // a new work item: there is nothing to guard yet
  const projectKey = projectOf(issueKey);
  const cloudId = event?.context?.cloudId || context?.cloudId || null;

  const [settings, app] = await Promise.all([getSettings(), getAppAccount()]);
  const isApp = Boolean(accountId) && accountId === app.accountId;
  const [user, to, rawIssue, pass] = await Promise.all([
    accountId && !isApp ? getUser(accountId) : null,
    targetStatus(issueKey, event?.transition?.to?.id),
    getIssue(issueKey, 'app'),
    get(keys.pass(issueKey)),
  ]);
  const actor = classifyActor(
    accountId ? { accountId, accountType: isApp ? 'app' : user?.accountType, displayName: isApp ? app.displayName : user?.displayName } : null,
    { appAccountId: app.accountId, agentAccounts: settings.agentAccounts },
  );
  known.actor = actor;

  const issue = normalizeIssue(rawIssue);
  const now = Date.now();
  const change = {
    issueKey,
    issueId: issue.id,
    projectKey,
    capability: 'transition',
    field: 'status',
    fieldId: 'status',
    from: issue.status,
    to: to.name,
    toId: to.id,
    toCategory: to.category,
    ts: now,
  };

  if (actor.type === 'human') {
    const unsigned = settings.gateHoldsPeople
      ? (await issueLedger(issueKey, { who: 'app', includeComments: false, cloudId: null })).entries.filter((e) => needsReview(e) && e.capability !== 'create')
      : [];
    const res = gateDecision({ actor, change, pass, unsigned, holdPeople: settings.gateHoldsPeople, now });
    await noteGate(projectKey, change.to, res);
    if (!res.allow) await recordStop({ change, res, actor });
    return res;
  }

  // A direct call with Countersign's own login (the demo's rogue script does this) is judged as the agent behind it.
  let agent = { agentId: actor.id, agentName: actor.name, agentKind: actor.kind, delegateOf: null, delegateName: null };
  if (actor.type === 'countersign') {
    const attempt = await get(keys.attempt(issueKey));
    if (attempt?.agentId && now - attempt.ts < ATTEMPT_TTL) agent = { ...agent, ...attempt.agent, agentId: attempt.agentId, agentName: attempt.agentName };
  }
  const [mandates, pause] = await Promise.all([listMandates(projectKey), pauseState(projectKey)]);
  const res = gateDecision({
    actor: { ...actor, agentId: agent.agentId },
    change,
    pass,
    mandates: mandates.filter((m) => m.state === 'active'),
    pauses: pauseWindows(pause),
    now,
  });

  if (res.allow) {
    await noteGate(projectKey, change.to, res);
    if (res.mandate?.maxUses) await useMandate(res.mandate);
    return res;
  }
  let request = null;
  if (res.kind === 'stopped') {
    const made = await createRequest({
      issue,
      change,
      value: change.to,
      rationale: 'It tried to make this move without asking. The workflow gate stopped it, so nothing has changed yet.',
      agent,
      channel: 'gate',
      cloudId,
      verdictReason: res.reason,
    });
    request = made.request;
    // Commenting here would wait for Jira, and Jira is waiting for us. The queue does it right after.
    if (!made.duplicate) {
      await followups.push({ body: { projectKey, requestId: request.id }, delayInSeconds: 1 }).catch((err) => console.warn('gate follow-up not queued', err.message));
    }
    res.message = stopMessage({ agentName: agent.agentName, change, approver: request.approver, duplicate: made.duplicate });
  }
  await Promise.all([noteGate(projectKey, change.to, res), recordStop({ change, res, actor, agent, request })]);
  return res;
}

// Where the gate was last seen working. Jira does not tell apps which transitions carry their rule.
async function noteGate(projectKey, statusName, res) {
  try {
    const key = keys.gate(projectKey);
    const g = (await get(key)) || { since: Date.now(), checks: 0, stopped: 0, held: 0, statuses: {} };
    const now = Date.now();
    await set(key, {
      ...g,
      checks: g.checks + 1,
      stopped: g.stopped + (res.kind === 'stopped' || res.kind === 'paused' ? 1 : 0),
      held: g.held + (res.kind === 'held' ? 1 : 0),
      lastRun: now,
      statuses: { ...g.statuses, [statusName]: now },
    });
  } catch (err) {
    console.warn('gate note failed', err.message);
  }
}

async function recordStop({ change, res, actor, agent = null, request = null }) {
  const id = uid('S');
  const person = actor.type === 'human';
  const name = person ? actor.name : agent.agentName;
  try {
    await set(keys.stop(change.projectKey, change.issueKey, change.ts, id), {
      id,
      ts: change.ts,
      kind: res.kind,
      issueKey: change.issueKey,
      projectKey: change.projectKey,
      from: change.from,
      to: change.to,
      actorId: person ? actor.id : agent.agentId,
      actorName: name,
      actorKind: person ? 'human' : agent.agentKind,
      delegateName: agent?.delegateName || null,
      reason: res.reason,
      requestId: request?.id || null,
      askedName: request?.approver?.displayName || null,
    });
    await recordAudit({
      type: person ? 'gate.held' : 'gate.stopped',
      projectKey: change.projectKey,
      issueKey: change.issueKey,
      byAccountId: person ? actor.id : null,
      byName: name,
      subject: `move ${change.issueKey} to ${change.to}`,
      detail: res.reason || '',
    });
  } catch (err) {
    console.warn('gate record failed', err.message);
  }
}
