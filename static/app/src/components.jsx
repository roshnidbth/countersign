import React, { useState } from 'react';
import { Modal, view as viewApi } from '@forge/bridge';
import { call } from './api.js';
import {
  Avatar,
  ActorTag,
  Button,
  Icon,
  Lozenge,
  VerdictLozenge,
  Dialog,
  useToast,
} from './ui.jsx';
import { CHANNEL_LABEL, dayLabel, clock, describeChange, describeRequest, verbForKey, timeAgo, timeLeft, fullDate } from './format.js';

// ---------- chain of custody timeline ----------

export function Timeline({ entries, onChanged, showIssue = false, compact = false }) {
  if (!entries?.length) return null;
  const groups = [];
  for (const e of entries) {
    const label = dayLabel(e.ts);
    if (!groups.length || groups[groups.length - 1].label !== label) groups.push({ label, items: [] });
    groups[groups.length - 1].items.push(e);
  }
  return (
    <ol className="cs-timeline">
      {groups.map((g) => (
        <React.Fragment key={g.label}>
          <li className="cs-day">{g.label}</li>
          {g.items.map((e) => (
            <TimelineEvent key={e.id} e={e} onChanged={onChanged} showIssue={showIssue} compact={compact} />
          ))}
        </React.Fragment>
      ))}
    </ol>
  );
}

function TimelineEvent({ e, onChanged, showIssue, compact }) {
  const d = describeChange(e);
  const agent = e.actor.type === 'agent';
  const dim = e.verdict === 'system';
  return (
    <li className={`cs-event ${dim ? 'dim' : ''}`}>
      <span className="node">
        <Avatar name={e.actor.name} src={e.actor.avatar} kind={e.actor.type === 'human' ? 'human' : e.actor.kind} />
      </span>
      <div className="body">
        <div className="line1">
          <span className="who">{e.actor.name}</span>
          <ActorTag actor={e.actor} />
          <span className="what">
            {showIssue ? (
              <>
                {verbForKey(d.verb)} <b>{e.issueKey}</b>
              </>
            ) : (
              d.verb
            )}
            {d.detail ? <span className="cs-muted"> · {d.detail}</span> : null}
          </span>
          <span className="when" title={fullDate(e.ts)}>
            {clock(e.ts)}
          </span>
        </div>
        {agent || e.actor.via ? <Chain e={e} onChanged={onChanged} compact={compact} /> : null}
      </div>
    </li>
  );
}

function Chain({ e, onChanged, compact }) {
  if (e.verdict === 'countersigned') {
    const g = e.gateway || {};
    const m = e.mandate || g.mandateSnapshot;
    return (
      <div className="chain ok">
        <div className="cs-row">
          <VerdictLozenge verdict="countersigned" />
          {g.approvedByName ? (
            <span>
              <b>{g.approvedByName}</b> countersigned this request
            </span>
          ) : (
            <span>
              Executed under <b>{m?.grantedByName || 'a teammate'}</b>’s mandate
            </span>
          )}
        </div>
        {!compact ? (
          <div className="cs-mt-s cs-faint">
            {g.delegateName ? `Operated by ${g.delegateName}` : 'Agent'} {CHANNEL_LABEL[g.channel] || ''}
            {m?.id ? ` · mandate ${m.id}` : ''}
            {m?.reason ? ` · “${m.reason}”` : ''}
            {m?.contextUrl ? (
              <>
                {' · '}
                <a href={m.contextUrl} target="_blank" rel="noreferrer">
                  decision
                </a>
              </>
            ) : null}
          </div>
        ) : null}
      </div>
    );
  }
  if (e.verdict === 'supervised') {
    return (
      <div className="chain">
        <div className="cs-row">
          <VerdictLozenge verdict="supervised" />
          <span>
            Made in a chat with <b>{e.attribution?.operatorName || 'a person'}</b>
          </span>
        </div>
        {!compact ? <div className="cs-mt-s cs-faint">From Jira’s own record of built-in agents. No Countersign signature.</div> : null}
      </div>
    );
  }
  if (e.verdict === 'mandated') {
    const m = e.mandate || {};
    return (
      <div className="chain ok">
        <div className="cs-row">
          <VerdictLozenge verdict="mandated" />
          <span>
            Authorized by <b>{m.grantedByName || 'a teammate'}</b>’s mandate
          </span>
        </div>
        {!compact && m.reason ? <div className="cs-mt-s cs-faint">“{m.reason}”</div> : null}
      </div>
    );
  }
  if (e.verdict === 'unmandated' || e.verdict === 'out-of-scope') {
    return (
      <div className={`chain ${e.review ? '' : e.verdict === 'unmandated' ? 'bad' : 'warn'}`}>
        <div className="cs-row">
          <VerdictLozenge verdict={e.verdict} />
          <span>{e.verdict === 'unmandated' ? <b>No human pressed go.</b> : <b>Outside its mandate.</b>}</span>
          <span>{e.reason}</span>
        </div>
        {e.review ? (
          <div className="cs-mt-s cs-row">
            <Lozenge tone={e.review.decision === 'reverted' ? 'info' : 'ok'} icon={e.review.decision === 'reverted' ? 'undo' : 'check'}>
              {e.review.decision}
            </Lozenge>
            <span className="cs-muted">
              by <b>{e.review.byName}</b> {timeAgo(e.review.ts)}
              {e.review.note ? ` · “${e.review.note}”` : ''}
            </span>
          </div>
        ) : onChanged ? (
          <ReviewActions e={e} onChanged={onChanged} />
        ) : null}
      </div>
    );
  }
  return null;
}

export function ReviewActions({ e, onChanged }) {
  const toast = useToast();
  const [busy, setBusy] = useState(null);
  const act = async (decision) => {
    setBusy(decision);
    try {
      await call('review.change', { issueKey: e.issueKey, changeId: e.id, decision });
      toast(decision === 'reverted' ? 'Change reverted and recorded' : 'Acknowledged: you countersigned it after the fact');
      onChanged?.();
    } catch (err) {
      toast(err.message, 'bad');
    } finally {
      setBusy(null);
    }
  };
  return (
    <div className="cs-row cs-mt-s">
      <Button small appearance="success" icon="pen" loading={busy === 'acknowledged'} disabled={!!busy} onClick={() => act('acknowledged')}>
        Countersign after the fact
      </Button>
      <Button
        small
        icon="undo"
        loading={busy === 'reverted'}
        disabled={!!busy || !e.revertable}
        title={e.revertable ? 'Undo this change' : 'This kind of change cannot be reverted automatically'}
        onClick={() => act('reverted')}
      >
        Revert
      </Button>
    </div>
  );
}

// ---------- countersign requests ----------

export function RequestCard({ r, onDecided, compact = false }) {
  const toast = useToast();
  const [busy, setBusy] = useState(null);
  const [scope, setScope] = useState('once');
  const [showOptions, setShowOptions] = useState(false);
  const decide = async (decision) => {
    setBusy(decision);
    try {
      const res = await call('requests.decide', {
        projectKey: r.projectKey,
        id: r.id,
        decision,
        scope,
        executeNow: true,
      });
      if (decision === 'approve') {
        toast(
          res.execution?.status === 'failed'
            ? `Countersigned, but Jira refused the change: ${res.execution.error}`
            : 'Countersigned. The change was made and recorded.',
          res.execution?.status === 'failed' ? 'bad' : '',
        );
      } else toast('Declined. The agent was told no.');
      onDecided?.(res);
    } catch (err) {
      toast(err.message, 'bad');
    } finally {
      setBusy(null);
    }
  };
  const pending = r.status === 'pending';
  return (
    <div className="cs-request">
      <div className="cs-row">
        <Avatar name={r.agentName} kind="delegate" small={compact} />
        <span className="cs-strong">{r.agentName}</span>
        {r.delegateName ? <span className="cs-faint">operated by {r.delegateName}</span> : null}
        <span className="cs-spacer" />
        {pending ? (
          <Lozenge tone="purple" icon="clock">
            Awaiting countersign
          </Lozenge>
        ) : (
          <Lozenge tone={r.status === 'approved' ? 'ok' : r.status === 'denied' ? 'bad' : ''}>{r.status}</Lozenge>
        )}
      </div>
      <div className="cs-mt-s">
        wants to <b>{describeRequest(r)}</b>
        {!compact && r.issueSummary ? <span className="cs-muted"> · {r.issueSummary}</span> : null}
      </div>
      <div className="quote">“{r.rationale}”</div>
      <div className="why">
        <Icon name="sparkle" size={12} /> {r.approver?.displayName ? `Routed to ${r.approver.displayName}` : ''}
        {r.approver?.teams?.length ? ` (${r.approver.teams.join(', ')})` : ''}
        {r.approver?.displayName ? ': ' : ''}
        {r.approver?.why || 'Any project admin can decide'}
        {' · '}
        {CHANNEL_LABEL[r.channel] || r.channel} · {timeAgo(r.createdAt)}
        {r.blockedBecause && !compact ? ` · blocked because ${r.blockedBecause.replace(/^./, (c) => c.toLowerCase())}` : ''}
      </div>
      {pending ? (
        <>
          {showOptions ? (
            <div className="cs-checks cs-mt-s" role="radiogroup" aria-label="Countersign scope">
              {[
                ['once', 'Just this once'],
                ['issue', `${r.issueKey} for 7 days`],
                ['project', `All of ${r.projectKey} for 7 days`],
              ].map(([v, label]) => (
                <span key={v} className={`cs-check ${scope === v ? 'on' : ''}`} role="radio" aria-checked={scope === v} tabIndex={0} onClick={() => setScope(v)} onKeyDown={(ev) => ev.key === 'Enter' && setScope(v)}>
                  {label}
                </span>
              ))}
            </div>
          ) : null}
          <div className="cs-row cs-mt-s">
            <Button appearance="success" icon="pen" small={compact} loading={busy === 'approve'} disabled={!!busy} onClick={() => decide('approve')}>
              Countersign{scope === 'once' ? '' : scope === 'issue' ? ' for 7 days' : ' project-wide'}
            </Button>
            <Button icon="x" small={compact} loading={busy === 'deny'} disabled={!!busy} onClick={() => decide('deny')}>
              Decline
            </Button>
            <Button appearance="link" small onClick={() => setShowOptions((s) => !s)}>
              {showOptions ? 'Fewer options' : 'Scope…'}
            </Button>
          </div>
        </>
      ) : r.decidedByName ? (
        <div className="cs-faint cs-mt-s">
          {r.status === 'approved' ? 'Countersigned' : 'Declined'} by {r.decidedByName} {timeAgo(r.decidedAt)}
          {r.execution?.status === 'done' ? ' · change made' : r.execution?.status === 'failed' ? ` · change failed: ${r.execution.error}` : ''}
        </div>
      ) : null}
    </div>
  );
}

// ---------- mandates ----------

export function MandateRow({ m, onRevoke }) {
  const [busy, setBusy] = useState(false);
  const tone = { active: 'ok', expired: '', revoked: 'bad', used: '' }[m.state] || '';
  return (
    <div className="cs-row" style={{ alignItems: 'flex-start', padding: '10px 0', borderBottom: '1px solid var(--cs-border)' }}>
      <Avatar name={m.agentName} kind="delegate" />
      <div style={{ flex: 1, minWidth: 0 }}>
        <div className="cs-row">
          <span className="cs-strong">{m.description || m.agentName}</span>
          <Lozenge tone={tone}>{m.state}</Lozenge>
          {m.source === 'request' ? <span className="cs-tag">from a countersign</span> : null}
        </div>
        <div className="cs-faint">
          Granted by {m.grantedByName} {timeAgo(m.createdAt)} · {m.state === 'active' ? timeLeft(m.expiresAt) : m.state}
          {m.maxUses ? ` · used ${m.uses || 0}/${m.maxUses}` : m.uses ? ` · used ${m.uses}×` : ''} · {m.id}
        </div>
        {m.reason ? <div className="cs-muted" style={{ fontSize: 13 }}>“{m.reason}”</div> : null}
        {m.contextUrl ? (
          <a href={m.contextUrl} target="_blank" rel="noreferrer" style={{ fontSize: 13 }}>
            Decision record <Icon name="external" size={12} />
          </a>
        ) : null}
      </div>
      {m.state === 'active' && onRevoke ? (
        <Button
          small
          icon="ban"
          loading={busy}
          onClick={async () => {
            setBusy(true);
            try {
              await onRevoke(m);
            } finally {
              setBusy(false);
            }
          }}
        >
          Revoke
        </Button>
      ) : null}
    </div>
  );
}

const CAPS = [
  ['transition', 'Move work between statuses'],
  ['edit', 'Edit fields'],
  ['assign', 'Assign work'],
  ['comment', 'Comment'],
];

// Opens the mandate form in a Jira modal (works from narrow panels and long pages alike).
export function openGrantModal({ projectKey, issueKey, onClose }) {
  const modal = new Modal({
    resource: 'app',
    size: 'medium',
    context: { view: 'grant', projectKey, issueKey: issueKey || null },
    onClose: (payload) => onClose?.(payload),
  });
  modal.open();
}

export function GrantModal({ projectKey, issueKey }) {
  const [agents, setAgents] = useState(null);
  const [error, setError] = useState(null);
  React.useEffect(() => {
    call('agents.list', { projectKey })
      .then(setAgents)
      .catch((err) => setError(err));
  }, [projectKey]);
  if (error) return <div className="cs-page"><div className="cs-banner bad">{error.message}</div></div>;
  if (!agents) return <div className="cs-loading"><span className="cs-spinner" /> Loading agents…</div>;
  return (
    <MandateDialog
      inline
      projectKey={projectKey}
      issueKey={issueKey}
      agents={agents}
      onClose={() => viewApi.close()}
      onCreated={(m) => viewApi.close({ created: m.id })}
    />
  );
}

export function MandateDialog({ projectKey, issueKey, agents = [], defaultDays = 7, onClose, onCreated, inline = false }) {
  const toast = useToast();
  const [agentChoice, setAgentChoice] = useState(agents[0] ? agents[0].agentId : '__new');
  const [newAgent, setNewAgent] = useState('');
  const [caps, setCaps] = useState(['transition']);
  const [fields, setFields] = useState('');
  const [statuses, setStatuses] = useState('');
  const [scope, setScope] = useState(issueKey ? 'issue' : 'project');
  const [days, setDays] = useState(defaultDays);
  const [reason, setReason] = useState('');
  const [contextUrl, setContextUrl] = useState('');
  const [busy, setBusy] = useState(false);
  const chosen = agents.find((a) => a.agentId === agentChoice);
  const toggle = (c) => setCaps((cur) => (cur.includes(c) ? cur.filter((x) => x !== c) : [...cur, c]));
  const submit = async () => {
    setBusy(true);
    try {
      const payload = {
        projectKey,
        issueKey: scope === 'issue' ? issueKey : null,
        capabilities: caps,
        fields: caps.includes('edit') ? fields : '',
        statuses: caps.includes('transition') ? statuses : '',
        days: Number(days),
        reason,
        contextUrl: contextUrl || null,
      };
      if (chosen) {
        Object.assign(payload, {
          agentId: chosen.agentId,
          agentName: chosen.agentName,
          agentKind: chosen.agentKind,
          delegateOf: chosen.delegateOf,
          delegateName: chosen.delegateName,
        });
      } else {
        if (!newAgent.trim()) throw new Error('Name the agent, for example Claude Code');
        Object.assign(payload, { agentName: newAgent.trim(), agentKind: 'delegate' });
      }
      const m = await call('mandates.create', payload);
      toast(`Mandate granted: ${m.description}`);
      if (onCreated) onCreated(m);
      else onClose();
    } catch (err) {
      toast(err.message, 'bad');
    } finally {
      setBusy(false);
    }
  };
  const footer = (
    <>
      <Button appearance="subtle" onClick={onClose}>
        Cancel
      </Button>
      <Button appearance="primary" icon="pen" loading={busy} onClick={submit} disabled={!caps.length || !reason.trim()}>
        Sign mandate
      </Button>
    </>
  );
  const Wrapper = inline ? InlineFrame : Dialog;
  return (
    <Wrapper title="Grant a mandate" icon="shield" onClose={onClose} footer={footer}>
      <p className="cs-muted" style={{ marginTop: 0 }}>
        A mandate is your signature on what an agent may do without asking again. Keep it narrow and short-lived. You can only delegate what you can do yourself.
      </p>
      <div className="cs-form-grid">
        <div className="cs-field cs-span2">
          <label htmlFor="cs-agent">Agent</label>
          <select id="cs-agent" className="cs-select" value={agentChoice} onChange={(e) => setAgentChoice(e.target.value)}>
            {agents.map((a) => (
              <option key={a.agentId} value={a.agentId}>
                {a.agentName}
                {a.delegateName ? ` (operated by ${a.delegateName})` : a.agentKind === 'automation' ? ' (automation rule)' : a.agentKind === 'app' ? ' (app)' : ''}
              </option>
            ))}
            <option value="__new">A new AI agent that I operate…</option>
          </select>
          {!chosen ? (
            <input className="cs-input cs-mt-s" placeholder="Agent name, for example Claude Code" value={newAgent} onChange={(e) => setNewAgent(e.target.value)} />
          ) : null}
        </div>
        <div className="cs-field cs-span2">
          <span className="cs-label">May</span>
          <div className="cs-checks">
            {CAPS.map(([c, label]) => (
              <span key={c} className={`cs-check ${caps.includes(c) ? 'on' : ''}`} role="checkbox" aria-checked={caps.includes(c)} tabIndex={0} onClick={() => toggle(c)} onKeyDown={(e) => e.key === 'Enter' && toggle(c)}>
                {caps.includes(c) ? <Icon name="check" size={14} /> : null}
                {label}
              </span>
            ))}
          </div>
        </div>
        {caps.includes('transition') ? (
          <div className="cs-field">
            <label htmlFor="cs-statuses">Only to these statuses</label>
            <input id="cs-statuses" className="cs-input" placeholder="In Progress, In Review (empty = any)" value={statuses} onChange={(e) => setStatuses(e.target.value)} />
          </div>
        ) : null}
        {caps.includes('edit') ? (
          <div className="cs-field">
            <label htmlFor="cs-fields">Only these fields</label>
            <input id="cs-fields" className="cs-input" placeholder="priority, labels (empty = any)" value={fields} onChange={(e) => setFields(e.target.value)} />
          </div>
        ) : null}
        <div className="cs-field">
          <label htmlFor="cs-scope">Where</label>
          <select id="cs-scope" className="cs-select" value={scope} onChange={(e) => setScope(e.target.value)}>
            {issueKey ? <option value="issue">Only {issueKey}</option> : null}
            <option value="project">All of {projectKey}</option>
          </select>
        </div>
        <div className="cs-field">
          <label htmlFor="cs-days">For how long</label>
          <select id="cs-days" className="cs-select" value={days} onChange={(e) => setDays(e.target.value)}>
            <option value={1}>1 day</option>
            <option value={3}>3 days</option>
            <option value={7}>7 days</option>
            <option value={14}>14 days</option>
            <option value={30}>30 days</option>
          </select>
        </div>
        <div className="cs-field cs-span2">
          <label htmlFor="cs-reason">Why (the decision behind it)</label>
          <textarea id="cs-reason" className="cs-textarea" placeholder="Release 2.4 runbook: the release bot may start and finish deploy tasks" value={reason} onChange={(e) => setReason(e.target.value)} />
        </div>
        <div className="cs-field cs-span2">
          <label htmlFor="cs-url">Link to the decision (optional)</label>
          <input id="cs-url" className="cs-input" placeholder="Confluence page, goal or meeting notes" value={contextUrl} onChange={(e) => setContextUrl(e.target.value)} />
        </div>
      </div>
    </Wrapper>
  );
}

// Same layout as Dialog, but filling a Forge modal instead of floating inside the iframe.
function InlineFrame({ title, icon, children, footer }) {
  return (
    <div className="cs-dialog" style={{ maxWidth: 'none', boxShadow: 'none', borderRadius: 0 }}>
      <header>
        {icon ? <Icon name={icon} size={22} color="var(--cs-ink-purple)" /> : null}
        <h3>{title}</h3>
      </header>
      <div className="content">{children}</div>
      {footer ? <footer>{footer}</footer> : null}
    </div>
  );
}
