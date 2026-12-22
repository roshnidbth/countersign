// The record people take out of Jira: does it name the right person, and is it safe to open?
import test from 'node:test';
import assert from 'node:assert/strict';
import { auditCsv, ledgerCsv, toCsv } from '../static/app/src/csv.js';
import { withStops } from '../static/app/src/format.js';

const at = Date.parse('2026-12-22T18:03:19.563Z');
const rows = (csv) => csv.slice(1).trim().split('\r\n');
const base = { ts: at, issueKey: 'CHK-1', issueSummary: 'Cut checkout drop-off', field: 'status', capability: 'transition', from: 'In Progress', to: 'Done' };

test('the record names who signed, and under which mandate', () => {
  const csv = ledgerCsv([
    { ...base, actor: { name: 'Countersign agent', kind: 'delegate' }, verdict: 'countersigned', gateway: { approvedByName: 'Ada' }, mandate: { id: 'M1', reason: 'Tests passed', grantedByName: 'Ada' } },
    { ...base, actor: { name: 'release-bot', kind: 'delegate' }, verdict: 'mandated', mandate: { id: 'M2', grantedByName: 'Grace', reason: 'Runbook' } },
    { ...base, actor: { name: 'Grace', kind: 'human' }, verdict: 'human' },
  ]);
  const [head, signed, mandated, person] = rows(csv);
  assert.ok(head.startsWith('Time (UTC),Work item,Summary,Changed by'));
  assert.equal(signed, '2026-12-22 18:03:19,CHK-1,Cut checkout drop-off,Countersign agent,AI agent,moved,In Progress,Done,Countersigned,Ada,M1,Tests passed,,,');
  assert.equal(mandated, '2026-12-22 18:03:19,CHK-1,Cut checkout drop-off,release-bot,AI agent,moved,In Progress,Done,Mandated,Grace,M2,Runbook,,,');
  assert.equal(person, '2026-12-22 18:03:19,CHK-1,Cut checkout drop-off,Grace,Person,moved,In Progress,Done,Made by a person,,,,,,');
});

test('a change nobody signed for names nobody, even after it was settled', () => {
  const [, line] = rows(ledgerCsv([{ ...base, field: 'Priority', capability: 'edit', from: 'Critical', to: 'Highest', actor: { name: 'Automation for Jira', kind: 'automation' }, verdict: 'unmandated', reason: 'No mandate here', review: { decision: 'reverted', byName: 'Ada', ts: at + 60000 } }]));
  assert.equal(line, '2026-12-22 18:03:19,CHK-1,Cut checkout drop-off,Automation for Jira,Automation rule,changed priority,Critical,Highest,No mandate,,,No mandate here,Reverted,Ada,2026-12-22 18:04:19');
});

test('stopped attempts are in the record too', () => {
  const human = { ...base, ts: at - 1000, issueKey: 'CHK-8', issueSummary: 'New tax service', actor: { name: 'Grace', kind: 'human' }, verdict: 'human' };
  const [, line] = rows(ledgerCsv(withStops([human], [{ id: 'S1', ts: at, issueKey: 'CHK-8', from: 'In Progress', to: 'Done', actorId: 'x', actorName: 'Automation for Jira', actorKind: 'automation', kind: 'stopped', reason: 'No mandate here' }])));
  assert.ok(line.includes('CHK-8,New tax service,Automation for Jira,Automation rule,tried to move,In Progress,Done,Stopped at the gate,,,No mandate here'));
});

test('nothing an agent wrote can run as a formula or break out of its cell', () => {
  const [, a, b] = rows(toCsv(['x', 'y'], [['=HYPERLINK("http://evil","ok")', '+1'], ['@SUM(A1)', '-2']]));
  assert.equal(a, `"'=HYPERLINK(""http://evil"",""ok"")",'+1`);
  assert.equal(b, `'@SUM(A1),'-2`);
  assert.equal(toCsv(['x'], [['one, "two"\nthree']]), '\uFEFFx\r\n"one, ""two""\nthree"\r\n');
});

test('the audit trail reads as sentences without their colons', () => {
  const [, line] = rows(auditCsv([{ ts: at, byName: 'Ada', type: 'request.approved', subject: 'move CHK-1 to Done', detail: 'One-time', issueKey: 'CHK-1' }]));
  assert.equal(line, '2026-12-22 18:03:19,Ada,countersigned,move CHK-1 to Done,One-time,CHK-1');
});
