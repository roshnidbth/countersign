// Rovo actions, also exposed as MCP tools through the rovo:mcp module.
// Identity comes from the Forge context, never from LLM-chosen inputs.
import { agentCheck, agentPerform, agentRequest, operatorFrom } from './lib/agentapi.js';
import { issueLedger, projectLedger, reviewQueue } from './lib/ledger.js';
import { narrate, describeChange } from './lib/engine.js';
import { listRequests, getRequest, describeRequest } from './lib/requests.js';
import { listReleases, releaseReport } from './lib/release.js';
import { listValues, keys } from './lib/store.js';
import { isIssueKey, projectOf, errorMessage, same } from './lib/util.js';

function callerOf(payload, context) {
  const accountId =
    context?.principal?.accountId || context?.accountId || payload?.context?.accountId || payload?.accountId || null;
  const install = String(context?.installContext || '');
  const cloudId = payload?.context?.cloudId || (install.includes('/') ? install.split('/').pop() : null);
  // Rovo chat passes the calling agent's id; MCP clients do not.
  const viaRovo = Boolean(payload?.context?.agentId || payload?.context?.jira || payload?.context?.confluence);
  return { accountId, cloudId, inProduct: viaRovo, viaRovo };
}

function channelOf(payload, caller) {
  return caller.viaRovo ? 'rovo' : 'mcp';
}

function issueKeyFrom(payload) {
  const candidates = [payload?.issueKey, payload?.workItem, payload?.context?.jira?.issueKey];
  for (const c of candidates) if (c && isIssueKey(c)) return String(c).trim().toUpperCase();
  return candidates.find(Boolean) ? String(candidates.find(Boolean)) : null;
}

function projectKeyFrom(payload) {
  if (payload?.projectKey) return String(payload.projectKey).trim().toUpperCase();
  if (payload?.context?.jira?.projectKey) return String(payload.context.jira.projectKey).toUpperCase();
  const issueKey = issueKeyFrom(payload);
  return issueKey && isIssueKey(issueKey) ? projectOf(issueKey) : null;
}

// Prefer the caller's own permissions; some MCP clients cannot act as the user yet, so fall back to the app.
async function asCallerOrApp(fn) {
  try {
    return await fn('user');
  } catch (err) {
    if ([401, 403].includes(err?.status) || /consent|asUser|user context|authori/i.test(err?.message || '')) {
      return fn('app');
    }
    throw err;
  }
}

function fail(err) {
  const message = errorMessage(err);
  console.warn('action failed', message);
  return { status: 'error', message };
}

function logCall(name, payload, context) {
  try {
    console.log(
      `[countersign] ${name}`,
      JSON.stringify({
        inputs: { ...payload, context: undefined },
        productContext: payload?.context ? Object.keys(payload.context) : null,
        contextKeys: context ? Object.keys(context) : null,
        principal: context?.principal ? 'present' : 'absent',
      }),
    );
  } catch {
    /* logging must never break an action */
  }
}

export async function csCheck(payload, context) {
  logCall('check', payload, context);
  try {
    const caller = callerOf(payload, context);
    const operator = await operatorFrom(caller.accountId);
    const res = await agentCheck({
      issueKey: issueKeyFrom(payload),
      action: payload.action,
      field: payload.field,
      value: payload.value,
      agentName: payload.agent,
      operator: { ...operator, canUseAsUser: caller.inProduct },
      channel: channelOf(payload, caller),
    });
    return {
      allowed: res.allowed,
      summary: res.allowed
        ? `Yes. ${res.agent.agentName} may do this under ${res.mandate.grantedByName}'s mandate ${res.mandate.id}${
            res.mandate.reason ? ` ("${res.mandate.reason}")` : ''
          }. Use the perform tool to carry it out so it is recorded.`
        : res.paused
          ? `No. ${res.reason}. No agent can change work here until a person resumes them. Stop and tell the user.`
          : `No. ${res.reason}. Use the request tool (with a clear rationale) so the accountable person can countersign it.`,
      issueKey: res.issue.key,
      change: { action: res.change.capability, field: res.change.field, to: res.change.to },
      mandateId: res.mandate?.id || null,
      agentsPaused: Boolean(res.paused),
    };
  } catch (err) {
    return fail(err);
  }
}

export async function csPerform(payload, context) {
  logCall('perform', payload, context);
  try {
    const caller = callerOf(payload, context);
    const operator = await operatorFrom(caller.accountId);
    return await agentPerform({
      issueKey: issueKeyFrom(payload),
      action: payload.action,
      field: payload.field,
      value: payload.value,
      rationale: payload.rationale,
      agentName: payload.agent,
      operator: { ...operator, canUseAsUser: caller.inProduct },
      channel: channelOf(payload, caller),
      cloudId: caller.cloudId,
    });
  } catch (err) {
    return fail(err);
  }
}

export async function csRequest(payload, context) {
  logCall('request', payload, context);
  try {
    const caller = callerOf(payload, context);
    const operator = await operatorFrom(caller.accountId);
    return await agentRequest({
      issueKey: issueKeyFrom(payload),
      action: payload.action,
      field: payload.field,
      value: payload.value,
      rationale: payload.rationale,
      agentName: payload.agent,
      operator,
      channel: channelOf(payload, caller),
      cloudId: caller.cloudId,
    });
  } catch (err) {
    return fail(err);
  }
}

// A stopped attempt became a request. Say how that request ended, so nobody suggests what was just declined.
async function withOutcomes(stops) {
  const recent = [...stops].sort((a, b) => b.ts - a.ts).slice(0, 8);
  return Promise.all(
    recent.map(async (s) => {
      const r = s.requestId ? await getRequest(s.projectKey, s.requestId).catch(() => null) : null;
      if (!r) return s;
      const by = r.decidedByName || 'A person';
      const outcome =
        r.status === 'approved'
          ? `${by} then signed for it`
          : r.status === 'denied'
            ? `${by} declined it`
            : r.status === 'closed'
              ? `${by} closed the request, because the work item was already there`
              : r.status === 'pending'
                ? `It is waiting for ${r.approver?.displayName || 'a project admin'} to decide`
                : 'Nobody decided on it in time';
      return { ...s, outcome };
    }),
  );
}

export async function csProvenance(payload, context) {
  logCall('provenance', payload, context);
  try {
    const issueKey = issueKeyFrom(payload);
    if (!issueKey || !isIssueKey(issueKey)) return { status: 'error', message: 'Give a work item key such as PROJ-123' };
    const { cloudId } = callerOf(payload, context);
    const ledger = await asCallerOrApp((who) => issueLedger(issueKey, { who, cloudId }));
    const s = ledger.summary;
    return {
      issueKey,
      title: ledger.issue.summary,
      status: ledger.issue.status,
      chainOfCustody: narrate(issueKey, ledger.entries, await withOutcomes(ledger.records.stops)),
      totals: {
        changes: s.total,
        agentChanges: s.agentChanges,
        authorizedAgentChanges: s.authorized,
        needsReview: s.needsReview,
      },
    };
  } catch (err) {
    return fail(err);
  }
}

export async function csFindings(payload, context) {
  logCall('findings', payload, context);
  try {
    const projectKey = projectKeyFrom(payload);
    if (!projectKey) return { status: 'error', message: 'Which project? Give a project key such as PROJ' };
    const days = Math.min(90, Math.max(1, Number(payload?.days) || 7));
    const { cloudId } = callerOf(payload, context);
    const ledger = await asCallerOrApp((who) => projectLedger(projectKey, { days, max: 100, who, cloudId }));
    const queue = reviewQueue(ledger.entries);
    const stopped = ledger.records.stops.filter((s) => s.kind !== 'held' && s.ts >= Date.now() - days * 86400000).sort((a, b) => b.ts - a.ts);
    return {
      projectKey,
      days,
      coverage: `${ledger.summary.coverage}% of ${ledger.summary.agentChanges} agent change(s) were authorized by a human`,
      unauthorizedCount: queue.length,
      unauthorized: queue.slice(0, 15).map((e) => ({
        issueKey: e.issueKey,
        when: new Date(e.ts).toISOString(),
        agent: e.actor.name,
        change: describeChange(e),
        why: e.reason,
      })),
      stoppedAtGateCount: stopped.length,
      stoppedAtGate: stopped.slice(0, 10).map((s) => ({
        issueKey: s.issueKey,
        when: new Date(s.ts).toISOString(),
        agent: s.actorName,
        tried: `move it from ${s.from} to ${s.to}`,
        why: s.reason,
        result: 'stopped before anything changed',
      })),
      agents: ledger.summary.agents.slice(0, 8).map((a) => ({ agent: a.name, changes: a.total, authorized: a.authorized, trust: `${a.trust}%` })),
    };
  } catch (err) {
    return fail(err);
  }
}

export async function csRelease(payload, context) {
  logCall('release', payload, context);
  try {
    const projectKey = projectKeyFrom(payload);
    if (!projectKey) return { status: 'error', message: 'Which project? Give a project key such as PROJ' };
    const releases = await listReleases(projectKey);
    if (!releases.length) return { status: 'error', message: `${projectKey} has no releases (fix versions)` };
    const wanted = String(payload?.version || '').trim();
    const version =
      releases.find((v) => same(v.name, wanted) || String(v.id) === wanted) ||
      releases.find((v) => wanted && v.name.toLowerCase().includes(wanted.toLowerCase())) ||
      releases.find((v) => !v.released) ||
      releases[0];
    const report = await releaseReport(projectKey, version.id, callerOf(payload, context).cloudId);
    return {
      release: version.name,
      readyToShip: report.ready,
      verdict: report.verdict,
      totals: report.totals,
      agentChanges: {
        authorizedBeforehand: report.totals.authorized,
        reviewedAfterwards: report.totals.agentChanges - report.totals.authorized - report.totals.open,
        stillNeedDecision: report.totals.open,
      },
      needsDecision: report.items
        .filter((i) => i.openFindings)
        .map((i) => ({ issueKey: i.key, findings: i.findings.map((f) => `${f.agent} ${f.change}: ${f.reason}`) })),
    };
  } catch (err) {
    return fail(err);
  }
}

export async function csPending(payload, context) {
  logCall('pending', payload, context);
  try {
    const projectKey = projectKeyFrom(payload);
    const requests = projectKey
      ? await listRequests(projectKey, { status: 'pending' })
      : (await listValues(keys.requestPrefix(), 500)).filter((r) => r.status === 'pending');
    return {
      pending: requests.length,
      requests: requests.slice(0, 20).map((r) => ({
        id: r.id,
        issueKey: r.issueKey,
        agent: r.agentName,
        operatedBy: r.delegateName,
        wants: describeRequest(r),
        why: r.rationale,
        approver: r.approver?.displayName || null,
        since: new Date(r.createdAt).toISOString(),
      })),
      note: 'Only a person can countersign, in the Countersign panel on the work item or the Countersign page.',
    };
  } catch (err) {
    return fail(err);
  }
}
