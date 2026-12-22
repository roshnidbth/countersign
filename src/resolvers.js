// Backend for the Countersign UI (Jira issue panel, project page, global page, admin page).
import { getSettings, saveSettings, getAppAccount } from './lib/settings.js';
import {
  myself,
  listProjects,
  recentProjects,
  hasGlobalAdmin,
  searchUsers,
  getUser,
  myProjectPermissions,
  siteBaseUrl,
  projectStatuses,
} from './lib/jira.js';
import { issueLedger, projectLedger, reviewQueue } from './lib/ledger.js';
import { listMandates, createMandate, revokeMandate, describeMandate } from './lib/mandates.js';
import { listRequests, decideRequest } from './lib/requests.js';
import { reviewChange, canRevert } from './lib/reviews.js';
import { listReleases, releaseReport, publishReport, confluenceSpaces } from './lib/release.js';
import { listAudit, listKnownAgents } from './lib/audit.js';
import { runDemoStep, tryGate, DEMO_STEPS } from './lib/demo.js';
import { pauseState, pauseAgents, resumeAgents } from './lib/pause.js';
import { withBriefs, BRIEF_FIELDS } from './lib/brief.js';
import { requireProject, projectPermissions, issuePermissions, visibleIssues, sightOf } from './lib/access.js';
import { cannotGrant, ownAgent, FOUR_EYES } from './lib/signrules.js';
import { suggestMandates } from './lib/insight.js';
import { noteSignOff, catchUpSignOffs } from './lib/signoff.js';
import { get, keys } from './lib/store.js';
import { delegateAgentId, operatorOf } from './lib/engine.js';
import { errorMessage, needsConsent, toList, projectOf, GatewayError, DAY } from './lib/util.js';
import { APP_UUID } from './appinfo.js';

const users = new Map();

async function whoAmI(req) {
  const accountId = req.context.accountId;
  if (!accountId) throw new GatewayError('Sign in to use Countersign');
  if (users.has(accountId)) return users.get(accountId);
  const found = await myself('user').catch((err) => {
    if (needsConsent(err)) throw err;
    return getUser(accountId);
  });
  // The name goes on every signature, so it is never guessed.
  if (!found?.displayName) throw new GatewayError('Jira could not confirm who you are just now. Try again in a moment.');
  const me = { accountId, displayName: found.displayName };
  users.set(accountId, me);
  return me;
}

function cloudIdOf(req) {
  if (req.context.cloudId) return req.context.cloudId;
  const install = String(req.context.installContext || '');
  return install.includes('/') ? install.split('/').pop() : null;
}

// Wraps every resolver so the UI always gets { ok, data } or { ok: false, error }. Missing consent is the exception:
// Atlassian answers that one with its own "Allow access" screen.
function safe(fn) {
  return async (req) => {
    try {
      return { ok: true, data: await fn(req.payload || {}, req) };
    } catch (err) {
      if (needsConsent(err)) throw err;
      console.error('resolver error', err?.message, err?.stack?.split('\n').slice(0, 3).join(' | '));
      return { ok: false, error: errorMessage(err) };
    }
  };
}

function mcpEndpoint() {
  return APP_UUID ? `https://mcp.atlassian.com/forge/${APP_UUID}` : null;
}

// Loads a project's stored records, but hands them over only to someone who can see the project in Jira.
async function forReader(projectKey, load) {
  const [, data] = await Promise.all([requireProject(projectKey), load()]);
  return data;
}

// Says up front when the four-eyes rule keeps this reader from signing a request.
async function forSigner(requests, req) {
  if (!(await getSettings()).requireSeparateApprover) return requests;
  return requests.map((r) => (r.status === 'pending' && ownAgent(r, req.context.accountId) ? { ...r, cannotSign: FOUR_EYES } : r));
}

async function readable(projectKey, load) {
  const rows = await forReader(projectKey, load);
  return rows.filter(await sightOf(rows));
}

export function defineResolvers(resolver) {
  resolver.define(
    'bootstrap',
    safe(async (_p, req) => {
      const me = await whoAmI(req);
      const [settings, isAdmin, projects, app, baseUrl, recent] = await Promise.all([
        getSettings(),
        hasGlobalAdmin(),
        listProjects('user').catch(() => []),
        getAppAccount(),
        siteBaseUrl(),
        recentProjects(),
      ]);
      // Most recently viewed projects first, so the console opens where the user works.
      const rank = (key) => {
        const i = recent.indexOf(key);
        return i === -1 ? 999 : i;
      };
      const ordered = [...projects].sort((a, b) => rank(a.key) - rank(b.key) || a.name.localeCompare(b.name));
      return {
        me,
        isAdmin,
        settings,
        projects: ordered,
        defaultProject: ordered[0]?.key || null,
        appAccount: app,
        baseUrl,
        mcpEndpoint: mcpEndpoint(),
        demoSteps: DEMO_STEPS,
      };
    }),
  );

  resolver.define(
    'issue.ledger',
    safe(async ({ issueKey }, req) => {
      const ledger = await issueLedger(issueKey, { cloudId: cloudIdOf(req) });
      const all = await listRequests(ledger.issue.projectKey);
      const pending = await withBriefs(
        all.filter((r) => r.status === 'pending' && r.issueKey === ledger.issue.key),
        all,
        { unsignedByIssue: { [ledger.issue.key]: ledger.summary.needsReview }, cloudId: cloudIdOf(req) },
      );
      const { records, ...rest } = ledger;
      return {
        ...rest,
        stops: records.stops,
        pause: records.pause.active,
        entries: ledger.entries.map((e) => ({ ...e, revertable: canRevert(e) })),
        pending: await forSigner(pending, req),
        mandates: ledger.mandates.map((m) => ({ ...m, description: describeMandate(m) })),
      };
    }),
  );

  resolver.define(
    'project.overview',
    safe(async ({ projectKey, days = 30 }, req) => {
      const ledger = await projectLedger(projectKey, { days, max: 100, cloudId: cloudIdOf(req) });
      const [allRequests, allMandates, allAudit, gate] = await Promise.all([
        listRequests(projectKey),
        listMandates(projectKey),
        listAudit({ projectKey, max: 24 }),
        get(keys.gate(projectKey)),
      ]);
      await catchUpSignOffs(ledger, allRequests.filter((r) => r.status === 'pending'));
      const since = Date.now() - days * DAY;
      const allStops = ledger.records.stops.filter((s) => s.ts >= since).sort((a, b) => b.ts - a.ts);
      const canSee = await sightOf([...allRequests, ...allMandates, ...allAudit, ...allStops], ledger.issues.map((i) => i.key));
      const [requests, mandates, audit, stops] = [allRequests, allMandates, allAudit, allStops].map((rows) => rows.filter(canSee));
      const queue = reviewQueue(ledger.entries);
      return {
        summary: ledger.summary,
        issuesScanned: ledger.issues.length,
        pending: requests.filter((r) => r.status === 'pending'),
        recentRequests: requests.slice(0, 8),
        activeMandates: mandates.filter((m) => m.state === 'active').length,
        mandates: mandates.slice(0, 6).map((m) => ({ ...m, description: describeMandate(m) })),
        reviewQueue: queue.slice(0, 50).map((e) => ({ ...e, revertable: canRevert(e) })),
        recentAgentChanges: ledger.entries
          .filter((e) => e.actor.type === 'agent')
          .slice(0, 12)
          .map((e) => ({ ...e, revertable: canRevert(e) })),
        audit: audit.slice(0, 12),
        pause: ledger.records.pause,
        gate,
        stops: stops.slice(0, 20),
        stopCount: stops.length,
        suggestions: suggestMandates({ projectKey, requests, mandates, reviews: ledger.records.reviews }),
      };
    }),
  );

  resolver.define(
    'project.ledger',
    safe(async ({ projectKey, days = 30 }, req) => {
      const ledger = await projectLedger(projectKey, { days, max: 100, cloudId: cloudIdOf(req) });
      return {
        entries: ledger.entries.slice(0, 400).map((e) => ({ ...e, revertable: canRevert(e) })),
        stops: ledger.records.stops.filter(await sightOf(ledger.records.stops, ledger.issues.map((i) => i.key))),
        summary: ledger.summary,
        issuesScanned: ledger.issues.length,
      };
    }),
  );

  resolver.define(
    'mandates.list',
    safe(async ({ projectKey }) => {
      const mandates = await readable(projectKey, () => listMandates(projectKey));
      return mandates.map((m) => ({ ...m, description: describeMandate(m) }));
    }),
  );

  resolver.define(
    'mandates.create',
    safe(async (input, req) => {
      const me = await whoAmI(req);
      const projectKey = String(input.projectKey || '').toUpperCase();
      const issueKey = input.issueKey ? String(input.issueKey).trim().toUpperCase() : null;
      if (issueKey && projectOf(issueKey) !== projectKey) throw new GatewayError(`${issueKey} is not in ${projectKey}`);
      const [settings, permissions] = await Promise.all([getSettings(), issueKey ? issuePermissions(issueKey) : projectPermissions(projectKey)]);
      let agent = { agentId: input.agentId, agentName: input.agentName, agentKind: input.agentKind, delegateOf: operatorOf(input.agentId) };
      if (input.agentKind === 'delegate' && !input.agentId) {
        // A new AI agent operated by the person granting the mandate (or a named operator).
        const operatorId = input.delegateOf || me.accountId;
        agent = {
          agentId: delegateAgentId(operatorId, input.agentName),
          agentName: input.agentName,
          agentKind: 'delegate',
          delegateOf: operatorId,
          delegateName: input.delegateName || (operatorId === me.accountId ? me.displayName : null),
        };
      }
      const problem = cannotGrant({
        projectKey,
        capabilities: toList(input.capabilities),
        agentId: agent.agentId,
        personId: me.accountId,
        permissions,
        fourEyes: settings.requireSeparateApprover,
      });
      if (problem) throw new GatewayError(problem);
      const m = await createMandate({ ...input, ...agent, projectKey, issueKey }, me, { source: 'manual' });
      return { ...m, description: describeMandate(m) };
    }),
  );

  resolver.define(
    'mandates.revoke',
    safe(async ({ projectKey, id }, req) => {
      const me = await whoAmI(req);
      await requireProject(projectKey, { write: true });
      const m = await revokeMandate(projectKey, id, me);
      return { ...m, description: describeMandate(m) };
    }),
  );

  resolver.define('project.statuses', safe(async ({ projectKey }) => projectStatuses(projectKey)));

  resolver.define(
    'agents.list',
    safe(async ({ projectKey }) => {
      const [known, requests, mandates] = await forReader(projectKey, () =>
        Promise.all([listKnownAgents(projectKey), listRequests(projectKey), listMandates(projectKey)]),
      );
      const agents = new Map(known.map((a) => [a.agentId, a]));
      for (const x of [...requests, ...mandates]) {
        if (!x.agentId || agents.has(x.agentId)) continue;
        const { agentId, agentName, agentKind, delegateOf = null, delegateName = null } = x;
        agents.set(agentId, { agentId, agentName, agentKind, delegateOf, delegateName, lastSeen: x.createdAt || 0 });
      }
      return [...agents.values()].sort((a, b) => (b.lastSeen || 0) - (a.lastSeen || 0));
    }),
  );

  resolver.define(
    'requests.list',
    safe(async ({ projectKey, status }, req) => {
      const all = await forReader(projectKey, () => listRequests(projectKey));
      const facts = await visibleIssues(all.map((r) => r.issueKey), BRIEF_FIELDS);
      const rows = all.filter((r) => facts.has(r.issueKey) && (!status || r.status === status));
      return forSigner(await withBriefs(rows, all, { cloudId: cloudIdOf(req), facts }), req);
    }),
  );

  resolver.define(
    'requests.decide',
    safe(async (input, req) => {
      const me = await whoAmI(req);
      const decided = await decideRequest(input, me, cloudIdOf(req));
      await noteSignOff(decided.issueKey);
      return decided;
    }),
  );

  resolver.define(
    'review.change',
    safe(async (input, req) => {
      const me = await whoAmI(req);
      const review = await reviewChange(input, me);
      await noteSignOff(review.issueKey);
      return review;
    }),
  );

  resolver.define('releases.list', safe(async ({ projectKey }) => listReleases(projectKey)));
  resolver.define('releases.report', safe(async ({ projectKey, versionId }, req) => releaseReport(projectKey, versionId, cloudIdOf(req))));
  resolver.define(
    'releases.publish',
    safe(async ({ projectKey, versionId, spaceId }, req) => {
      const me = await whoAmI(req);
      return publishReport(projectKey, versionId, spaceId, me, cloudIdOf(req));
    }),
  );
  resolver.define('confluence.spaces', safe(async () => confluenceSpaces()));

  resolver.define(
    'settings.save',
    safe(async (patch) => {
      if (!(await hasGlobalAdmin())) throw new GatewayError('Only Jira admins can change Countersign settings');
      return saveSettings(patch);
    }),
  );

  resolver.define(
    'agents.pause',
    safe(async ({ projectKey, reason }, req) => {
      const me = await whoAmI(req);
      await requireProject(projectKey, { write: true });
      return pauseAgents(projectKey, reason, me);
    }),
  );

  resolver.define(
    'agents.resume',
    safe(async ({ projectKey }, req) => {
      const me = await whoAmI(req);
      const state = await forReader(projectKey, () => pauseState(projectKey));
      if (state.active && state.active.by !== me.accountId) {
        const perms = await myProjectPermissions(projectKey, ['ADMINISTER_PROJECTS']);
        if (!perms.ADMINISTER_PROJECTS) throw new GatewayError(`Only ${state.active.byName} or an admin of ${projectKey} can resume its agents`);
      }
      return resumeAgents(projectKey, me);
    }),
  );

  resolver.define(
    'gate.try',
    safe(async ({ projectKey }, req) => {
      const me = await whoAmI(req);
      await requireProject(projectKey, { write: true });
      return tryGate(projectKey, me);
    }),
  );

  resolver.define('users.search', safe(async ({ query }) => (query ? searchUsers(query) : [])));

  resolver.define('audit.list', safe(async ({ projectKey }) => readable(projectKey, () => listAudit({ projectKey, max: 100 }))));

  resolver.define(
    'demo.step',
    safe(async ({ step, state }, req) => {
      const me = await whoAmI(req);
      const may = await requireProject(state.projectKey, { write: true });
      if (!may.CREATE_ISSUES || !may.TRANSITION_ISSUES) throw new GatewayError('The demo creates work items and moves them, so pick a project where you can do both');
      return runDemoStep(step, state, me, cloudIdOf(req));
    }),
  );
}
