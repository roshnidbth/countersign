// What agents can do through Countersign (shared by the Rovo agent, MCP tools and the demo).
// Agents can check, ask and act under a mandate. They can never grant mandates or approve requests.
import { checkAuthorization, execute, resolveChange, GatewayError } from './gateway.js';
import { createRequest, describeRequest } from './requests.js';
import { rememberAgent } from './audit.js';
import { delegateAgentId } from './engine.js';
import { getUser } from './jira.js';
import { clampText } from './util.js';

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

export async function agentCheck({ issueKey, action, field, value, agentName, operator, channel }) {
  const agent = agentFor(operator, agentName, channel);
  const res = await checkAuthorization({ issueKey, action, field, value, agentName: agent.agentName, operator });
  await rememberAgent(res.issue.projectKey, agent);
  return { ...res, agent };
}

// Do it if mandated; otherwise open a countersign request and report who must decide.
export async function agentPerform({ issueKey, action, field, value, rationale, agentName, operator, channel, cloudId }) {
  const check = await agentCheck({ issueKey, action, field, value, agentName, operator, channel });
  const { issue, change, agent } = check;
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
    )} (${check.reason}). ${request.approver?.displayName || 'A project admin'} has been asked to countersign it.${
      request.approver?.why ? ` Why them: ${request.approver.why}.` : ''
    } Do not retry or work around this; tell the user the change is waiting for a human.`,
    requestId: request.id,
    approver: request.approver?.displayName || null,
    issueKey: issue.key,
  };
}

export async function agentRequest({ issueKey, action, field, value, rationale, agentName, operator, channel, cloudId }) {
  if (!rationale) throw new GatewayError('Explain why the change is needed so the approver can decide');
  const agent = agentFor(operator, agentName, channel);
  const { issue, change } = await resolveChange({ issueKey, action, field, value });
  const { request, duplicate } = await createRequest({ issue, change, value, rationale, agent, channel, cloudId });
  return {
    status: duplicate ? 'already-pending' : 'requested',
    message: `${duplicate ? 'Already waiting' : 'Requested'}: ${request.approver?.displayName || 'a project admin'} must countersign before ${
      agent.agentName
    } can ${describeRequest(request)}.`,
    requestId: request.id,
    approver: request.approver?.displayName || null,
    approverReason: request.approver?.why || null,
  };
}
