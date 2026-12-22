import test from 'node:test';
import assert from 'node:assert/strict';
import { evaluateAgentChange, judge, pauseAt, VERDICT } from '../src/lib/engine.js';
import { gateDecision, passIsValid, stopMessage, PASS_TTL } from '../src/lib/gaterules.js';
import { buildBrief, linkFacts, suggestMandates, trackRecord } from '../src/lib/insight.js';
import { pauseWindows } from '../src/lib/pause-rules.js';

const NOW = Date.parse('2026-12-22T15:00:00Z');
const DAY = 86400000;
const change = { issueKey: 'PAY-7', projectKey: 'PAY', capability: 'transition', field: 'status', from: 'In Progress', to: 'Done', toId: '10002', ts: NOW };
const bot = { id: 'a-auto', name: 'Automation for Jira', type: 'agent', kind: 'automation' };
const alice = { id: 'u-alice', name: 'Alice', type: 'human', kind: 'human' };
const self = { id: 'a-cs', name: 'Countersign', type: 'countersign', kind: 'countersign' };
const mandate = { id: 'M1', agentId: 'a-auto', projectKey: 'PAY', capabilities: ['transition'], statuses: ['Done'], createdAt: NOW - DAY, expiresAt: NOW + DAY, grantedByName: 'Alice', state: 'active' };
const pause = { from: NOW - 60000, to: null, byName: 'Alice', reason: 'release freeze' };
const unsigned = [{ capability: 'edit', field: 'priority', from: 'Low', to: 'Highest', actor: { name: 'Automation for Jira' } }];

test('gate: agents need a mandate that covers the move', () => {
  assert.equal(gateDecision({ actor: bot, change, now: NOW }).kind, 'stopped');
  assert.equal(gateDecision({ actor: bot, change, mandates: [mandate], now: NOW }).allow, true);
  assert.equal(gateDecision({ actor: bot, change: { ...change, to: 'Released', toId: '9' }, mandates: [mandate], now: NOW }).allow, false);
  assert.equal(gateDecision({ actor: bot, change, mandates: [{ ...mandate, maxUses: 1, uses: 1 }], now: NOW }).allow, false, 'a used one-time mandate does not open the gate');
});

test('gate: people pass, unless agent changes on the item are unsigned', () => {
  assert.equal(gateDecision({ actor: alice, change, now: NOW }).kind, 'person');
  const held = gateDecision({ actor: alice, change, unsigned, now: NOW });
  assert.equal(held.kind, 'held');
  assert.match(held.message, /Automation for Jira changed priority from Low to Highest/);
  assert.equal(gateDecision({ actor: alice, change, unsigned, holdPeople: false, now: NOW }).allow, true, 'the setting turns holding off');
  const pass = { issueKey: 'PAY-7', to: 'Done', toId: '10002', ts: NOW - 500 };
  assert.equal(gateDecision({ actor: alice, change, unsigned, pass, now: NOW }).kind, 'revert', 'undoing an unsigned change is never held');
});

test('gate: even Countersign needs a fresh pass for the exact move', () => {
  const pass = { issueKey: 'PAY-7', to: 'Done', toId: '10002', ts: NOW - 500 };
  assert.equal(gateDecision({ actor: self, change, now: NOW }).allow, false);
  assert.equal(gateDecision({ actor: self, change, pass, now: NOW }).kind, 'signed');
  assert.equal(passIsValid({ ...pass, ts: NOW - PASS_TTL - 1 }, change, NOW), false, 'stale');
  assert.equal(passIsValid({ ...pass, issueKey: 'PAY-8' }, change, NOW), false, 'another work item');
  assert.equal(passIsValid({ ...pass, to: 'To Do', toId: '10000' }, change, NOW), false, 'another status');
});

test('gate: a move to the status it is already in changes nothing, so nobody is asked', () => {
  assert.equal(gateDecision({ actor: bot, change: { ...change, from: 'Done' }, now: NOW }).kind, 'unchanged');
  assert.equal(gateDecision({ actor: bot, change: { ...change, from: null }, now: NOW }).kind, 'stopped', 'if the status is unknown, it asks');
});

test('pausing suspends mandates, and history made during a pause stays explained', () => {
  assert.equal(gateDecision({ actor: bot, change, mandates: [mandate], pauses: [pause], now: NOW }).kind, 'paused');
  assert.equal(gateDecision({ actor: alice, change, pauses: [pause], now: NOW }).allow, true, 'people are not paused');
  const during = evaluateAgentChange('a-auto', change, [mandate], { pauses: [pause] });
  assert.equal(during.verdict, VERDICT.UNMANDATED);
  assert.match(during.reason, /paused by Alice \(release freeze\)/);
  const windows = pauseWindows({ active: null, windows: [{ ...pause, to: NOW + 1000 }] });
  assert.ok(pauseAt(windows, NOW));
  assert.equal(pauseAt(windows, NOW + 2000), null, 'over once resumed');
  const entry = (id, ts) => ({ id, ts, issueKey: 'PAY-7', projectKey: 'PAY', actor: { ...bot }, field: 'status', from: 'To Do', to: 'Done', capability: 'transition' });
  const judged = judge([entry('a', NOW), entry('b', NOW + 5000)], { mandates: [mandate], pauses: windows });
  assert.deepEqual(judged.map((e) => [e.id, e.verdict]), [['b', VERDICT.MANDATED], ['a', VERDICT.UNMANDATED]]);
});

test('the stop message names the agent, the move and who was asked', () => {
  const m = stopMessage({ agentName: 'Automation for Jira', change, approver: { displayName: 'Alice' }, duplicate: false });
  assert.match(m, /Automation for Jira has no mandate to move PAY-7 to Done\. Alice has been asked/);
});

const link = (key, side, done = false) => ({
  type: { name: 'Blocks', inward: 'is blocked by', outward: 'blocks' },
  [side]: { key, fields: { status: { name: done ? 'Done' : 'To Do', statusCategory: { key: done ? 'done' : 'new' } } } },
});
const request = { id: 'R1', issueKey: 'PAY-7', action: 'transition', from: 'In Progress', to: 'Done', toCategory: 'done', agentId: 'd:1', agentName: 'release-bot', goals: [{ name: 'Cut drop-off', ownerName: 'Maya' }] };

test('the brief puts what the agent left out first', () => {
  const fields = {
    status: { name: 'In Progress' },
    issuelinks: [link('PAY-3', 'inwardIssue'), link('PAY-4', 'inwardIssue', true), link('PAY-9', 'outwardIssue')],
    subtasks: [],
    fixVersions: [{ name: 'Release 2.4', released: false, releaseDate: '2026-12-25' }],
  };
  assert.deepEqual(linkFacts(fields).blockers.map((b) => b.key), ['PAY-3'], 'finished blockers do not count');
  const brief = buildBrief({ request, fields, record: { made: 4, signed: 2, declined: 1, reverted: 0 }, unsigned: 1, now: NOW });
  assert.deepEqual(brief.map((b) => b.kind), ['blocked', 'unsigned', 'waiting', 'release', 'goal', 'record']);
  assert.equal(brief[0].tone, 'warn');
  assert.match(brief[0].text, /Still blocked by PAY-3, which is not done/);
  assert.match(brief[3].text, /due in 3 days \(25 Dec\)/);
  assert.match(brief[5].text, /4 signed changes here, 1 declined, none reverted/);
});

test('the brief says when there is nothing left to sign', () => {
  const brief = buildBrief({ request: { action: 'transition', issueKey: 'CHK-5', from: 'To Do', to: 'Done', agentName: 'release-bot' }, fields: { status: { name: 'Done' } } });
  assert.equal(brief[0].kind, 'already');
  assert.match(brief[0].text, /already in Done/);
});

test('the brief says when the work item changed after the agent asked', () => {
  const brief = buildBrief({ request, fields: { status: { name: 'To Do' } }, now: NOW });
  assert.match(brief[0].text, /it was In Progress, now it is To Do/);
  assert.match(buildBrief({ request, fields: { status: { name: 'Done' } }, now: NOW })[0].text, /already in Done/);
  assert.ok(buildBrief({ request, fields: null, now: NOW }).length, 'still useful when Jira facts are unavailable');
});

const signed = (n, extra = {}) =>
  Array.from({ length: n }, (_, i) => ({ id: `r${i}`, status: 'approved', decidedAt: NOW - (n - i) * 3600000, decidedByName: 'Alice', action: 'transition', to: 'Done', agentId: 'd:1', agentName: 'release-bot', ...extra }));

test('three signatures in a row earn a mandate suggestion; a decline or a revert resets it', () => {
  const base = { projectKey: 'PAY', now: NOW };
  assert.equal(suggestMandates({ ...base, requests: signed(2) }).length, 0);
  const [s] = suggestMandates({ ...base, requests: signed(3) });
  assert.equal(s.kind, 'grant');
  assert.match(s.text, /Alice signed this 3 times in a row: release-bot may move work to Done/);
  const declined = { ...signed(1)[0], id: 'no', status: 'denied', decidedAt: NOW - 1000 };
  assert.equal(suggestMandates({ ...base, requests: [...signed(3), declined] }).length, 0);
  assert.equal(suggestMandates({ ...base, requests: signed(3), reviews: [{ agentId: 'd:1', decision: 'reverted', ts: NOW - 60000 }] }).length, 0);
  const standing = { ...mandate, agentId: 'd:1' };
  assert.equal(suggestMandates({ ...base, requests: signed(3), mandates: [standing] }).length, 0, 'nothing to suggest when a mandate already covers it');
  const revoked = { ...standing, state: 'revoked', createdAt: NOW - 5000, revokedAt: NOW - 1000 };
  assert.equal(suggestMandates({ ...base, requests: signed(3), mandates: [revoked] }).length, 0, 'a mandate someone took back is not suggested again');
  const spent = { ...revoked, maxUses: 1 };
  assert.equal(suggestMandates({ ...base, requests: signed(3), mandates: [spent] }).length, 1, 'one-time signatures do not reset the count');
});

test('a revert under a standing mandate suggests taking it back', () => {
  const [s] = suggestMandates({ projectKey: 'PAY', now: NOW, mandates: [{ ...mandate, agentName: 'Automation for Jira' }], reviews: [{ agentId: 'a-auto', decision: 'reverted', ts: NOW - 60000 }] });
  assert.equal(s.kind, 'revoke');
  assert.equal(s.mandateId, 'M1');
});

test('track record counts only this agent', () => {
  const t = trackRecord({ agentId: 'd:1', agentName: 'release-bot' }, {
    requests: [...signed(2), { ...signed(1)[0], agentId: 'other', agentName: 'x' }],
    gateway: [{ agentId: 'd:1', kind: 'perform', status: 'done' }, { agentId: 'd:1', kind: 'perform', status: 'failed' }],
    reviews: [{ agentName: 'release-bot', decision: 'reverted' }],
  });
  assert.deepEqual(t, { asked: 2, signed: 2, declined: 0, made: 1, reverted: 1 });
});
