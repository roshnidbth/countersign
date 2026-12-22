// Forge Key-Value Store access, with one key scheme for all Countersign records.
//
//   settings                          app settings
//   appAccount                        cached Countersign app user
//   m:{PROJECT}:{id}                  mandate
//   r:{PROJECT}:{id}                  countersign request
//   g:{PROJECT}:{ISSUE}:{ts}:{id}     gateway record (a change Countersign executed or observed for an agent)
//   v:{PROJECT}:{ISSUE}:{changeId}    review of a change (acknowledged / reverted)
//   f:{PROJECT}:{ts}:{id}             live finding raised by the event trigger
//   s:{PROJECT}:{ISSUE}:{ts}:{id}     a move the workflow gate stopped before it happened
//   p:{PROJECT}                       pause state: the current pause and earlier ones
//   gate:{PROJECT}                    where and when the workflow gate was last seen working
//   pass:{ISSUE}                      short-lived pass: Countersign is about to make a signed move
//   a:{PROJECT}:{agentSlug}           known agent registry
//   l:{PROJECT}:{newest first}:{id}   Countersign's own audit trail (grants, approvals, revocations)
//   e:{ts}:{id}                       the same, as written before version 2.12
//   cache:{name}                      short-lived caches
import { kvs, WhereConditions } from '@forge/kvs';
import { padTs, padNewestFirst } from './util.js';

export const keys = {
  settings: () => 'settings',
  appAccount: () => 'appAccount',
  mandate: (project, id) => `m:${project}:${id}`,
  mandatePrefix: (project) => (project ? `m:${project}:` : 'm:'),
  request: (project, id) => `r:${project}:${id}`,
  requestPrefix: (project) => (project ? `r:${project}:` : 'r:'),
  gateway: (project, issue, ts, id) => `g:${project}:${issue}:${padTs(ts)}:${id}`,
  gatewayPrefix: (project, issue) => (issue ? `g:${project}:${issue}:` : `g:${project}:`),
  review: (project, issue, changeId) => `v:${project}:${issue}:${changeId}`,
  reviewPrefix: (project, issue) => (issue ? `v:${project}:${issue}:` : `v:${project}:`),
  finding: (project, ts, id) => `f:${project}:${padTs(ts)}:${id}`,
  findingPrefix: (project) => (project ? `f:${project}:` : 'f:'),
  stop: (project, issue, ts, id) => `s:${project}:${issue}:${padTs(ts)}:${id}`,
  stopPrefix: (project, issue) => (issue ? `s:${project}:${issue}:` : `s:${project}:`),
  pause: (project) => `p:${project}`,
  gate: (project) => `gate:${project}`,
  pass: (issue) => `pass:${issue}`,
  attempt: (issue) => `attempt:${issue}`,
  agent: (project, agentSlug) => `a:${project}:${agentSlug}`,
  agentPrefix: (project) => (project ? `a:${project}:` : 'a:'),
  audit: (project, ts, id) => `l:${project || '-'}:${padNewestFirst(ts)}:${id}`,
  auditPrefix: (project) => `l:${project || '-'}:`,
  oldAuditPrefix: () => 'e:',
  cache: (name) => `cache:${name}`,
};

export async function get(key) {
  try {
    return (await kvs.get(key)) ?? null;
  } catch (err) {
    console.warn('kvs.get failed', key, err.message);
    return null;
  }
}

export async function set(key, value) {
  await kvs.set(key, value);
  return value;
}

export async function del(key) {
  try {
    await kvs.delete(key);
  } catch (err) {
    console.warn('kvs.delete failed', key, err.message);
  }
}

// Lists values whose keys start with `prefix`, in key order. Returns [{ key, value }].
export async function list(prefix, max = 1000) {
  const out = [];
  let cursor;
  let guard = 0;
  do {
    let query = kvs.query().where('key', WhereConditions.beginsWith(prefix)).limit(100);
    if (cursor) query = query.cursor(cursor);
    const res = await query.getMany();
    out.push(...(res?.results || []));
    cursor = res?.nextCursor;
    guard++;
  } while (cursor && out.length < max && guard < 50);
  return out.slice(0, max);
}

export async function listValues(prefix, max = 1000) {
  return (await list(prefix, max)).map((r) => r.value);
}

export async function cached(name, ttlMs, compute) {
  const key = keys.cache(name);
  const hit = await get(key);
  if (hit && hit.expires > Date.now()) return hit.value;
  const value = await compute();
  try {
    await set(key, { expires: Date.now() + ttlMs, value });
  } catch (err) {
    console.warn('cache write failed', name, err.message);
  }
  return value;
}
