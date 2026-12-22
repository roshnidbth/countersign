// Live watch: every Jira change made by an automation, app or service account is checked against
// human mandates the moment it happens. Unauthorized ones are flagged on the work item.
import { getSettings, getAppAccount } from './lib/settings.js';
import { getUser, addComment, notifyUsers, getProject } from './lib/jira.js';
import { classifyActor, evaluateAgentChange, capabilityOf, causedByMove, describeChange, VERDICT } from './lib/engine.js';
import { listMandates } from './lib/mandates.js';
import { pauseState, pauseWindows } from './lib/pause.js';
import { rememberAgent } from './lib/audit.js';
import { keys, set, get } from './lib/store.js';
import { noteSignOff } from './lib/signoff.js';
import { uid, slug, adfDoc, adfPanel, adfText, adfMention } from './lib/util.js';

const THROTTLE = 10 * 60 * 1000;

export async function onIssueEvent(event) {
  try {
    if (event?.selfGenerated) return;
    const actorId = event?.atlassianId;
    if (!actorId) return;
    const [settings, app] = await Promise.all([getSettings(), getAppAccount()]);
    if (actorId === app.accountId) return;
    const user = await getUser(actorId);
    const actor = classifyActor(
      { accountId: actorId, accountType: user?.accountType, displayName: user?.displayName },
      { appAccountId: app.accountId, agentAccounts: settings.agentAccounts },
    );
    if (actor.type !== 'agent') return;

    const issue = event.issue || {};
    const issueKey = issue.key;
    const projectKey = issue.fields?.project?.key || String(issueKey || '').split('-')[0];
    if (!issueKey || !projectKey) return;
    const ts = Number(event.timestamp) || Date.now();

    await rememberAgent(projectKey, { agentId: actor.id, agentName: actor.name, agentKind: actor.kind, channel: 'jira' });
    await noteSignOff(issueKey);

    const items =
      event.eventType === 'avi:jira:created:issue'
        ? [{ field: 'Work item', fieldId: null, fromString: null, toString: issue.fields?.summary || issueKey }]
        : (event.changelog?.items || []).filter((it, _, items) => !causedByMove(it, items));
    if (!items.length) return;

    const [all, pause] = await Promise.all([listMandates(projectKey), pauseState(projectKey)]);
    const mandates = all.filter((m) => m.agentId === actor.id);
    const pauses = pauseWindows(pause);
    const findings = [];
    for (const it of items) {
      const change = {
        issueKey,
        projectKey,
        field: it.field,
        fieldId: it.fieldId || null,
        from: it.fromString ?? it.from ?? null,
        to: it.toString ?? it.to ?? null,
        capability: capabilityOf(it.field, it.fieldId),
        ts,
      };
      const res = evaluateAgentChange(actor.id, change, mandates, { pauses });
      if (res.verdict !== VERDICT.MANDATED) findings.push({ ...change, verdict: res.verdict, reason: res.reason });
    }
    if (!findings.length) return;

    for (const f of findings) {
      const id = uid('F');
      await set(keys.finding(projectKey, ts, id), {
        id,
        ts,
        issueKey,
        projectKey,
        agentId: actor.id,
        agentName: actor.name,
        agentKind: actor.kind,
        change: describeChange(f),
        verdict: f.verdict,
        reason: f.reason,
      });
    }

    if (settings.mode !== 'flag') return;
    const throttleKey = keys.cache(`flag:${issueKey}:${slug(actor.id)}`);
    const last = await get(throttleKey);
    if (last && last.ts > Date.now() - THROTTLE) return;
    await set(throttleKey, { ts: Date.now() });

    let approver = null;
    const assignee = issue.fields?.assignee;
    if (assignee?.accountId && assignee.accountType !== 'app') approver = assignee;
    if (!approver) {
      try {
        const project = await getProject(projectKey);
        approver = project?.lead || null;
      } catch {
        approver = null;
      }
    }
    const lines = findings.slice(0, 5).map((f) => [adfText(`• ${actor.name} ${describeChange(f)}: ${f.reason}.`)]);
    const who = approver?.accountId
      ? [adfMention(approver.accountId, approver.displayName), adfText(', please acknowledge or revert it in the Countersign panel.')]
      : [adfText('Acknowledge or revert it in the Countersign panel.')];
    await addComment(
      issueKey,
      adfDoc([
        adfPanel('warning', [
          [adfText('Countersign: no human authorized this agent change', [{ type: 'strong' }])],
          ...lines,
          who,
        ]),
      ]),
      'app',
    );
    if (approver?.accountId) {
      await notifyUsers(
        issueKey,
        `Countersign: unauthorized change by ${actor.name} on ${issueKey}`,
        findings.map((f) => `${actor.name} ${describeChange(f)} (${f.reason})`).join('\n'),
        [approver.accountId],
      );
    }
  } catch (err) {
    console.error('Countersign trigger failed', err?.message || err);
  }
}
