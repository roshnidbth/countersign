import { invoke } from '@forge/bridge';

// Calls a backend resolver. Resolvers return { ok, data } or { ok: false, error }.
export async function call(name, payload = {}) {
  let res;
  try {
    res = await invoke(name, payload);
  } catch (err) {
    throw new Error(err?.message || 'Countersign could not reach its backend');
  }
  if (!res || res.ok === false) throw new Error(res?.error || 'Something went wrong');
  return res.data;
}
