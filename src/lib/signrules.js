// Who may sign what. Pure, so every rule can be unit tested without Jira.
import { operatorOf } from './engine.js';

// The Jira permission a person needs before they can make, sign for, or delegate each kind of change.
export const NEEDS = {
  transition: 'TRANSITION_ISSUES',
  edit: 'EDIT_ISSUES',
  assign: 'ASSIGN_ISSUES',
  comment: 'ADD_COMMENTS',
  create: 'CREATE_ISSUES',
};
export const SIGNER_PERMISSIONS = ['BROWSE_PROJECTS', ...Object.values(NEEDS)];

const DOING = { transition: 'move work', edit: 'edit work', assign: 'assign work', comment: 'comment', create: 'create work items' };

export const FOUR_EYES = 'The four-eyes rule is on, and you operate this agent, so someone else has to sign for it';
export const ownAgent = (request, personId) => Boolean(request.delegateOf) && request.delegateOf === personId;

// Why this person may not answer this request, or null when they may.
export function cannotDecide({ request, decision, personId, permissions, fourEyes = false, paused = false }) {
  if (!permissions.BROWSE_PROJECTS) return `${request.issueKey} does not exist, or you cannot see it`;
  if (!permissions[NEEDS[request.action]]) return 'You need permission to make this change yourself before you can answer for it';
  if (decision !== 'approve') return null; // saying no is always safe
  if (fourEyes && ownAgent(request, personId)) return FOUR_EYES;
  if (paused) return `Agents are paused in ${request.projectKey}. Resume them before you countersign.`;
  return null;
}

// Why this person may not settle an agent change that already happened, or null when they may.
export function cannotReview({ entry, decision, personId, permissions, fourEyes = false }) {
  if (!permissions[NEEDS[entry.capability] || 'EDIT_ISSUES']) return 'You need permission to make this change yourself before you can answer for it';
  if (decision !== 'acknowledged' || !fourEyes) return null; // undoing it is always safe
  if ([operatorOf(entry.actor?.id), entry.attribution?.operatorId].includes(personId)) {
    return `${FOUR_EYES}. You can still revert it.`;
  }
  return null;
}

// Why this person may not sign this mandate, or null when they may.
export function cannotGrant({ projectKey, capabilities = [], agentId, personId, permissions, fourEyes = false }) {
  if (!permissions.BROWSE_PROJECTS) return `Project ${projectKey} does not exist, or you cannot see it`;
  const missing = capabilities.find((c) => !permissions[NEEDS[c]]);
  if (missing) return `You can only delegate what you can do yourself: you cannot ${DOING[missing] || 'do that'} in ${projectKey}`;
  return fourEyes && operatorOf(agentId) === personId ? FOUR_EYES : null;
}
