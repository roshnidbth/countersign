// Backend for the Countersign UI (Jira issue panel, project page, global page, admin page).
import { getSettings, saveSettings, getAppAccount } from './lib/settings.js';
import {
  myself,
  listProjects,
  recentProjects,
  hasGlobalAdmin,
  searchUsers,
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
import { withBriefs } from './lib/brief.js';
import { suggestMandates } from './lib/insight.js';
import { listValues, get, keys, bust } from './lib/store.js';
import { delegateAgentId } from './lib/engine.js';
import { errorMessage, DAY } from './lib/util.js';
import { APP_UUID } from './appinfo.js';

const users = new Map();

async function whoAmI(req) {
  const accountId = req.context.accountId;
  if (!accountId) throw new Error('Sign in to use Countersign');
  if (users.has(accountId)) return users.get(accountId);
  let displayName = 'You';
  try {
    displayName = (await myself('user')).displayName || displayName;
  } catch {
    /* keep default */
  }
  const me = { accountId, displayName };
  users.set(accountId, me);
  return me;
}

function cloudIdOf(req) {
  if (req.context.cloudId) return req.context.cloudId;
  const install = String(req.context.installContext || '');
  return install.includes('/') ? install.split('/').pop() : null;
}

// Wraps every resolver so the UI always gets { ok, data } or { ok: false, error }.
function safe(fn) {
  return async (req) => {
    try {
      return { ok: true, data: await fn(req.payload || {}, req) };
    } catch (err) {
      console.error('resolver error', err?.message, err?.stack?.split('\n').slice(0, 3).join(' | '));
      return { ok: false, error: errorMessage(err) };
    }
  };
}

function mcpEndpoint() {
  return APP_UUID ? `https://mcp.atlassian.com/forge/${APP_UUID}` : null;
}

async function requireProjectWrite(projectKey) {
  const perms = await myProjectPermissions(projectKey, ['EDIT_ISSUES', 'TRANSITION_ISSUES', 'BROWSE_PROJECTS']);
  if (!perms.BROWSE_PROJECTS) throw new Error(`You cannot see project ${projectKey}`);
  return perms;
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
        pending,
        mandates: ledger.mandates.map((m) => ({ ...m, description: describeMandate(m) })),
      };
    }),
  );

  resolver.define(
    'project.overview',
    safe(async ({ projectKey, days = 30 }, req) => {
      const ledger = await projectLedger(projectKey, { days, max: 100, cloudId: cloudIdOf(req) });
      const [requests, mandates, audit, gate] = await Promise.all([
        listRequests(projectKey),
        listMandates(projectKey),
        listAudit({ projectKey, max: 12 }),
        get(keys.gate(projectKey)),
      ]);
      const since = Date.now() - days * DAY;
      const stops = ledger.records.stops.filter((s) => s.ts >= since).sort((a, b) => b.ts - a.ts);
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
        audit,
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
        stops: ledger.records.stops,
        summary: ledger.summary,
        issuesScanned: ledger.issues.length,
      };
    }),
  );

  resolver.define(
    'mandates.list',
    safe(async ({ projectKey }) => {
      const mandates = await listMandates(projectKey);
      return mandates.map((m) => ({ ...m, description: describeMandate(m) }));
    }),
  );

  resolver.define(
    'mandates.create',
    safe(async (input, req) => {
      const me = await whoAmI(req);
      const perms = await requireProjectWrite(input.projectKey);
      const caps = input.capabilities || [];
      if ((caps.includes('edit') || caps.includes('assign') || caps.includes('comment')) && !perms.EDIT_ISSUES) {
        throw new Error('You can only delegate what you can do yourself: you cannot edit work in this project');
      }
      if (caps.includes('transition') && !perms.TRANSITION_ISSUES) {
        throw new Error('You can only delegate what you can do yourself: you cannot move work in this project');
      }
      let agent = { agentId: input.agentId, agentName: input.agentName, agentKind: input.agentKind };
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
      const m = await createMandate({ ...input, ...agent }, me, { source: 'manual' });
      await bust(`overview:${input.projectKey}`);
      return { ...m, description: describeMandate(m) };
    }),
  );

  resolver.define(
    'mandates.revoke',
    safe(async ({ projectKey, id }, req) => {
      const me = await whoAmI(req);
      await requireProjectWrite(projectKey);
      const m = await revokeMandate(projectKey, id, me);
      return { ...m, description: describeMandate(m) };
    }),
  );

  resolver.define('project.statuses', safe(async ({ projectKey }) => projectStatuses(projectKey)));

  resolver.define(
    'agents.list',
    safe(async ({ projectKey }) => {
      const [known, requests, mandates] = await Promise.all([listKnownAgents(projectKey), listRequests(projectKey), listMandates(projectKey)]);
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
      const all = await listRequests(projectKey);
      return withBriefs(status ? all.filter((r) => r.status === status) : all, all, { cloudId: cloudIdOf(req) });
    }),
  );

  resolver.define(
    'requests.decide',
    safe(async (input, req) => {
      const me = await whoAmI(req);
      return decideRequest(input, me, cloudIdOf(req));
    }),
  );

  resolver.define(
    'review.change',
    safe(async (input, req) => {
      const me = await whoAmI(req);
      return reviewChange(input, me);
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
      if (!(await hasGlobalAdmin())) throw new Error('Only Jira admins can change Countersign settings');
      return saveSettings(patch);
    }),
  );

  resolver.define(
    'agents.pause',
    safe(async ({ projectKey, reason }, req) => {
      const me = await whoAmI(req);
      const perms = await requireProjectWrite(projectKey);
      if (!perms.EDIT_ISSUES && !perms.TRANSITION_ISSUES) throw new Error(`You need to be able to change work in ${projectKey} to pause its agents`);
      return pauseAgents(projectKey, reason, me);
    }),
  );

  resolver.define(
    'agents.resume',
    safe(async ({ projectKey }, req) => {
      const me = await whoAmI(req);
      const state = await pauseState(projectKey);
      if (state.active && state.active.by !== me.accountId) {
        const perms = await myProjectPermissions(projectKey, ['ADMINISTER_PROJECTS']);
        if (!perms.ADMINISTER_PROJECTS) throw new Error(`Only ${state.active.byName} or an admin of ${projectKey} can resume its agents`);
      }
      return resumeAgents(projectKey, me);
    }),
  );

  resolver.define(
    'gate.try',
    safe(async ({ projectKey }, req) => {
      const me = await whoAmI(req);
      await requireProjectWrite(projectKey);
      return tryGate(projectKey, me);
    }),
  );

  resolver.define('users.search', safe(async ({ query }) => (query ? searchUsers(query) : [])));

  resolver.define('audit.list', safe(async ({ projectKey }) => listAudit({ projectKey, max: 100 })));

  resolver.define(
    'demo.step',
    safe(async ({ step, state }, req) => {
      const me = await whoAmI(req);
      await requireProjectWrite(state.projectKey);
      return runDemoStep(step, state, me, cloudIdOf(req));
    }),
  );
}
