// Takes the record out of Jira as a spreadsheet, for an audit or a change review.
import { AUDIT_VERB, KIND_LABEL, VERDICTS, describeChange } from './format.js';

// Agents choose their own names and reasons, so a cell must never be able to run as a formula.
function cell(value) {
  const raw = value === null || value === undefined ? '' : String(value);
  const text = /^[=+\-@\t\r\n]/.test(raw) ? `'${raw}` : raw;
  return /[",\r\n]/.test(text) ? `"${text.replace(/"/g, '""')}"` : text;
}

// The mark at the start tells Excel the file is UTF-8.
export const toCsv = (head, rows) => `\uFEFF${[head, ...rows].map((row) => row.map(cell).join(',')).join('\r\n')}\r\n`;

const utc = (ts) => (ts ? new Date(ts).toISOString().slice(0, 19).replace('T', ' ') : '');

// The person whose signature covered an agent change when it was made.
function signedBy(e) {
  if (e.verdict !== 'countersigned' && e.verdict !== 'mandated') return '';
  return e.gateway?.approvedByName || e.mandate?.grantedByName || e.gateway?.mandateSnapshot?.grantedByName || '';
}

const SETTLED = { acknowledged: 'Signed after the fact', reverted: 'Reverted' };

export function ledgerCsv(entries) {
  const titles = new Map(entries.filter((e) => e.issueSummary).map((e) => [e.issueKey, e.issueSummary])); // stopped attempts carry only the key
  return toCsv(
    ['Time (UTC)', 'Work item', 'Summary', 'Changed by', 'Kind', 'Change', 'From', 'To', 'Outcome', 'Signed by', 'Mandate', 'Reason', 'Settled afterwards', 'Settled by', 'Settled at (UTC)'],
    entries.map((e) => {
      const mandate = e.mandate || e.gateway?.mandateSnapshot;
      return [
        utc(e.ts),
        e.issueKey,
        e.issueSummary || titles.get(e.issueKey),
        e.actor.name,
        KIND_LABEL[e.actor.kind] || e.actor.kind,
        describeChange(e).verb.replace(/ (it|the work item)$/, ''),
        e.from,
        e.to,
        e.verdict === 'human' ? 'Made by a person' : VERDICTS[e.verdict]?.label || e.verdict,
        signedBy(e),
        signedBy(e) ? mandate?.id : '',
        (signedBy(e) && mandate?.reason) || e.reason,
        SETTLED[e.review?.decision],
        e.review?.byName,
        utc(e.review?.ts),
      ];
    }),
  );
}

export function auditCsv(rows) {
  return toCsv(
    ['Time (UTC)', 'Who', 'What', 'About', 'Detail', 'Work item'],
    rows.map((a) => [utc(a.ts), a.byName, (AUDIT_VERB[a.type] || a.type).replace(/:$/, ''), a.subject, a.detail, a.issueKey]),
  );
}

export function saveCsv(name, csv) {
  const url = URL.createObjectURL(new Blob([csv], { type: 'text/csv;charset=utf-8' }));
  const link = Object.assign(document.createElement('a'), { href: url, download: `${name}-${new Date().toISOString().slice(0, 10)}.csv` });
  link.click();
  setTimeout(() => URL.revokeObjectURL(url), 10000);
}
