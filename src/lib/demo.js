// A guided demo scenario that runs on any Jira site through the same code paths agents use.
// Real work items, a real mandate, real gateway executions and requests, and one simulated
// "rogue" bot change that bypasses the gateway, so every verdict type shows up.
import { getProject, getCreateIssueTypes, createVersion, createIssue, getTransitions, editIssue, assignIssue } from './jira.js';
import { createMandate } from './mandates.js';
import { agentPerform, agentFor } from './agentapi.js';
import { recordBypass } from './gateway.js';
import { normalizeIssue } from './ledger.js';
import { getIssue } from './jira.js';
import { GatewayError } from './gateway.js';

export const DEMO_AGENT = 'release-bot (demo)';

const STORIES = [
  { summary: 'Rotate the payment gateway API keys before release 2.4', description: 'Security runbook step 4.' },
  { summary: 'Retry failed card authorizations at checkout', description: 'Customer escalation from support.' },
  { summary: 'Raise the fraud-score threshold to 0.82', description: 'Agreed in the risk review.' },
  { summary: 'Disable promo-code stacking (hotfix)', description: 'Finance asked for this after the weekend promo.' },
];

export const DEMO_STEPS = ['setup', 'mandate', 'agent', 'rogue', 'human'];

export async function runDemoStep(step, state, user, cloudId) {
  switch (step) {
    case 'setup':
      return setup(state, user);
    case 'mandate':
      return grant(state, user);
    case 'agent':
      return agentWork(state, user, cloudId);
    case 'rogue':
      return rogue(state, user);
    case 'human':
      return human(state, user);
    default:
      throw new GatewayError(`Unknown demo step ${step}`);
  }
}

async function setup(state, user) {
  const project = await getProject(state.projectKey, 'user');
  const types = await getCreateIssueTypes(project.key);
  const type =
    types.find((t) => !t.subtask && /^task$/i.test(t.name)) ||
    types.find((t) => !t.subtask && /story/i.test(t.name)) ||
    types.find((t) => !t.subtask);
  if (!type) throw new GatewayError('This project has no work type Countersign can create');
  let version = null;
  try {
    version = await createVersion(project.id, `Release 2.4 (Countersign demo ${new Date().toISOString().slice(5, 16).replace('T', ' ')})`, 'Created by the Countersign demo');
  } catch (err) {
    console.log('demo: could not create a release, continuing without one', err.message);
  }
  const issues = [];
  for (const s of STORIES) {
    const fields = {
      project: { key: project.key },
      summary: s.summary,
      issuetype: { id: String(type.id) },
      labels: ['countersign-demo'],
    };
    if (version) fields.fixVersions = [{ id: String(version.id) }];
    let created;
    try {
      created = await createIssue(fields, 'user');
    } catch (err) {
      if (version) {
        delete fields.fixVersions;
        created = await createIssue(fields, 'user');
      } else throw err;
    }
    issues.push(created.key);
  }
  return {
    ...state,
    projectId: project.id,
    versionId: version?.id || null,
    versionName: version?.name || null,
    issues,
    log: [...(state.log || []), `${user.displayName} created ${issues.length} work items${version ? ` in ${version.name}` : ''}.`],
  };
}

async function statusTargets(issueKey) {
  const transitions = await getTransitions(issueKey, 'user');
  const progress = transitions.find((t) => t.to?.statusCategory?.key === 'indeterminate');
  const done = transitions.find((t) => t.to?.statusCategory?.key === 'done');
  return { progress: progress?.to?.name || null, done: done?.to?.name || null };
}

async function grant(state, user) {
  const targets = await statusTargets(state.issues[0]);
  if (!targets.progress) throw new GatewayError('The demo needs a workflow with an "in progress" status');
  const agent = agentFor(user, DEMO_AGENT, 'demo');
  const mandate = await createMandate(
    {
      agentId: agent.agentId,
      agentName: agent.agentName,
      agentKind: 'delegate',
      delegateOf: agent.delegateOf,
      delegateName: agent.delegateName,
      projectKey: state.projectKey,
      capabilities: ['transition'],
      statuses: [targets.progress],
      reason: 'Release 2.4 runbook: release-bot may start work, nothing more (agreed in sprint planning).',
      days: 7,
    },
    user,
    { source: 'demo' },
  );
  return {
    ...state,
    progressName: targets.progress,
    doneName: targets.done,
    mandateId: mandate.id,
    log: [...state.log, `${user.displayName} granted ${DEMO_AGENT} a 7-day mandate: may move work to ${targets.progress}.`],
  };
}

async function agentWork(state, user, cloudId) {
  const common = { agentName: DEMO_AGENT, operator: user, channel: 'demo', cloudId };
  const log = [...state.log];
  const a = await agentPerform({
    ...common,
    issueKey: state.issues[0],
    action: 'transition',
    value: state.progressName,
    rationale: 'Starting the key rotation as scheduled in the runbook.',
  });
  log.push(`${DEMO_AGENT} moved ${state.issues[0]} to ${state.progressName}: ${a.status === 'done' ? 'allowed by the mandate' : a.status}.`);
  const b = await agentPerform({
    ...common,
    issueKey: state.issues[1],
    action: 'edit',
    field: 'priority',
    value: 'Highest',
    rationale: 'Checkout failures are spiking in the last hour; this should jump the queue.',
  });
  log.push(`${DEMO_AGENT} tried to raise ${state.issues[1]} to Highest priority: blocked, countersign requested from ${b.approver || 'an admin'}.`);
  if (state.doneName) {
    const c = await agentPerform({
      ...common,
      issueKey: state.issues[2],
      action: 'transition',
      value: state.doneName,
      rationale: 'All automated checks passed, closing it to unblock the release.',
    });
    log.push(`${DEMO_AGENT} tried to close ${state.issues[2]}: outside its mandate, countersign requested from ${c.approver || 'an admin'}.`);
  }
  return { ...state, log };
}

async function rogue(state, user) {
  const key = state.issues[3];
  const issue = normalizeIssue(await getIssue(key, 'app'));
  const agent = agentFor(user, 'nightly-cleanup-bot (demo)', 'direct');
  await recordBypass({
    issue,
    fields: ['labels'],
    agent,
    note: 'Simulated: a script called the Jira API directly, skipping Countersign',
  });
  await editIssue(key, { update: { labels: [{ add: 'skip-qa' }] } }, 'app');
  return {
    ...state,
    log: [...state.log, `nightly-cleanup-bot (demo) quietly added the label skip-qa to ${key} without asking anyone. Countersign flagged it.`],
  };
}

async function human(state, user) {
  try {
    await assignIssue(state.issues[1], user.accountId, 'user');
  } catch (err) {
    console.log('demo: assign failed', err.message);
  }
  return {
    ...state,
    done: true,
    log: [...state.log, `${user.displayName} assigned ${state.issues[1]} to themselves (a human change, no countersign needed).`],
  };
}
