// Runs from a queue after anything that changes who signed for what, and writes it where Jira's search can find it.
import { issuesForSignOff, setSignOff } from './lib/jira.js';
import { projectLedger } from './lib/ledger.js';
import { listRequests } from './lib/requests.js';
import { signOffOf, sameSignOff } from './lib/signoff.js';
import { projectOf } from './lib/util.js';

const AT_ONCE = 10;

export async function onSignOff(event, context) {
  const byProject = new Map();
  for (const key of event?.body?.issueKeys || []) byProject.set(projectOf(key), [...(byProject.get(projectOf(key)) || []), key]);
  const install = String(context?.installContext || '');
  const cloudId = install.includes('/') ? install.split('/').pop() : null;

  let written = 0;
  for (const [projectKey, issueKeys] of byProject) {
    const [ledger, pending] = await Promise.all([
      issuesForSignOff(issueKeys).then((rawIssues) => projectLedger(projectKey, { rawIssues, who: 'app', cloudId })),
      listRequests(projectKey, { status: 'pending' }),
    ]);
    const due = ledger.issues
      .map((issue) => ({ issue, now: signOffOf(ledger.entries.filter((e) => e.issueKey === issue.key), pending.filter((r) => r.issueKey === issue.key).length) }))
      .filter(({ issue, now }) => (issue.signOff || now.agentChanges || now.waiting) && !sameSignOff(issue.signOff, now));
    for (let i = 0; i < due.length; i += AT_ONCE) {
      const done = await Promise.allSettled(due.slice(i, i + AT_ONCE).map(({ issue, now }) => setSignOff(issue.key, now)));
      for (const d of done) if (d.status === 'rejected') console.warn('sign-off not written', d.reason?.message);
      written += done.filter((d) => d.status === 'fulfilled').length;
    }
  }
  console.log('[countersign] sign-off', JSON.stringify({ asked: event?.body?.issueKeys?.length || 0, written }));
}
