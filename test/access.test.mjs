// Who may see and sign what, tested through the real backend: every call the interface and the tools make runs
// against a small pretend Jira that knows who can see which work item.
import test, { mock } from 'node:test';
import assert from 'node:assert/strict';

// ---------- a pretend Jira ----------

const ALL = ['BROWSE_PROJECTS', 'TRANSITION_ISSUES', 'EDIT_ISSUES', 'ASSIGN_ISSUES', 'ADD_COMMENTS', 'CREATE_ISSUES', 'ADMINISTER_PROJECTS'];
const people = {
  olga: { displayName: 'Olga Owner', may: { OPEN: ALL, SECRET: ALL } },
  mia: { displayName: 'Mia Member', may: { OPEN: ALL.slice(0, 6) } },
  vic: { displayName: 'Vic Viewer', may: { OPEN: ['BROWSE_PROJECTS'] } },
  sam1: { displayName: 'Sam Carter', may: {} },
  sam2: { displayName: 'Sam Patel', may: {} },
};
const hiddenFrom = { 'OPEN-2': ['mia', 'vic'] }; // a Jira security level on one work item
let issues;
let leads;
let changed; // every write that reached Jira
let session; // whose session this call carries, or null when Atlassian has none
let lookupWorks; // whether Jira answers when the app asks about someone else's permissions

const status = (name) => ({ name, statusCategory: { key: name === 'Done' ? 'done' : 'new' } });
const sees = (who, key) => who === 'app' || ((people[who]?.may[key.split('-')[0]] || []).includes('BROWSE_PROJECTS') && !(hiddenFrom[key] || []).includes(who));

function jiraAnswers(who, path, method, body) {
  const [, rest, query] = /^\/rest\/api\/3\/([^?]*)\??(.*)$/.exec(path);
  const q = new URLSearchParams(query);
  const [root, key, more] = rest.split('/');
  const missing = [404, { errorMessages: ['Issue does not exist or you do not have permission to see it.'] }];
  if (root === 'mypermissions') {
    const issueKey = q.get('issueKey');
    const project = issueKey ? issueKey.split('-')[0] : q.get('projectKey');
    if (project && (issueKey ? !sees(who, issueKey) : !people[who].may[project])) return missing;
    return [200, { permissions: Object.fromEntries(q.get('permissions').split(',').map((p) => [p, { havePermission: project ? people[who].may[project].includes(p) : who === 'olga' }])) }];
  }
  if (rest === 'user/permission/search') {
    if (!lookupWorks) return [500, { errorMessages: ['Try again later'] }];
    const project = q.get('projectKey') || q.get('issueKey').split('-')[0]; // like Jira, this ignores security levels
    const accountId = q.get('accountId');
    return [200, (people[accountId]?.may[project] || []).includes(q.get('permissions')) ? [{ accountId }] : []];
  }
  if (root === 'myself') return [200, who === 'app' ? { accountId: 'app', displayName: 'Countersign' } : { accountId: who, displayName: people[who].displayName }];
  if (rest === 'user/search') {
    return [200, Object.entries(people).filter(([, p]) => p.displayName.toLowerCase().includes(q.get('query').toLowerCase())).map(([accountId, p]) => ({ accountId, accountType: 'atlassian', active: true, displayName: p.displayName }))];
  }
  if (root === 'user') return [200, { accountId: q.get('accountId'), accountType: 'atlassian', displayName: people[q.get('accountId')]?.displayName }];
  if (root === 'serverInfo') return [200, { baseUrl: 'https://example.atlassian.net' }];
  if (more === 'versions') return who === 'app' || people[who].may[key] ? [200, [{ id: '7', name: 'Release 1' }]] : missing;
  if (root === 'project') return [200, { id: '1', key, lead: { accountId: leads[key], displayName: people[leads[key]].displayName } }];
  if (rest === 'issue/bulkfetch') return [200, { issues: body.issueIdsOrKeys.filter((k) => issues[k] && sees(who, k)).map((k) => issues[k]) }];
  if (rest === 'changelog/bulkfetch') return [200, { issueChangeLogs: [] }];
  if (rest === 'search/jql') {
    const project = /project = "([A-Z]+)"/.exec(body.jql)[1];
    if (who !== 'app' && !people[who].may[project]) return [400, { errorMessages: [`The value '${project}' does not exist for the field 'project'.`] }];
    return [200, { issues: Object.values(issues).filter((i) => i.key.startsWith(`${project}-`) && sees(who, i.key)) }];
  }
  if (root === 'issue') {
    if (!issues[key] || !sees(who, key)) return missing;
    if (more === 'properties') return ((issues[key].properties = { countersign: body }), [200]);
    if (method !== 'GET') {
      if (more !== 'notify') changed.push({ who, key, what: more || 'edit', body });
      if (more === 'transitions') issues[key].fields.status = status(body.transition.id === '9' ? 'Done' : 'To Do');
      return [204];
    }
    if (more === 'transitions') return [200, { transitions: [{ id: '9', name: 'Finish', to: { id: '9', ...status('Done') } }, { id: '1', name: 'Reopen', to: { id: '1', ...status('To Do') } }] }];
    if (more === 'changelog') return [200, { values: [], isLast: true }];
    if (more === 'comment') return [200, { comments: [] }];
    return [200, issues[key]];
  }
  throw new Error(`the pretend Jira does not know ${method} ${path}`);
}

const client = (asUser) => ({
  async requestJira(path, { method = 'GET', body } = {}) {
    if (asUser && !session) throw Object.assign(new Error('Authentication Required'), { name: 'NEEDS_AUTHENTICATION_ERR', status: 401 });
    const [code, data] = jiraAnswers(asUser ? session : 'app', path, method, body && JSON.parse(body));
    return { status: code, ok: code < 400, text: async () => (data ? JSON.stringify(data) : '') };
  },
});
const api = { asUser: () => client(true), asApp: () => client(false) };
const route = (parts, ...values) => parts.reduce((all, part, i) => all + (i ? encodeURIComponent(values[i - 1]) : '') + part, '');
mock.module('@forge/api', { defaultExport: api, namedExports: { route } });

// ---------- pretend Forge storage ----------

const disk = new Map();
const kvs = {
  get: async (key) => structuredClone(disk.get(key)),
  set: async (key, value) => void disk.set(key, structuredClone(value)),
  delete: async (key) => void disk.delete(key),
  query() {
    let prefix = '';
    const q = { where: (_, p) => ((prefix = p), q), limit: () => q, cursor: () => q, getMany: async () => ({ results: [...disk].filter(([k]) => k.startsWith(prefix)).sort(([a], [b]) => (a < b ? -1 : 1)).map(([key, value]) => ({ key, value: structuredClone(value) })) }) };
    return q;
  },
};
mock.module('@forge/kvs', { namedExports: { kvs, WhereConditions: { beginsWith: (p) => p } } });

// ---------- a pretend queue ----------

let queued = [];
mock.module('@forge/events', { namedExports: { Queue: class { push = async (job) => void queued.push(job); } } });

const { defineResolvers } = await import('../src/resolvers.js');
const { onSignOff } = await import('../src/signoffs.js');
const tools = await import('../src/actions.js');
const { createMandate } = await import('../src/lib/mandates.js');
const { delegateAgentId } = await import('../src/lib/engine.js');
const { keys } = await import('../src/lib/store.js');
const { signOffOf } = await import('../src/lib/signoff.js');

const calls = new Map();
defineResolvers({ define: (name, fn) => calls.set(name, fn) });
const ui = (who, name, payload = {}) => ((session = who), calls.get(name)({ payload, context: { accountId: who, cloudId: 'cloud' } }));
const tool = (who, name, payload, { signedIn = true } = {}) => ((session = signedIn ? who : null), tools[name](payload, { principal: { accountId: who }, installContext: 'ari:cloud:jira::site/cloud' }));
const requestOf = (key) => [...disk].filter(([k]) => k.startsWith('r:')).map(([, v]) => v).find((r) => r.issueKey === key);
const ask = (who, issueKey, extra = {}) => tool(who, 'csPerform', { issueKey, action: 'transition', value: 'Done', agent: 'Bot', rationale: 'because', ...extra });

const runQueue = async () => {
  session = null; // Forge runs queues without anyone's session
  for (const job of queued.splice(0)) await onSignOff({ body: job.body }, { installContext: 'ari:cloud:jira::site/cloud' });
};

for (const level of ['log', 'warn', 'error']) mock.method(console, level, () => {});

test.beforeEach(async () => {
  disk.clear();
  changed = [];
  lookupWorks = true;
  leads = { OPEN: 'olga', SECRET: 'olga' };
  issues = Object.fromEntries(
    [['OPEN-1', 'Public work'], ['OPEN-2', 'Merger with Initech'], ['OPEN-3', 'Demo work'], ['SECRET-1', 'Layoff plan']].map(([key, summary], i) => [
      key,
      { id: String(100 + i), key, fields: { summary, status: status('To Do'), labels: key === 'OPEN-3' ? ['countersign-demo'] : [], security: key === 'OPEN-2' ? { name: 'Board only' } : null, issuerestriction: { issuerestrictions: {} }, project: { key: key.split('-')[0] }, created: '2026-12-01T00:00:00.000+0000' } },
    ]),
  );
  // Olga's agent asks for something on the hidden work item and in the hidden project.
  await ask('olga', 'OPEN-2', { rationale: 'Initech signs tomorrow' });
  await ask('olga', 'SECRET-1', { rationale: 'Layoffs are final' });
  await createMandate({ projectKey: 'SECRET', agentId: 'x', agentName: 'Layoff bot', capabilities: ['edit'], reason: 'Layoffs' }, { accountId: 'olga', displayName: 'Olga Owner' });
  for (const issueKey of ['OPEN-1', 'OPEN-2']) {
    const projectKey = 'OPEN';
    disk.set(keys.stop(projectKey, issueKey, Date.now(), 'S'), { id: `S-${issueKey}`, ts: Date.now(), kind: 'stopped', projectKey, issueKey, from: 'To Do', to: 'Done', actorName: 'Rule', reason: issueKey === 'OPEN-2' ? 'Initech' : 'no mandate' });
  }
  changed = [];
  queued = [];
});

const READS = ['project.overview', 'project.ledger', 'requests.list', 'mandates.list', 'agents.list', 'audit.list'];

test('nobody reads a project they cannot see in Jira', async () => {
  for (const name of READS) {
    const seen = await ui('mia', name, { projectKey: 'SECRET' });
    assert.equal(seen.ok, false, name);
    assert.doesNotMatch(JSON.stringify(seen), /Layoff/i, name);
    assert.equal((await ui('olga', name, { projectKey: 'SECRET' })).ok, true, `${name} still works for someone who can`);
  }
});

test('a work item hidden by a security level stays hidden inside a visible project', async () => {
  await ask('mia', 'OPEN-1');
  for (const name of READS) {
    const seen = await ui('mia', name, { projectKey: 'OPEN' });
    assert.equal(seen.ok, true, `${name}: ${seen.error}`);
    assert.doesNotMatch(JSON.stringify(seen), /OPEN-2|Initech/, name);
  }
  assert.match(JSON.stringify((await ui('mia', 'requests.list', { projectKey: 'OPEN' })).data), /OPEN-1/);
  assert.match(JSON.stringify((await ui('olga', 'requests.list', { projectKey: 'OPEN' })).data), /OPEN-2/);
});

test('agents see no more than the person running them', async () => {
  for (const [name, payload] of [['csCheck', { action: 'transition', value: 'Done' }], ['csPerform', { action: 'transition', value: 'Done' }], ['csRequest', { action: 'comment', value: 'hi', rationale: 'x' }], ['csProvenance', {}]]) {
    const before = disk.size;
    for (const signedIn of [true, false]) {
      const res = await tool('mia', name, { issueKey: 'SECRET-1', ...payload }, { signedIn });
      assert.equal(res.status, 'error', name);
      assert.doesNotMatch(JSON.stringify(res), /Layoff|To Do/, name);
    }
    assert.equal(disk.size, before, `${name} leaves no request behind`);
  }
  assert.equal((await tool('mia', 'csPending', {})).pending, 0);
  assert.equal((await tool('olga', 'csPending', {})).pending, 2);
  for (const signedIn of [true, false]) {
    for (const name of ['csPending', 'csFindings', 'csRelease']) {
      const res = await tool('mia', name, { projectKey: 'SECRET' }, { signedIn });
      assert.equal(res.status, 'error', name);
      assert.doesNotMatch(JSON.stringify(res), /Layoff/, name);
    }
  }
  assert.match((await tool('olga', 'csFindings', { projectKey: 'OPEN" OR project = "SECRET' })).message, /not a Jira project key/);
});

test('an MCP client without a session works, for exactly what that account may see and do', async () => {
  const mia = (name, payload = {}) => tool('mia', name, payload, { signedIn: false });
  assert.equal((await mia('csPerform', { issueKey: 'OPEN-1', action: 'transition', value: 'Done', agent: 'Bot' })).status, 'pending-countersign');
  assert.equal((await mia('csPending')).pending, 1, 'her own request, not the hidden one');
  assert.equal((await mia('csProvenance', { issueKey: 'OPEN-1' })).title, 'Public work');
  assert.equal((await mia('csProvenance', { issueKey: 'OPEN-2' })).status, 'error', 'a security level counts as hidden');
  const findings = await mia('csFindings', { projectKey: 'OPEN' });
  assert.deepEqual(findings.stoppedAtGate.map((s) => s.issueKey), ['OPEN-1']);
  assert.equal(findings.coverage, 'No agent changes are recorded in this period', 'not a percentage of nothing');
  const release = await mia('csRelease', { projectKey: 'OPEN' });
  assert.equal(release.release, 'Release 1');
  assert.deepEqual(release.pressedGo, [], 'nobody signed for anything here, so nobody is named');
  assert.doesNotMatch(JSON.stringify([findings, release]), /OPEN-2|Initech/);

  const [askedAt, asked] = [...disk].find(([k, v]) => k.startsWith('r:') && v.issueKey === 'OPEN-1');
  const [stopAt, stop] = [...disk].find(([, v]) => v.id === 'S-OPEN-1');
  disk.set(askedAt, { ...asked, status: 'denied', decidedByName: 'Olga Owner' });
  disk.set(stopAt, { ...stop, requestId: asked.id });
  assert.match((await mia('csFindings', { projectKey: 'OPEN' })).stoppedAtGate[0].result, /Olga Owner declined it/, 'so no agent suggests what was just declined');

  lookupWorks = false;
  assert.equal((await mia('csPerform', { issueKey: 'OPEN-1', action: 'transition', value: 'Done' })).status, 'error', 'no answer from Jira means no');
});

test('when only the person can say yes, Atlassian gets to ask them', async () => {
  session = null;
  await assert.rejects(calls.get('requests.list')({ payload: { projectKey: 'OPEN' }, context: { accountId: 'mia' } }), { name: 'NEEDS_AUTHENTICATION_ERR' });
});

test('a mandate never lets an agent do more than the person running it', async () => {
  const agentId = delegateAgentId('vic', 'Bot');
  await createMandate({ projectKey: 'OPEN', agentId, agentName: 'Bot', capabilities: ['transition'], reason: 'x' }, { accountId: 'olga', displayName: 'Olga Owner' });
  for (const signedIn of [true, false]) {
    const res = await tool('vic', 'csPerform', { issueKey: 'OPEN-1', action: 'transition', value: 'Done', agent: 'Bot' }, { signedIn });
    assert.equal(res.status, 'pending-countersign');
  }
  assert.equal(changed.some((c) => c.what === 'transitions'), false);
});

test('a request goes to the first person in line who could make the change', async () => {
  issues['OPEN-1'].fields.assignee = { accountId: 'vic', accountType: 'atlassian', displayName: 'Vic Viewer' };
  await ask('mia', 'OPEN-1');
  assert.equal(requestOf('OPEN-1').approver.displayName, 'Olga Owner', 'the assignee can only look, so the project lead is asked');
  leads.OPEN = 'vic';
  await ask('mia', 'OPEN-3');
  assert.equal(requestOf('OPEN-3').approver.displayName, 'Mia Member', 'nobody else could sign, so it is up to the operator');
});

test('only someone who could make the change may sign or decline it', async () => {
  await ask('mia', 'OPEN-1');
  const { id } = requestOf('OPEN-1');
  changed = [];
  for (const decision of ['approve', 'deny', 'close']) assert.equal((await ui('vic', 'requests.decide', { projectKey: 'OPEN', id, decision })).ok, false, decision);
  assert.equal((await ui('mia', 'requests.decide', { projectKey: 'SECRET', id: requestOf('SECRET-1').id, decision: 'deny' })).ok, false);
  assert.deepEqual(changed, []);
  const signed = await ui('mia', 'requests.decide', { projectKey: 'OPEN', id, decision: 'approve' });
  assert.equal(signed.data.execution.status, 'done');
  assert.equal(issues['OPEN-1'].fields.status.name, 'Done');
});

test('people with read access cannot pause, resume, revoke, delegate or run the demo', async () => {
  const mine = (await ui('mia', 'mandates.create', { projectKey: 'OPEN', agentKind: 'delegate', agentName: 'Bot', capabilities: ['transition'], reason: 'x' })).data;
  assert.equal(mine.state, 'active');
  for (const [name, payload] of [
    ['agents.pause', { projectKey: 'OPEN' }],
    ['mandates.revoke', { projectKey: 'OPEN', id: mine.id }],
    ['mandates.create', { projectKey: 'OPEN', agentKind: 'delegate', agentName: 'Bot', capabilities: ['transition'], reason: 'x' }],
    ['gate.try', { projectKey: 'OPEN' }],
    ['demo.step', { step: 'setup', state: { projectKey: 'OPEN' } }],
    ['settings.save', { requireSeparateApprover: true }],
  ]) assert.equal((await ui('vic', name, payload)).ok, false, name);
  assert.equal((await ui('mia', 'mandates.create', { projectKey: 'OPEN', issueKey: 'SECRET-1', agentKind: 'delegate', agentName: 'Bot', capabilities: ['edit'], reason: 'x' })).ok, false);
});

test('the demo only touches its own work items', async () => {
  for (const key of ['SECRET-1', 'OPEN-1']) {
    const res = await ui('mia', 'demo.step', { step: 'rogue', state: { projectKey: 'OPEN', log: [], issues: ['OPEN-3', 'OPEN-3', 'OPEN-3', key] } });
    assert.equal(res.ok, false, key);
  }
  assert.deepEqual(changed, []);
});

test('four eyes: nobody signs for an agent they operate, in any of the three ways', async () => {
  assert.equal((await ui('olga', 'settings.save', { requireSeparateApprover: true })).ok, true);
  const kept = await ui('olga', 'settings.save', { commentOnRequests: false });
  assert.equal(kept.data.requireSeparateApprover, true, 'saving one setting leaves the others alone');
  await ask('mia', 'OPEN-1');
  const request = requestOf('OPEN-1');
  assert.equal(request.approver.accountId, 'olga', 'the request goes past the operator');
  assert.match((await ui('mia', 'requests.list', { projectKey: 'OPEN' })).data.find((r) => r.id === request.id).cannotSign, /four-eyes/);
  assert.match((await ui('mia', 'requests.decide', { projectKey: 'OPEN', id: request.id, decision: 'approve' })).error, /four-eyes/);
  assert.match((await ui('mia', 'mandates.create', { projectKey: 'OPEN', agentKind: 'delegate', agentName: 'Bot', capabilities: ['transition'], reason: 'x' })).error, /four-eyes/);
  assert.equal((await ui('olga', 'requests.decide', { projectKey: 'OPEN', id: request.id, decision: 'approve' })).ok, true);
});

test('the signer sees exactly what they sign', async () => {
  assert.match((await ask('mia', 'OPEN-1', { action: 'assign', value: 'Sam' })).message, /More than one person/);
  await ask('mia', 'OPEN-1', { action: 'assign', value: 'sam carter' });
  const request = requestOf('OPEN-1');
  assert.deepEqual([request.to, request.toId], ['Sam Carter', 'sam1']);
  people.sam1.displayName = 'Sam Carter-Jones'; // renamed before anyone signs: still the same account
  await ui('mia', 'requests.decide', { projectKey: 'OPEN', id: request.id, decision: 'approve' });
  assert.deepEqual(changed.find((c) => c.what === 'assignee').body, { accountId: 'sam1' });
  people.sam1.displayName = 'Sam Carter';
});

test('asking to comment does not post the comment', async () => {
  await ask('mia', 'OPEN-1', { action: 'comment', value: 'We shipped it, call the customer' });
  assert.equal(changed.length, 1, 'only Countersign’s own note');
  assert.doesNotMatch(JSON.stringify(changed), /call the customer/);
  assert.equal(requestOf('OPEN-1').value, 'We shipped it, call the customer', 'the signer reads it in full');
});

test('nothing is asked or changed when the work is already there', async () => {
  assert.equal((await ask('mia', 'OPEN-1', { value: 'to do' })).status, 'no-change');
  assert.equal(requestOf('OPEN-1'), undefined);
  await ask('mia', 'OPEN-1');
  issues['OPEN-1'].fields.status = status('Done'); // someone moved it in the meantime
  const res = await ui('mia', 'requests.decide', { projectKey: 'OPEN', id: requestOf('OPEN-1').id, decision: 'approve' });
  assert.match(res.data.execution.error, /already in Done/);
});

test('who signed for what is written where Jira can search for it', async () => {
  const known = (key) => issues[key].properties?.countersign;
  await tool('mia', 'csPerform', { issueKey: 'OPEN-1', action: 'comment', value: 'Rolled out', agent: 'Bot', rationale: 'status' });
  await runQueue();
  assert.deepEqual(known('OPEN-1'), { agentChanges: 0, unsigned: 0, waiting: 1 });

  await ui('olga', 'requests.decide', { projectKey: 'OPEN', id: requestOf('OPEN-1').id, decision: 'approve' });
  await runQueue();
  const signed = known('OPEN-1');
  assert.equal(signed.pressedGo, 'olga');
  assert.deepEqual([signed.agentChanges, signed.unsigned, signed.waiting], [1, 0, 0]);

  assert.equal(known('OPEN-3'), undefined, 'work only people touch is left alone');
  assert.equal(known('OPEN-2'), undefined, 'its request was made before the queue ran');
  await ui('olga', 'project.overview', { projectKey: 'OPEN' });
  assert.deepEqual(queued.map((q) => q.body.issueKeys), [['OPEN-2']], 'opening the overview catches up on what search does not know yet');
  await runQueue();
  assert.equal(known('OPEN-2').waiting, 1);
  await ui('olga', 'project.overview', { projectKey: 'OPEN' });
  assert.equal(queued.length, 0, 'and then has nothing left to do');
});

test('a sign-off names the last person who signed, and undoing a change is not signing for it', () => {
  const change = (ts, rest) => ({ ts, actor: { type: 'agent' }, review: null, ...rest });
  const res = signOffOf([
    { ts: 9, actor: { type: 'human' }, verdict: 'human' },
    change(1, { verdict: 'mandated', mandate: { grantedBy: 'mia' } }),
    change(2, { verdict: 'countersigned', gateway: { approvedBy: 'olga' } }),
    change(3, { verdict: 'unmandated' }),
    change(4, { verdict: 'unmandated', review: { decision: 'reverted', byAccountId: 'vic', ts: 5 } }),
    change(6, { verdict: 'out-of-scope', mandate: { grantedBy: 'vic' } }),
  ], 2);
  assert.deepEqual(res, { agentChanges: 5, unsigned: 2, waiting: 2, pressedGo: 'olga', pressedGoAt: '1970-01-01T00:00:00Z' });
});

test('without an account there is nobody to answer for, so nothing is shown', async () => {
  session = null;
  const res = await tools.csProvenance({ issueKey: 'OPEN-1' }, { installContext: 'ari:cloud:jira::site/cloud' }).catch((err) => err);
  assert.doesNotMatch(JSON.stringify(res), /Public work/);
});
