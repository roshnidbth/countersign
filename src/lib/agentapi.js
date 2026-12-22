// What agents can do through Countersign (shared by the Rovo agent, MCP tools and the demo).
// Agents can check, ask and act under a mandate. They can never grant mandates or approve requests.
import { checkAuthorization, execute, resolveChange, alreadyThere } from './gateway.js';
import { requireSight } from './access.js';
import { createRequest, describeRequest } from './requests.js';
import { rememberAgent } from './audit.js';
import { delegateAgentId } from './engine.js';
import { getUser } from './jira.js';
import { clampText, GatewayError } from './util.js';

export async function operatorFrom(accountId) {
  if (!accountId) return null;
  const u = await getUser(accountId);
  return { accountId, displayName: u?.displayName || 'Unknown user' };
}

export function agentFor(operator, agentName, channel) {
  const name = clampText(String(agentName || '').trim() || (channel === 'rovo' ? 'Rovo agent' : 'AI agent'), 60);
  return {
    agentId: delegateAgentId(operator?.accountId, name),
    agentName: name,
    agentKind: 'delegate',
    delegateOf: operator?.accountId || null,
    delegateName: operator?.displayName || null,
    channel,
  };
}

function whoDecides({ approver }) {
  return approver?.accountId ? `${approver.displayName} has been asked to countersign it. Why them: ${approver.why}.` : `${approver?.why || 'Anyone who could make this change can sign'}.`;
}

// Works out what is being asked, but only for a work item the person running the agent can see.
async function resolveFor(operator, input) {
  const resolving = resolveChange(input);
  resolving.catch(() => {}); // whether they may look decides first, so nothing about a hidden work item gets out
  const permissions = await requireSight(input.issueKey, operator?.accountId || null);
  return { ...(await resolving), permissions };
}

export async function agentCheck({ issueKey, action, field, value, agentName, operator, channel }) {
  const agent = agentFor(operator, agentName, channel);
  const { issue, change, permissions } = await resolveFor(operator, { issueKey, action, field, value });
  const res = await checkAuthorization({ issue, change, agentName: agent.agentName, operator, permissions });
  await rememberAgent(res.issue.projectKey, agent);
  return { ...res, agent };
}

// Do it if mandated; otherwise open a countersign request and report who must decide.
export async function agentPerform({ issueKey, action, field, value, rationale, agentName, operator, channel, cloudId }) {
  const check = await agentCheck({ issueKey, action, field, value, agentName, operator, channel });
  const { issue, change, agent } = check;
  if (change.already) return { status: 'no-change', message: `Nothing to do: ${alreadyThere(issue, change)}. Nothing was changed.`, issueKey: issue.key };
  if (check.allowed) {
    const rec = await execute({ issue, change, value, agent, mandate: check.mandate, channel });
    return {
      status: 'done',
      message: `${rec.detail}. Recorded under ${check.mandate.grantedByName}'s mandate ${check.mandate.id}.`,
      issueKey: issue.key,
      mandateId: check.mandate.id,
      authorizedBy: check.mandate.grantedByName,
    };
  }
  if (check.paused) {
    return {
      status: 'paused',
      message: `Not done: ${check.reason}. No agent can change work in ${issue.projectKey} until a person resumes them. Do not retry or work around this; tell the user.`,
      issueKey: issue.key,
    };
  }
  const { request, duplicate } = await createRequest({
    issue,
    change,
    value,
    rationale,
    agent,
    channel,
    cloudId,
    verdictReason: check.reason,
  });
  return {
    status: 'pending-countersign',
    message: `${duplicate ? 'A request is already waiting' : 'Not done yet'}: no human has authorized ${agent.agentName} to ${describeRequest(
      request,
    )} (${check.reason}). ${whoDecides(request)} Do not retry or work around this; tell the user the change is waiting for a human.`,
    requestId: request.id,
    approver: request.approver?.displayName || null,
    issueKey: issue.key,
  };
}

export async function agentRequest({ issueKey, action, field, value, rationale, agentName, operator, channel, cloudId }) {
  if (!rationale) throw new GatewayError('Explain why the change is needed so the approver can decide');
  const agent = agentFor(operator, agentName, channel);
  const { issue, change } = await resolveFor(operator, { issueKey, action, field, value });
  if (change.already) return { status: 'no-change', message: `Nothing to ask for: ${alreadyThere(issue, change)}. Nothing was changed.`, issueKey: issue.key };
  const { request, duplicate } = await createRequest({ issue, change, value, rationale, agent, channel, cloudId });
  return {
    status: duplicate ? 'already-pending' : 'requested',
    message: `${duplicate ? 'Already waiting' : 'Requested'}: a person must countersign before ${agent.agentName} can ${describeRequest(request)}. ${whoDecides(request)}`,
    requestId: request.id,
    approver: request.approver?.displayName || null,
    approverReason: request.approver?.why || null,
  };
}
