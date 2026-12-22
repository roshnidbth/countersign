// Release readiness: before you ship, see who pressed go on every change in the release.
import api, { route } from '@forge/api';
import { getVersions, siteBaseUrl, browseUrl } from './jira.js';
import { projectLedger } from './ledger.js';
import { needsReview, VERDICT, describeChange, whoPressedGo } from './engine.js';
import { recordAudit } from './audit.js';
import { GatewayError } from './util.js';

export async function listReleases(projectKey, who = 'user') {
  const versions = await getVersions(projectKey, who);
  return versions.filter((v) => !v.archived).reverse();
}

export async function releaseReport(projectKey, versionId, cloudId = null, who = 'user') {
  const versions = await getVersions(projectKey, who);
  const version = versions.find((v) => String(v.id) === String(versionId));
  if (!version) throw new GatewayError('Release not found');
  const ledger = await projectLedger(projectKey, {
    jql: `project = "${projectKey}" AND fixVersion = ${Number(version.id)} ORDER BY key ASC`,
    max: 200,
    cloudId,
    who,
  });
  const byIssue = new Map(ledger.issues.map((i) => [i.key, { issue: i, entries: [] }]));
  for (const e of ledger.entries) byIssue.get(e.issueKey)?.entries.push(e);
  const items = [...byIssue.values()].map(({ issue, entries }) => {
    const agentEntries = entries.filter((e) => e.actor.type === 'agent');
    const open = entries.filter(needsReview);
    const humans = [...new Set(entries.filter((e) => e.verdict === VERDICT.HUMAN).map((e) => e.actor.name))];
    const signers = [
      ...new Set(
        entries
          .filter((e) => e.verdict === VERDICT.COUNTERSIGNED || e.verdict === VERDICT.MANDATED)
          .map((e) => e.gateway?.approvedByName || e.mandate?.grantedByName)
          .filter(Boolean),
      ),
    ];
    return {
      key: issue.key,
      summary: issue.summary,
      status: issue.status,
      statusCategory: issue.statusCategory,
      agentChanges: agentEntries.length,
      openFindings: open.length,
      reviewed: entries.filter((e) => e.review).length,
      reviewers: [...new Set(entries.filter((e) => e.review?.byName).map((e) => `${e.review.decision === 'reverted' ? 'Reverted' : 'Signed afterwards'} by ${e.review.byName}`))],
      signed: entries.filter((e) => e.verdict === VERDICT.COUNTERSIGNED || e.verdict === VERDICT.MANDATED).length,
      humans,
      signers,
      findings: open.map((e) => ({
        id: e.id,
        agent: e.actor.name,
        change: describeChange(e),
        reason: e.reason,
        ts: e.ts,
      })),
    };
  });
  const open = items.reduce((n, i) => n + i.openFindings, 0);
  const agentChanges = items.reduce((n, i) => n + i.agentChanges, 0);
  const authorized = ledger.summary.authorized;
  return {
    version,
    projectKey,
    generatedAt: Date.now(),
    ready: open === 0,
    verdict:
      open === 0
        ? agentChanges === 0
          ? 'Ready to ship: no agent changes are recorded in this release.'
          : `Ready to ship: all ${agentChanges} agent change${agentChanges === 1 ? '' : 's'} trace back to a human decision.`
        : `Hold: ${open} agent change${open === 1 ? '' : 's'} in this release ${open === 1 ? 'has' : 'have'} no human authorization.`,
    totals: {
      workItems: items.length,
      changes: ledger.summary.total,
      agentChanges,
      authorized,
      reviewed: items.reduce((n, i) => n + i.reviewed, 0),
      open,
      coverage: ledger.summary.coverage,
    },
    agents: ledger.summary.agents,
    pressedGo: whoPressedGo(ledger.entries),
    items,
  };
}

function esc(s) {
  return String(s ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

export function reportStorageFormat(report, baseUrl) {
  const t = report.totals;
  const status = report.ready
    ? `<ac:structured-macro ac:name="status"><ac:parameter ac:name="colour">Green</ac:parameter><ac:parameter ac:name="title">READY TO SHIP</ac:parameter></ac:structured-macro>`
    : `<ac:structured-macro ac:name="status"><ac:parameter ac:name="colour">Red</ac:parameter><ac:parameter ac:name="title">HOLD</ac:parameter></ac:structured-macro>`;
  const rows = report.items
    .map(
      (i) =>
        `<tr><td><a href="${esc(browseUrl(baseUrl, i.key))}">${esc(i.key)}</a></td><td>${esc(i.summary)}</td><td>${esc(
          i.status,
        )}</td><td>${i.agentChanges}</td><td>${esc(i.signers.join(', ') || '—')}${i.reviewers.map((r) => `<br />${esc(r)}`).join('')}</td><td>${
          i.openFindings
            ? `<strong>${i.openFindings} without authorization</strong>`
            : i.agentChanges
              ? i.signed === i.agentChanges
                ? 'All countersigned'
                : 'Accounted for'
              : 'No agent changes'
        }</td></tr>`,
    )
    .join('');
  const findings = report.items
    .flatMap((i) => i.findings.map((f) => ({ ...f, key: i.key })))
    .map(
      (f) =>
        `<tr><td>${esc(f.key)}</td><td>${esc(f.agent)}</td><td>${esc(f.change)}</td><td>${esc(f.reason)}</td><td>${esc(
          new Date(f.ts).toISOString().slice(0, 16).replace('T', ' '),
        )} UTC</td></tr>`,
    )
    .join('');
  const agents = report.agents
    .map(
      (a) =>
        `<tr><td>${esc(a.name)}</td><td>${a.total}</td><td>${a.authorized}</td><td>${a.unauthorized}</td><td>${a.trust}%</td></tr>`,
    )
    .join('');
  return `
<p>${status} ${esc(report.verdict)}</p>
<ac:structured-macro ac:name="info"><ac:rich-text-body><p>Generated by Countersign on ${esc(
    new Date(report.generatedAt).toUTCString(),
  )}. Countersign checked every recorded change in release <strong>${esc(report.version.name)}</strong>. Changes by automation rules, apps, marked service accounts, built-in agents that Jira labels, and agents using Countersign are traced to the human behind them. An agent that used a person’s login without Jira labeling it appears as that person.</p></ac:rich-text-body></ac:structured-macro>
<h2>Summary</h2>
<table><tbody>
<tr><th>Work items</th><td>${t.workItems}</td></tr>
<tr><th>Changes</th><td>${t.changes}</td></tr>
<tr><th>Agent changes</th><td>${t.agentChanges}</td></tr>
<tr><th>Authorized by a person beforehand</th><td>${t.authorized}</td></tr>
<tr><th>Signed or reverted by a person afterwards</th><td>${t.reviewed}</td></tr>
<tr><th>No human decision yet</th><td>${t.open}</td></tr>
</tbody></table>
<h2>Work items</h2>
<table><thead><tr><th>Key</th><th>Summary</th><th>Status</th><th>Agent changes</th><th>Countersigned by</th><th>Provenance</th></tr></thead><tbody>${rows}</tbody></table>
${findings ? `<h2>Needs a decision</h2><table><thead><tr><th>Work item</th><th>Agent</th><th>Change</th><th>Why it was flagged</th><th>When</th></tr></thead><tbody>${findings}</tbody></table>` : ''}
${agents ? `<h2>Agents in this release</h2><table><thead><tr><th>Agent</th><th>Changes</th><th>Authorized</th><th>Unauthorized</th><th>Trust</th></tr></thead><tbody>${agents}</tbody></table>` : ''}
`;
}

export async function confluenceSpaces() {
  const res = await api.asUser().requestConfluence(route`/wiki/api/v2/spaces?limit=50&sort=name&status=current`, {
    headers: { Accept: 'application/json' },
  });
  if (!res.ok) {
    const text = await res.text();
    throw new GatewayError(
      res.status === 404 || res.status === 401 || res.status === 403
        ? 'Connect Countersign to Confluence to publish reports (Apps > Connected apps > Countersign)'
        : `Confluence returned ${res.status}: ${text.slice(0, 200)}`,
    );
  }
  const body = await res.json();
  return (body.results || []).map((s) => ({ id: s.id, key: s.key, name: s.name, type: s.type }));
}

export async function publishReport(projectKey, versionId, spaceId, by, cloudId = null) {
  const report = await releaseReport(projectKey, versionId, cloudId);
  const baseUrl = await siteBaseUrl();
  const title = `Release provenance: ${projectKey} ${report.version.name} (${new Date().toISOString().slice(0, 16).replace('T', ' ')} UTC)`;
  const res = await api.asUser().requestConfluence(route`/wiki/api/v2/pages`, {
    method: 'POST',
    headers: { Accept: 'application/json', 'Content-Type': 'application/json' },
    body: JSON.stringify({
      spaceId: String(spaceId),
      status: 'current',
      title,
      body: { representation: 'storage', value: reportStorageFormat(report, baseUrl) },
    }),
  });
  const text = await res.text();
  if (!res.ok) throw new GatewayError(`Confluence returned ${res.status}: ${text.slice(0, 200)}`);
  const page = JSON.parse(text);
  const wikiBase = baseUrl ? `${baseUrl.replace(/\/$/, '')}/wiki` : '';
  const url = page?._links?.webui ? `${wikiBase}${page._links.webui}` : null;
  await recordAudit({
    type: 'report.published',
    projectKey,
    byAccountId: by.accountId,
    byName: by.displayName,
    subject: title,
    detail: url || '',
  });
  return { id: page.id, title, url };
}
