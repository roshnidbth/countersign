// Countersign requests: an agent asks, the accountable human decides, Countersign executes.
import { keys, get, set, listValues } from './store.js';
import { createMandate } from './mandates.js';
import { recordAudit, rememberAgent } from './audit.js';
import { suggestApprover } from './graph.js';
import { addComment, notifyUsers, siteBaseUrl, browseUrl } from './jira.js';
import { execute, resolveChange, alreadyThere } from './gateway.js';
import { getSettings } from './settings.js';
import { uid, same, clampText, adfDoc, adfText, adfMention, adfPanel, DAY, GatewayError } from './util.js';
import { describeChange } from './engine.js';
import { pauseState } from './pause.js';
import { withBriefs } from './brief.js';
import { issuePermissions, projectPermissions, couldSign } from './access.js';
import { cannotDecide, cannotGrant } from './signrules.js';
import { noteSignOff } from './signoff.js';

const REQUEST_TTL = 7 * DAY;

// Infinitive phrasing: "<agent> wants to move PROJ-1 to Done".
export function describeRequest(r) {
  switch (r.action) {
    case 'transition':
      return `move ${r.issueKey} to ${r.to || r.value}`;
    case 'assign':
      return r.to || r.value ? `assign ${r.issueKey} to ${r.to || r.value}` : `unassign ${r.issueKey}`;
    case 'comment':
      return `comment on ${r.issueKey}`;
    case 'edit':
      return String(r.value ?? '').length > 80 ? `change ${r.field} on ${r.issueKey}` : `set ${r.field} on ${r.issueKey} to "${r.value}"`;
    default:
      return `${describeChange({ capability: r.action, field: r.field, from: r.from, to: r.to })} on ${r.issueKey}`;
  }
}

export function withState(r, now = Date.now()) {
  if (r.status === 'pending' && r.createdAt + REQUEST_TTL < now) return { ...r, status: 'expired' };
  return r;
}

export async function listRequests(projectKey, { status } = {}) {
  const all = (await listValues(keys.requestPrefix(projectKey), 1000)).map((r) => withState(r));
  return all.filter((r) => !status || r.status === status).sort((a, b) => b.createdAt - a.createdAt);
}

export async function getRequest(projectKey, id) {
  const r = await get(keys.request(projectKey, id));
  return r ? withState(r) : null;
}

// Creates (or returns the existing pending) request for an agent change.
export async function createRequest({ issue, change, value, rationale, agent, channel, cloudId, verdictReason }) {
  const pending = await listRequests(issue.projectKey, { status: 'pending' });
  const dup = pending.find(
    (r) =>
      r.agentId === agent.agentId &&
      r.issueKey === issue.key &&
      r.action === change.capability &&
      same(r.field, change.field) &&
      same(r.to, change.to) &&
      (r.toId || null) === (change.toId || null),
  );
  if (dup) return { request: dup, duplicate: true };

  const settings = await getSettings();
  const approver = await suggestApprover({
    cloudId,
    issue,
    maySign: async (accountId) => !(settings.requireSeparateApprover && accountId === agent.delegateOf) && couldSign(accountId, issue.key, change.capability),
    requesterAccountId: agent.delegateOf,
    useGraph: channel !== 'trigger',
    // Jira calls the workflow gate without a user session, so the graph is asked as the app there.
    graphWho: channel === 'gate' ? 'app' : 'user',
  });
  const now = Date.now();
  const request = {
    id: uid('R'),
    status: 'pending',
    createdAt: now,
    issueKey: issue.key,
    issueId: issue.id,
    issueSummary: issue.summary,
    projectKey: issue.projectKey,
    action: change.capability,
    field: change.field,
    from: change.from ?? null,
    to: change.to ?? null,
    toId: change.toId || null,
    value: value ?? change.to ?? null,
    toCategory: change.toCategory || null,
    rationale: clampText(rationale || 'No reason given', 600),
    agentId: agent.agentId,
    agentName: agent.agentName,
    agentKind: agent.agentKind || 'delegate',
    delegateOf: agent.delegateOf || null,
    delegateName: agent.delegateName || null,
    channel: channel || 'agent',
    blockedBecause: verdictReason || null,
    approver,
    goals: approver.goals || [],
  };
  await set(keys.request(issue.projectKey, request.id), request);
  await rememberAgent(issue.projectKey, { ...agent, channel });
  await recordAudit({
    type: 'request.created',
    projectKey: issue.projectKey,
    issueKey: issue.key,
    byAccountId: agent.delegateOf,
    byName: agent.agentName,
    subject: describeRequest(request),
    detail: request.rationale,
    requestId: request.id,
  });

  // The workflow gate runs while Jira holds the work item, so it announces the request from a queue afterwards.
  if (channel !== 'gate') await announceRequest(request);
  await noteSignOff(issue.key);
  return { request, duplicate: false };
}

// Tells people about a new request: a comment on the work item and an email to the approver.
export async function announceRequest(request) {
  const { approver } = request;
  const issue = { key: request.issueKey };
  const agent = { agentName: request.agentName, delegateName: request.delegateName };
  const settings = await getSettings();
  const comment = async () => {
    if (!settings.commentOnRequests) return;
    try {
      const line = [
        adfText('Countersign request: ', [{ type: 'strong' }]),
        adfText(`${agent.agentName}${agent.delegateName ? ` (operated by ${agent.delegateName})` : ''} wants to `),
        adfText(describeRequest(request).replace(/^./, (c) => c.toLowerCase())),
        adfText('.'),
      ];
      const why = [adfText(request.channel === 'gate' ? 'What happened: ' : 'Why: ', [{ type: 'strong' }]), adfText(request.rationale)];
      const who = approver.accountId
        ? [adfText('Countersign needed from '), adfMention(approver.accountId, approver.displayName), adfText(` (${approver.why}).`)]
        : [adfText(`${approver.why}.`)];
      // The text of a proposed comment stays in the panel: posting it here would publish it before anyone signed.
      const read = request.action === 'comment' ? 'Read the comment, then approve or decline it' : 'Approve or decline it';
      const how = [adfText(`${read} in the Countersign panel on this work item.`, [{ type: 'em' }])];
      await addComment(issue.key, adfDoc([adfPanel('note', [line, why, who, how])]), 'app');
    } catch (err) {
      console.warn('request comment failed', err.message);
    }
  };
  const notify = async () => {
    if (!approver.accountId) return;
    const base = await siteBaseUrl();
    await notifyUsers(
      issue.key,
      `Countersign needed: ${agent.agentName} wants to change ${issue.key}`,
      `${agent.agentName} wants to ${describeRequest(request)}.\nWhy: ${request.rationale}\nYou were picked because you ${approver.why.replace(/^./, (c) => c.toLowerCase())}.\nReview it: ${browseUrl(base, issue.key)}`,
      [approver.accountId],
    );
  };
  await Promise.all([comment(), notify()]);
}

// A person approves or declines a request. `decider` comes from the Forge context.
export async function decideRequest({ projectKey, id, decision, scope = 'once', days, executeNow = true, note }, decider, cloudId = null) {
  const r = await getRequest(projectKey, id);
  if (!r) throw new GatewayError('Request not found');
  if (r.status !== 'pending') throw new GatewayError(`This request is already ${r.status}`);
  // The decider must be allowed to make this change themselves. What they were shown is kept with the decision.
  const [settings, pause, permissions, seen] = await Promise.all([
    getSettings(),
    pauseState(projectKey),
    issuePermissions(r.issueKey),
    listRequests(projectKey)
      .then((all) => withBriefs([r], all, { cloudId }))
      .then(([b]) => b.brief || [])
      .catch(() => []),
  ]);
  const problem = cannotDecide({
    request: r,
    decision,
    personId: decider.accountId,
    permissions,
    fourEyes: settings.requireSeparateApprover,
    paused: Boolean(pause.active),
  });
  if (problem) throw new GatewayError(problem);
  if (decision === 'approve' && scope === 'project') {
    // This one signature would cover work items they have not looked at, so their permission has to cover the project.
    const tooWide = cannotGrant({ projectKey, capabilities: [r.action], agentId: r.agentId, personId: decider.accountId, permissions: await projectPermissions(projectKey) });
    if (tooWide) throw new GatewayError(tooWide);
  }

  const now = Date.now();
  const agent = {
    agentId: r.agentId,
    agentName: r.agentName,
    agentKind: r.agentKind,
    delegateOf: r.delegateOf,
    delegateName: r.delegateName,
    channel: r.channel,
  };

  // Someone else already made the same change, so the request has nothing left to ask for.
  if (decision === 'close') {
    if (!seen.some((b) => b.kind === 'already')) throw new GatewayError('This request still needs an answer: countersign it or decline it');
    const closed = { ...r, status: 'closed', decidedAt: now, decidedBy: decider.accountId, decidedByName: decider.displayName, seen };
    await set(keys.request(r.projectKey, r.id), closed);
    await recordAudit({
      type: 'request.closed',
      projectKey: r.projectKey,
      issueKey: r.issueKey,
      byAccountId: decider.accountId,
      byName: decider.displayName,
      subject: describeRequest(r),
      detail: 'The work item was already there',
      requestId: r.id,
    });
    return closed;
  }

  if (decision !== 'approve') {
    const updated = {
      ...r,
      status: 'denied',
      decidedAt: now,
      decidedBy: decider.accountId,
      decidedByName: decider.displayName,
      note: note ? clampText(note, 400) : null,
      seen,
    };
    await set(keys.request(r.projectKey, r.id), updated);
    await recordAudit({
      type: 'request.denied',
      projectKey: r.projectKey,
      issueKey: r.issueKey,
      byAccountId: decider.accountId,
      byName: decider.displayName,
      subject: describeRequest(r),
      detail: note || '',
      requestId: r.id,
    });
    try {
      await addComment(
        r.issueKey,
        adfDoc([
          adfPanel('error', [
            [
              adfText(`${decider.displayName} declined `, [{ type: 'strong' }]),
              adfText(`${r.agentName}'s request to ${describeRequest(r).replace(/^./, (c) => c.toLowerCase())}.`),
            ],
            note ? [adfText(`Note: ${note}`)] : null,
          ].filter(Boolean)),
        ]),
        'app',
      );
    } catch (err) {
      console.warn('deny comment failed', err.message);
    }
    return updated;
  }

  const scopeDays = scope === 'once' ? 1 : Number(days) || settings.defaultDays || 7;
  const mandate = await createMandate(
    {
      agentId: r.agentId,
      agentName: r.agentName,
      agentKind: r.agentKind,
      delegateOf: r.delegateOf,
      delegateName: r.delegateName,
      projectKey: r.projectKey,
      issueKey: scope === 'project' ? null : r.issueKey,
      capabilities: [r.action],
      fields: r.action === 'edit' && r.field ? [r.field] : [],
      statuses: r.action === 'transition' && r.to ? [r.to] : [],
      reason: `${r.channel === 'gate' ? 'Signed after the workflow gate stopped the move' : `Countersigned request: ${r.rationale}`}${note ? ` (note: ${note})` : ''}`,
      days: scopeDays,
      maxUses: scope === 'once' ? 1 : null,
    },
    decider,
    { source: 'request', requestId: r.id },
  );

  let execution = null;
  if (executeNow) {
    try {
      const { issue, change } = await resolveChange({ issueKey: r.issueKey, action: r.action, field: r.field, value: r.value, toId: r.action === 'assign' ? r.toId : null });
      if (change.already) throw new GatewayError(`${alreadyThere(issue, change)}, so there was nothing left to change`);
      const rec = await execute({
        issue,
        change,
        value: r.value,
        agent,
        mandate,
        requestId: r.id,
        approvedBy: decider,
        channel: r.channel,
        seen,
      });
      execution = { status: 'done', detail: rec.detail, gatewayId: rec.id };
    } catch (err) {
      execution = { status: 'failed', error: err.userMessage || err.message };
    }
  }

  const updated = {
    ...r,
    status: 'approved',
    decidedAt: now,
    decidedBy: decider.accountId,
    decidedByName: decider.displayName,
    scope,
    mandateId: mandate.id,
    note: note ? clampText(note, 400) : null,
    seen,
    execution,
  };
  await set(keys.request(r.projectKey, r.id), updated);
  await recordAudit({
    type: 'request.approved',
    projectKey: r.projectKey,
    issueKey: r.issueKey,
    byAccountId: decider.accountId,
    byName: decider.displayName,
    subject: describeRequest(r),
    detail: `${scope === 'once' ? 'One-time' : scope === 'issue' ? `This work item, ${scopeDays} days` : `Whole project, ${scopeDays} days`}${
      execution ? `; ${execution.status === 'done' ? 'executed' : `execution failed: ${execution.error}`}` : ''
    }`,
    requestId: r.id,
    mandateId: mandate.id,
  });
  try {
    await addComment(
      r.issueKey,
      adfDoc([
        adfPanel('success', [
          [
            adfText(`${decider.displayName} countersigned `, [{ type: 'strong' }]),
            adfText(`${r.agentName}'s request to ${describeRequest(r).replace(/^./, (c) => c.toLowerCase())}.`),
          ],
          [
            adfText(
              execution?.status === 'done'
                ? `Countersign carried it out and recorded the chain of custody (mandate ${mandate.id}).`
                : execution?.status === 'failed'
                  ? `Countersign could not carry it out: ${execution.error}`
                  : `The agent may now do this (mandate ${mandate.id}).`,
            ),
          ],
        ]),
      ]),
      'app',
    );
  } catch (err) {
    console.warn('approve comment failed', err.message);
  }
  return updated;
}
