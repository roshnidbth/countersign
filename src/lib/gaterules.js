// The rules of the workflow gate. Pure, so every path can be unit tested without Jira.
//
//   a person              goes through, unless agent changes on the work item are still unsigned
//   an agent              goes through only under a mandate, and never while agents are paused
//   Countersign itself    goes through only with a pass written for this exact move seconds before
import { same } from './util.js';
import { evaluateAgentChange, pauseAt, describeChange, VERDICT } from './engine.js';

export const PASS_TTL = 2 * 60 * 1000;

export function passIsValid(pass, change, now = Date.now()) {
  if (!pass || !pass.ts || now - pass.ts > PASS_TTL) return false;
  if (!same(pass.issueKey, change.issueKey)) return false;
  return (pass.toId && change.toId && String(pass.toId) === String(change.toId)) || same(pass.to, change.to);
}

const plural = (n, one, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;

export function gateDecision({ actor, change, pass = null, mandates = [], pauses = [], unsigned = [], holdPeople = true, now = Date.now() }) {
  if (actor.type === 'system') return { allow: true, kind: 'system' };
  // Many workflows allow a move to the status a work item is already in. Nothing moves, so there is nothing to sign for.
  if (change.from && same(change.from, change.to)) return { allow: true, kind: 'unchanged' };

  if (actor.type === 'human') {
    if (passIsValid(pass, change, now)) return { allow: true, kind: 'revert' };
    if (holdPeople && unsigned.length) {
      const first = unsigned[0];
      return {
        allow: false,
        kind: 'held',
        reason: `${plural(unsigned.length, 'agent change')} on ${change.issueKey} ${unsigned.length === 1 ? 'has' : 'have'} no signature`,
        message: `Countersign is holding ${change.issueKey}: ${first.actor?.name || 'an agent'} ${describeChange(first)} and no person signed for it${
          unsigned.length > 1 ? `, plus ${unsigned.length - 1} more` : ''
        }. Sign or revert it in the Countersign panel on this work item, then move it to ${change.to}.`,
      };
    }
    return { allow: true, kind: 'person' };
  }

  if (actor.type === 'countersign' && passIsValid(pass, change, now)) return { allow: true, kind: 'signed' };

  const pause = pauseAt(pauses, change.ts ?? now);
  if (pause) {
    return {
      allow: false,
      kind: 'paused',
      reason: `Agents are paused in ${change.projectKey}`,
      message: `Countersign stopped this: ${pause.byName} paused every agent in ${change.projectKey}${pause.reason ? ` (${pause.reason})` : ''}.`,
    };
  }
  const res = evaluateAgentChange(actor.agentId || actor.id, change, mandates, { strictUses: true, pauses });
  if (res.verdict === VERDICT.MANDATED) return { allow: true, kind: 'mandated', mandate: res.mandate };
  return { allow: false, kind: 'stopped', reason: res.reason, mandate: res.mandate };
}

export function stopMessage({ agentName, change, approver, duplicate }) {
  const next = approver?.displayName
    ? `${approver.displayName} ${duplicate ? 'was already' : 'has been'} asked to sign for it.`
    : 'It now waits for a signature from someone who could make this change.';
  return `Countersign stopped this: ${agentName} has no mandate to move ${change.issueKey} to ${change.to}. ${next}`;
}
