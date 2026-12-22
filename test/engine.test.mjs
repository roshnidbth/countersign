import test from 'node:test';
import assert from 'node:assert/strict';
import {
  classifyActor,
  capabilityOf,
  covers,
  evaluateAgentChange,
  entriesFromHistories,
  judge,
  summarize,
  narrate,
  whoPressedGo,
  delegateAgentId,
  applyAttributions,
  toTs,
  VERDICT,
  isChange,
} from '../src/lib/engine.js';

const APP = 'app-countersign';
const ctx = { appAccountId: APP, agentAccounts: [{ accountId: 'svc-ci', displayName: 'ci-bot' }] };
const T0 = Date.parse('2026-12-20T10:00:00Z');

const issue = { id: '10001', key: 'PAY-7', summary: 'Rotate keys', projectKey: 'PAY' };
const human = { accountId: 'u-alice', accountType: 'atlassian', displayName: 'Alice' };
const automation = { accountId: 'a-auto', accountType: 'app', displayName: 'Automation for Jira' };
const countersign = { accountId: APP, accountType: 'app', displayName: 'Countersign' };

function history(id, author, minutes, items) {
  return { id, author, created: new Date(T0 + minutes * 60000).toISOString(), items };
}

test('classifies people, automation, service accounts and Countersign itself', () => {
  assert.equal(classifyActor(human, ctx).type, 'human');
  assert.equal(classifyActor(automation, ctx).kind, 'automation');
  assert.equal(classifyActor({ accountId: 'svc-ci', accountType: 'atlassian', displayName: 'ci' }, ctx).kind, 'service');
  assert.equal(classifyActor(countersign, ctx).type, 'countersign');
  assert.equal(classifyActor(null, ctx).type, 'system');
});

test('reads epoch-millisecond times from the bulk changelog API', () => {
  const histories = [{ id: 'b1', author: automation, created: T0 + 60000, items: [{ field: 'priority', fieldId: 'priority', fromString: 'Low', toString: 'High' }] }];
  const entries = entriesFromHistories(issue, histories, ctx);
  assert.equal(entries.length, 1);
  assert.equal(entries[0].ts, T0 + 60000);
  assert.equal(toTs('2026-12-20T10:00:00.000-0500'), Date.parse('2026-12-20T15:00:00.000Z'));
});

test('counts what changed once: a move and its resolution are one change, a move to the same status is none', () => {
  const items = [
    { field: 'resolution', fieldId: 'resolution', fromString: null, toString: 'Done' },
    { field: 'status', fieldId: 'status', fromString: 'To Do', toString: 'Done' },
  ];
  const entries = entriesFromHistories(issue, [history('m1', automation, 1, items)], ctx);
  assert.deepEqual(entries.map((e) => e.id), ['m1-1'], 'ids keep their original position');
  const alone = entriesFromHistories(issue, [history('m2', automation, 2, [items[0]])], ctx);
  assert.equal(alone.length, 1, 'a resolution edited on its own still counts');
  assert.deepEqual(items.filter((it) => isChange(it, items)).map((it) => it.field), ['status'], 'the live watch uses the same rule');

  const stayed = { field: 'status', fieldId: 'status', from: '9', fromString: 'Done', to: '9', toString: 'Done' };
  assert.deepEqual(entriesFromHistories(issue, [history('m3', automation, 3, [stayed])], ctx), [], 'nobody has to sign for nothing');
  const reworded = { field: 'resolution', fieldId: 'resolution', from: '1', fromString: 'Done', to: '2', toString: 'Declined' };
  assert.deepEqual(entriesFromHistories(issue, [history('m4', automation, 4, [stayed, reworded])], ctx).map((e) => e.field), ['resolution'], 'a resolution changed on the way still counts');
  const ranked = { field: 'Rank', from: '', fromString: '', to: '', toString: 'Ranked higher' };
  assert.equal(isChange(ranked, [ranked]), true, 'only identical before and after count as nothing');
});

test('maps fields to capabilities', () => {
  assert.equal(capabilityOf('status', 'status'), 'transition');
  assert.equal(capabilityOf('assignee', 'assignee'), 'assign');
  assert.equal(capabilityOf('priority', 'priority'), 'edit');
});

test('mandate coverage respects scope, time, capability, field and status', () => {
  const m = {
    agentId: 'a-auto',
    projectKey: 'PAY',
    issueKey: null,
    capabilities: ['edit', 'transition'],
    fields: ['priority'],
    statuses: ['In Progress'],
    createdAt: T0,
    expiresAt: T0 + 3600000,
  };
  const base = { projectKey: 'PAY', issueKey: 'PAY-7', ts: T0 + 60000 };
  assert.equal(covers(m, { ...base, capability: 'edit', field: 'priority' }).ok, true);
  assert.equal(covers(m, { ...base, capability: 'edit', field: 'labels' }).ok, false);
  assert.equal(covers(m, { ...base, capability: 'transition', field: 'status', to: 'in progress' }).ok, true);
  assert.equal(covers(m, { ...base, capability: 'transition', field: 'status', to: 'Done' }).ok, false);
  assert.equal(covers(m, { ...base, capability: 'edit', field: 'priority', ts: T0 + 7200000 }).ok, false);
  assert.equal(covers(m, { ...base, projectKey: 'OPS', capability: 'edit', field: 'priority' }).ok, false);
  assert.equal(covers({ ...m, revokedAt: T0 + 30000 }, { ...base, capability: 'edit', field: 'priority' }).ok, false);
  assert.equal(covers({ ...m, maxUses: 1, uses: 1 }, { ...base, capability: 'edit', field: 'priority' }, { strictUses: true }).ok, false);
});

test('unmandated vs out of scope', () => {
  const change = { projectKey: 'PAY', issueKey: 'PAY-7', capability: 'edit', field: 'labels', ts: T0 };
  assert.equal(evaluateAgentChange('a-auto', change, []).verdict, VERDICT.UNMANDATED);
  const m = { agentId: 'a-auto', projectKey: 'PAY', capabilities: ['transition'], createdAt: T0 - 1000, expiresAt: T0 + 1000 };
  assert.equal(evaluateAgentChange('a-auto', change, [m]).verdict, VERDICT.OUT_OF_SCOPE);
});

test('a mandate that was revoked, has expired or is used up is no mandate at all', () => {
  const move = { projectKey: 'PAY', issueKey: 'PAY-7', capability: 'transition', field: 'status', to: 'Done', ts: T0 };
  const label = { ...move, capability: 'edit', field: 'labels', to: 'skip-qa' };
  const m = { agentId: 'a-auto', projectKey: 'PAY', capabilities: ['transition'], createdAt: T0 - 5000, revokedAt: T0 - 1000, expiresAt: T0 + 5000 };
  const revoked = evaluateAgentChange('a-auto', move, [m]);
  assert.equal(revoked.verdict, VERDICT.UNMANDATED);
  assert.equal(revoked.reason, 'Its mandate had been revoked');
  assert.equal(evaluateAgentChange('a-auto', label, [m]).reason, 'No human has granted this agent a mandate here', 'it never covered labels, so it is not mentioned');
  const expired = { ...m, revokedAt: null, expiresAt: T0 - 1000 };
  assert.equal(evaluateAgentChange('a-auto', move, [expired]).reason, 'Its mandate had expired');
  const live = { ...m, revokedAt: null };
  assert.equal(evaluateAgentChange('a-auto', label, [expired, live]).verdict, VERDICT.OUT_OF_SCOPE, 'a mandate in force is the one to explain');
  assert.equal(evaluateAgentChange('a-auto', move, [m, live]).verdict, VERDICT.MANDATED);
  const once = { ...live, issueKey: 'PAY-4', maxUses: 1, uses: 1 };
  assert.equal(evaluateAgentChange('a-auto', move, [once]).verdict, VERDICT.UNMANDATED, 'one signature for PAY-4 says nothing about PAY-7');
});

test('judge attributes gateway executions, bypasses and direct automation changes', () => {
  const agentId = delegateAgentId('u-alice', 'Claude Code');
  const histories = [
    history('1', human, 0, [{ field: 'summary', fieldId: 'summary', fromString: 'a', toString: 'b' }]),
    history('2', countersign, 5, [{ field: 'status', fieldId: 'status', fromString: 'To Do', toString: 'In Progress' }]),
    history('3', automation, 10, [{ field: 'priority', fieldId: 'priority', fromString: 'Medium', toString: 'Highest' }]),
    history('4', countersign, 15, [{ field: 'labels', fieldId: 'labels', fromString: '', toString: 'skip-qa' }]),
    history('5', countersign, 16, [{ field: 'labels', fieldId: 'labels', fromString: 'skip-qa', toString: 'countersign-flagged skip-qa' }]),
  ];
  const entries = entriesFromHistories(issue, histories, ctx);
  assert.equal(entries.length, 4, 'housekeeping label change is skipped');
  const mandate = {
    id: 'M1',
    agentId,
    projectKey: 'PAY',
    capabilities: ['transition'],
    statuses: ['In Progress'],
    createdAt: T0 - 60000,
    expiresAt: T0 + 86400000,
    grantedByName: 'Bob',
  };
  const gateway = [
    { id: 'G1', kind: 'perform', issueKey: 'PAY-7', ts: T0 + 5 * 60000 - 800, fields: ['status'], agentId, agentName: 'Claude Code', mandateId: 'M1', approvedByName: null },
    { id: 'B1', kind: 'bypass', issueKey: 'PAY-7', ts: T0 + 15 * 60000 - 500, fields: ['labels'], agentId: 'delegate:x:rogue', agentName: 'rogue-bot' },
  ];
  const judged = judge(entries, { mandates: [mandate], gateway, reviews: [{ changeId: '3-0', decision: 'acknowledged', byName: 'Bob' }] });
  const byId = Object.fromEntries(judged.map((e) => [e.id, e]));
  assert.equal(byId['1-0'].verdict, VERDICT.HUMAN);
  assert.equal(byId['2-0'].verdict, VERDICT.COUNTERSIGNED);
  assert.equal(byId['2-0'].actor.name, 'Claude Code');
  assert.equal(byId['3-0'].verdict, VERDICT.UNMANDATED);
  assert.equal(byId['3-0'].review.decision, 'acknowledged');
  assert.equal(byId['4-0'].verdict, VERDICT.UNMANDATED);
  assert.equal(byId['4-0'].actor.name, 'rogue-bot');
  assert.equal(judged[0].id, '4-0', 'newest first');

  const s = summarize(judged, { now: T0 + 3600000, days: 3 });
  assert.equal(s.agentChanges, 3);
  assert.equal(s.authorized, 1);
  assert.equal(s.needsReview, 1, 'acknowledged change no longer needs review');
  assert.equal(s.coverage, 33);
  assert.ok(s.agents.find((a) => a.name === 'Automation for Jira'));
  assert.deepEqual(whoPressedGo(judged), ['Bob: signed after the fact for 1 change by Automation for Jira; authorized 1 change by Claude Code'], 'a change nobody answered for names nobody');
  const story = narrate('PAY-7', judged);
  assert.match(story, /from people's accounts/);
  assert.match(story, /NO human authorization/);
  assert.match(story, /Bob's mandate/);
  const stop = { ts: T0 + 3600000, kind: 'stopped', actorName: 'Automation for Jira', from: 'In Progress', to: 'Done', reason: 'No human has granted this agent a mandate here', askedName: 'Bob' };
  const withStop = narrate('PAY-7', judged, [stop]).split('\n');
  assert.match(withStop[1], /Automation for Jira tried to move it from In Progress to Done\. The workflow gate stopped it, so nothing changed .* Bob was asked to sign for it\./, 'the newest event comes first');
  assert.equal(withStop.length, story.split('\n').length + 1);
  assert.match(narrate('PAY-7', judged, [{ ...stop, outcome: 'Bob declined it' }]), /nothing changed \(No human[^)]*\)\. Bob declined it\./);
  assert.match(narrate('PAY-8', [], [stop]), /tried to move it/, 'an item with nothing but a stopped attempt still has a story');
});

test('credits built-in agents that Jira labels, and only waives review when a person was in the chat', () => {
  const histories = [
    history('r1', human, 1, [{ field: 'status', fieldId: 'status', fromString: 'To Do', toString: 'Done' }]),
    history('r2', human, 2, [{ field: 'priority', fieldId: 'priority', fromString: 'Low', toString: 'High' }]),
    history('r3', human, 3, [{ field: 'summary', fieldId: 'summary', fromString: 'a', toString: 'b' }]),
  ];
  const entries = entriesFromHistories(issue, histories, ctx);
  const label = (fieldId, minutes, mode) => ({ fieldId, ts: T0 + minutes * 60000, agentType: 'rovo_chat', mode, operatorId: 'u-alice', operatorName: 'Alice' });
  applyAttributions(entries, new Map([['PAY-7', [label('status', 1, 'INTERACTIVE'), label('priority', 2, 'AUTONOMOUS')]]]));
  const byId = Object.fromEntries(judge(entries, {}).map((e) => [e.id, e]));
  assert.equal(byId['r1-0'].actor.name, 'Rovo');
  assert.equal(byId['r1-0'].verdict, VERDICT.SUPERVISED);
  assert.deepEqual(whoPressedGo(Object.values(byId)), ['Alice: was in the chat for 1 change by Rovo']);
  assert.equal(byId['r2-0'].verdict, VERDICT.UNMANDATED, 'autonomous built-in agents still need a mandate');
  assert.equal(byId['r3-0'].verdict, VERDICT.HUMAN, 'unlabeled changes stay with the person');
  const s = summarize(Object.values(byId), { now: T0 + 3600000, days: 2 });
  assert.equal(s.authorized, 1);
  assert.equal(s.needsReview, 1);
});
