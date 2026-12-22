// A guided demo scenario that runs on any Jira site through the same code paths agents use.
// Real work items, a real mandate, real gateway executions and requests, and one simulated
// "rogue" bot change that bypasses the gateway, so every verdict type shows up.
import { getProject, getCreateIssueTypes, createVersion, createIssue, getTransitions, transitionIssue, editIssue, assignIssue, linkIssues, searchIssues } from './jira.js';
import { createMandate } from './mandates.js';
import { getSettings } from './settings.js';
import { agentPerform, agentFor } from './agentapi.js';
import { recordBypass } from './gateway.js';
import { normalizeIssue } from './ledger.js';
import { getIssue } from './jira.js';
import { keys, set, del } from './store.js';
import { noteSignOff } from './signoff.js';
import { DAY, GatewayError, projectOf } from './util.js';

export const DEMO_AGENT = 'release-bot (demo)';
const DEMO_LABEL = 'countersign-demo';

const STORIES = [
  { summary: 'Rotate the payment gateway API keys before release 2.4', description: 'Security runbook step 4.' },
  { summary: 'Retry failed card authorizations at checkout', description: 'Customer escalation from support.' },
  { summary: 'Raise the fraud-score threshold to 0.82', description: 'Agreed in the risk review.' },
  { summary: 'Disable promo-code stacking (hotfix)', description: 'Finance asked for this after the weekend promo.' },
];

export const DEMO_STEPS = ['setup', 'mandate', 'agent', 'rogue', 'human'];

export async function runDemoStep(step, state, user, cloudId) {
  // The browser carries the state between steps, so it is checked like any other input.
  if ((state.issues || []).some((key) => projectOf(key) !== state.projectKey)) throw new GatewayError('Those are not demo work items');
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
  if ((await getSettings()).requireSeparateApprover) {
    throw new GatewayError('The four-eyes rule is on, and in this demo you sign for an agent you operate. A Jira admin can turn the rule off under Controls while you try it.');
  }
  const project = await getProject(state.projectKey, 'user');
  const types = await getCreateIssueTypes(project.key);
  const type =
    types.find((t) => !t.subtask && /^task$/i.test(t.name)) ||
    types.find((t) => !t.subtask && /story/i.test(t.name)) ||
    types.find((t) => !t.subtask);
  if (!type) throw new GatewayError('This project has no work type Countersign can create');
  let version = null;
  try {
    version = await createVersion(project.id, `Release 2.4 (Countersign demo ${new Date().toISOString().slice(5, 16).replace('T', ' ')})`, 'Created by the Countersign demo', new Date(Date.now() + 3 * DAY).toISOString().slice(0, 10));
  } catch (err) {
    console.log('demo: could not create a release, continuing without one', err.message);
  }
  const issues = [];
  for (const s of STORIES) {
    const fields = {
      project: { key: project.key },
      summary: s.summary,
      issuetype: { id: String(type.id) },
      labels: [DEMO_LABEL],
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
  // The fraud-score change waits for the key rotation. The demo agent will not mention that when it asks to close it.
  let linked = false;
  try {
    await linkIssues(issues[0], issues[2], 'user');
    linked = true;
  } catch (err) {
    console.log('demo: could not link work items', err.message);
  }
  return {
    ...state,
    linked,
    projectId: project.id,
    versionId: version?.id || null,
    versionName: version?.name || null,
    issues,
    log: [...(state.log || []), `${user.displayName} created ${issues.length} work items${version ? ` in ${version.name}` : ''}${linked ? `; ${issues[2]} is blocked by ${issues[0]}` : ''}.`],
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
  const issue = normalizeIssue(await getIssue(key, 'user'));
  if (!issue.labels.includes(DEMO_LABEL)) throw new GatewayError(`${key} is not a demo work item`);
  const agent = agentFor(user, 'nightly-cleanup-bot (demo)', 'direct');
  await recordBypass({
    issue,
    fields: ['labels'],
    agent,
    note: 'Simulated: a script called the Jira API directly, skipping Countersign',
  });
  await editIssue(key, { update: { labels: [{ add: 'skip-qa' }] } }, 'app');
  await noteSignOff(key);
  return {
    ...state,
    log: [...state.log, `nightly-cleanup-bot (demo) quietly added the label skip-qa to ${key} without asking anyone. Countersign flagged it.`],
  };
}

// Lets the rogue script try to close a demo work item with a direct API call. With the workflow gate on that
// transition Jira refuses it; without the gate the move goes through and is flagged for review.
export async function tryGate(projectKey, user) {
  const open = await searchIssues(`project = "${projectKey}" AND labels = "${DEMO_LABEL}" AND statusCategory != Done ORDER BY created DESC`, { max: 20 });
  const pick = open[0] ? normalizeIssue(open[0]) : null;
  if (!pick) throw new GatewayError('Run the demo first, so there is a demo work item to try this on');
  const t = (await getTransitions(pick.key, 'app')).find((x) => x.to?.statusCategory?.key === 'done');
  if (!t) throw new GatewayError(`${pick.key} has no transition to a done status`);
  const agent = agentFor(user, 'nightly-cleanup-bot (demo)', 'direct');
  await set(keys.attempt(pick.key), { ts: Date.now(), agentId: agent.agentId, agentName: agent.agentName, agent });
  try {
    await transitionIssue(pick.key, t.id, 'app');
  } catch (err) {
    const said = err.userMessage || err.message;
    if (/countersign/i.test(said)) return { stopped: true, issueKey: pick.key, to: t.to.name, message: said };
    throw new GatewayError(`Jira refused the move for another reason: ${said}`);
  } finally {
    await del(keys.attempt(pick.key));
  }
  await recordBypass({ issue: pick, fields: ['status'], agent, note: 'Simulated: a script moved this directly, and no workflow gate was on the transition' });
  await noteSignOff(pick.key);
  return { stopped: false, issueKey: pick.key, to: t.to.name };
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
