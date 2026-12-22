import Resolver from '@forge/resolver';
import { defineResolvers } from './resolvers.js';

const resolver = new Resolver();
defineResolvers(resolver);

export const handler = resolver.getDefinitions();

export { csCheck, csPerform, csRequest, csProvenance, csFindings, csRelease, csPending } from './actions.js';
export { onIssueEvent } from './triggers.js';
export { validateTransition, onGateFollowup } from './gate.js';
export { onSignOff } from './signoffs.js';
