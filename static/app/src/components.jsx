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
  Choice,
  pressable,
  useToast,
} from './ui.jsx';
import { CHANNEL_LABEL, dayLabel, clock, describeChange, describeRequest, fullText, verbForKey, timeAgo, timeLeft, fullDate } from './format.js';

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
        {agent || e.actor.via || e.attempt ? <Chain e={e} onChanged={onChanged} compact={compact} /> : null}
      </div>
    </li>
  );
}

function Chain({ e, onChanged, compact }) {
  if (e.verdict === 'stopped' || e.verdict === 'held') {
    return (
      <div className="chain stop">
        <div className="cs-row">
          <VerdictLozenge verdict={e.verdict} />
          <span>
            <b>Nothing changed.</b> {e.reason}
          </span>
        </div>
        {!compact && e.stop?.askedName ? <div className="cs-mt-s cs-faint">{e.stop.askedName} was asked to sign for it.</div> : null}
      </div>
    );
  }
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
        {!compact && warningsIn(g.seen).length ? (
          <div className="cs-mt-s cs-faint">
            <Icon name="eye" size={12} /> On screen when {g.approvedByName || 'it was'} signed: {warningsIn(g.seen).join(' ')}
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

const BRIEF_ICON = { changed: 'refresh', blocked: 'ban', subtasks: 'list', unsigned: 'alert', waiting: 'link', release: 'rocket', goal: 'target', record: 'bot' };

const warningsIn = (items) => (items || []).filter((i) => i.tone === 'warn').map((i) => i.text);

// What the signer should know: facts from Jira, the goal, and how this agent's earlier changes turned out.
export function Brief({ items }) {
  if (!items?.length) return null;
  return (
    <div className="cs-brief">
      <div className="cs-brief-title">Before you sign</div>
      <ul>
        {items.map((b) => (
          <li key={b.kind + b.text} className={b.tone}>
            <Icon name={BRIEF_ICON[b.kind] || 'eye'} size={14} />
            <span>{b.text}</span>
          </li>
        ))}
      </ul>
    </div>
  );
}

export function RequestCard({ r, onDecided, compact = false, paused = false }) {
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
      } else toast(decision === 'close' ? 'Closed. There was nothing left to sign.' : 'Declined. The agent was told no.');
      onDecided?.(res);
    } catch (err) {
      toast(err.message, 'bad');
    } finally {
      setBusy(null);
    }
  };
  const pending = r.status === 'pending';
  const already = pending && (r.brief || []).some((b) => b.kind === 'already');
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
      {fullText(r) ? (
        <div className="cs-mt-s">
          <div className="cs-label">{r.action === 'comment' ? 'The comment, word for word' : `The new ${r.field}`}</div>
          <div className="cs-fulltext" tabIndex={0}>{fullText(r)}</div>
        </div>
      ) : null}
      <div className={r.channel === 'gate' ? 'quote plain' : 'quote'}>{r.channel === 'gate' ? r.rationale : `“${r.rationale}”`}</div>
      <div className="why">
        <Icon name="sparkle" size={12} /> {r.approver?.displayName ? `Routed to ${r.approver.displayName}` : ''}
        {r.approver?.teams?.length ? ` (${r.approver.teams.join(', ')})` : ''}
        {r.approver?.displayName ? ': ' : ''}
        {r.approver?.why || 'Anyone who could make this change can decide'}
        {' · '}
        {CHANNEL_LABEL[r.channel] || r.channel} · {timeAgo(r.createdAt)}
        {r.blockedBecause && !compact ? ` · blocked because ${r.blockedBecause.replace(/^./, (c) => c.toLowerCase())}` : ''}
      </div>
      {pending ? <Brief items={r.brief} /> : null}
      {pending ? (
        <>
          {r.cannotSign && !already ? (
            <div className="cs-mt-s cs-muted">
              <Icon name="eye" size={14} /> {r.cannotSign}
            </div>
          ) : null}
          {showOptions && !already ? (
            <div className="cs-mt-s">
              <Choice
                label="How far this signature reaches"
                value={scope}
                onChange={setScope}
                options={[
                  ['once', 'Just this once'],
                  ['issue', `${r.issueKey} for 7 days`],
                  ['project', `All of ${r.projectKey} for 7 days`],
                ]}
              />
            </div>
          ) : null}
          <div className="cs-row cs-mt-s">
            {already ? (
              <Button icon="check" small={compact} loading={busy === 'close'} disabled={!!busy} onClick={() => decide('close')}>
                Close request
              </Button>
            ) : (
              <>
                <Button appearance="success" icon="pen" small={compact} loading={busy === 'approve'} disabled={!!busy || paused || Boolean(r.cannotSign)} title={paused ? 'Resume agents to countersign' : r.cannotSign || undefined} onClick={() => decide('approve')}>
                  Countersign{scope === 'once' ? '' : scope === 'issue' ? ' for 7 days' : ' project-wide'}
                </Button>
                <Button icon="x" small={compact} loading={busy === 'deny'} disabled={!!busy} onClick={() => decide('deny')}>
                  Decline
                </Button>
                {paused || r.cannotSign ? null : (
                  <Button appearance="link" small onClick={() => setShowOptions((s) => !s)}>
                    {showOptions ? 'Fewer options' : 'Scope…'}
                  </Button>
                )}
              </>
            )}
          </div>
        </>
      ) : r.decidedByName ? (
        <div className="cs-faint cs-mt-s">
          {r.status === 'approved' ? 'Countersigned' : r.status === 'closed' ? 'Closed, already done,' : 'Declined'} by {r.decidedByName} {timeAgo(r.decidedAt)}
          {r.execution?.status === 'done' ? ' · change made' : r.execution?.status === 'failed' ? ` · change failed: ${r.execution.error}` : ''}
          {warningsIn(r.seen).length ? ` · on screen at the time: ${warningsIn(r.seen).join(' ')}` : ''}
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

// Suggestions drawn from people's own decisions. A person still has to sign.
export function Suggestions({ projectKey, items = [], onChanged }) {
  const toast = useToast();
  const store = `cs-hidden-${projectKey}`;
  const [hidden, setHidden] = useState(() => {
    try {
      return JSON.parse(window.localStorage.getItem(store) || '[]');
    } catch {
      return [];
    }
  });
  const [busy, setBusy] = useState(null);
  const shown = items.filter((i) => !hidden.includes(i.id));
  if (!shown.length) return null;
  const hide = (id) => {
    const next = [...hidden, id].slice(-50);
    setHidden(next);
    try {
      window.localStorage.setItem(store, JSON.stringify(next));
    } catch {
      /* storage can be unavailable inside the iframe */
    }
  };
  const act = async (s) => {
    setBusy(s.id);
    try {
      if (s.kind === 'grant') {
        await call('mandates.create', {
          projectKey,
          agentId: s.agentId,
          agentName: s.agentName,
          agentKind: s.agentKind,
          delegateOf: s.delegateOf,
          delegateName: s.delegateName,
          capabilities: [s.capability],
          statuses: s.capability === 'transition' ? [s.value] : [],
          fields: s.capability === 'edit' ? [s.value] : [],
          days: 7,
          reason: s.reason,
        });
        toast(`Mandate signed: ${s.agentName} can do this without asking for 7 days`);
      } else {
        await call('mandates.revoke', { projectKey, id: s.mandateId });
        toast(`Mandate revoked. ${s.agentName} has to ask again.`);
      }
      onChanged?.();
    } catch (err) {
      toast(err.message, 'bad');
    } finally {
      setBusy(null);
    }
  };
  return (
    <div className="cs-card">
      <h3>Suggested from your signatures</h3>
      <p className="cs-sub">Trust is earned: Countersign notices what you keep signing, and what you take back. Nothing changes until you decide.</p>
      {shown.map((s) => (
        <div key={s.id} className={`cs-suggest ${s.kind}`}>
          <Icon name={s.kind === 'grant' ? 'shield' : 'undo'} size={18} />
          <div style={{ flex: 1, minWidth: 200 }}>{s.text}</div>
          <Button small appearance={s.kind === 'grant' ? 'success' : 'danger'} icon={s.kind === 'grant' ? 'pen' : 'ban'} loading={busy === s.id} disabled={!!busy} onClick={() => act(s)}>
            {s.kind === 'grant' ? 'Sign a 7-day mandate' : 'Revoke its mandate'}
          </Button>
          <Button small appearance="subtle" onClick={() => hide(s.id)}>
            Not now
          </Button>
        </div>
      ))}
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
    size: 'large',
    context: { view: 'grant', projectKey, issueKey: issueKey || null },
    onClose: (payload) => onClose?.(payload),
  });
  modal.open();
}

export function GrantModal({ projectKey, issueKey }) {
  const [agents, setAgents] = useState(null);
  const [statuses, setStatuses] = useState([]);
  const [error, setError] = useState(null);
  React.useEffect(() => {
    Promise.all([call('agents.list', { projectKey }), call('project.statuses', { projectKey }).catch(() => [])])
      .then(([a, s]) => {
        setStatuses(s);
        setAgents(a);
      })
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
      projectStatuses={statuses}
      onClose={() => viewApi.close()}
      onCreated={(m) => viewApi.close({ created: m.id })}
    />
  );
}

const FIELD_CHOICES = [
  ['priority', 'Priority'],
  ['labels', 'Labels'],
  ['summary', 'Summary'],
  ['duedate', 'Due date'],
  ['description', 'Description'],
];

// Starting points for the mandates teams grant most. They only fill in the form; a person still signs.
function templatesFor(statuses) {
  const inProgress = statuses.filter((s) => s.category === 'indeterminate').map((s) => s.name);
  const done = statuses.filter((s) => s.category === 'done').map((s) => s.name);
  return [
    inProgress.length ? { id: 'start', label: 'Start work', caps: ['transition'], statuses: inProgress.slice(0, 1), fields: [], days: 7 } : null,
    { id: 'triage', label: 'Triage', caps: ['edit'], statuses: [], fields: ['priority', 'labels'], days: 7 },
    inProgress.length ? { id: 'coding', label: 'Coding agent', caps: ['transition', 'comment'], statuses: inProgress, fields: [], days: 14 } : null,
    done.length ? { id: 'close', label: 'Close finished work', caps: ['transition'], statuses: done.slice(0, 1), fields: [], days: 1 } : null,
    { id: 'comment', label: 'Comment only', caps: ['comment'], statuses: [], fields: [], days: 30 },
  ].filter(Boolean);
}

function Chips({ options, value, onToggle, label }) {
  return (
    <div className="cs-checks" role="group" aria-label={label}>
      {options.map(([v, text]) => (
        <span key={v} className={`cs-check small ${value.includes(v) ? 'on' : ''}`} role="checkbox" aria-checked={value.includes(v)} {...pressable(() => onToggle(v))}>
          {value.includes(v) ? <Icon name="check" size={12} /> : null}
          {text}
        </span>
      ))}
    </div>
  );
}

const flip = (list, v) => (list.includes(v) ? list.filter((x) => x !== v) : [...list, v]);

export function MandateDialog({ projectKey, issueKey, agents = [], projectStatuses = [], defaultDays = 7, onClose, onCreated, inline = false }) {
  const toast = useToast();
  const [agentChoice, setAgentChoice] = useState(agents[0] ? agents[0].agentId : '__new');
  const [newAgent, setNewAgent] = useState('');
  const [caps, setCaps] = useState(['transition']);
  const [fields, setFields] = useState([]);
  const [statuses, setStatuses] = useState([]);
  const [template, setTemplate] = useState(null);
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
        fields: caps.includes('edit') ? fields : [],
        statuses: caps.includes('transition') ? statuses : [],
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
          <span className="cs-label">Start from</span>
          <div className="cs-checks">
            {templatesFor(projectStatuses).map((t) => (
              <span
                key={t.id}
                className={`cs-check small ${template === t.id ? 'on' : ''}`}
                role="button"
                aria-pressed={template === t.id}
                {...pressable(() => {
                  setTemplate(t.id);
                  setCaps(t.caps);
                  setStatuses(t.statuses);
                  setFields(t.fields);
                  setDays(t.days);
                })}
              >
                {t.label}
              </span>
            ))}
          </div>
        </div>
        <div className="cs-field cs-span2">
          <span className="cs-label">May</span>
          <div className="cs-checks">
            {CAPS.map(([c, label]) => (
              <span key={c} className={`cs-check ${caps.includes(c) ? 'on' : ''}`} role="checkbox" aria-checked={caps.includes(c)} {...pressable(() => toggle(c))}>
                {caps.includes(c) ? <Icon name="check" size={14} /> : null}
                {label}
              </span>
            ))}
          </div>
        </div>
        {caps.includes('transition') ? (
          <div className="cs-field cs-span2">
            <span className="cs-label">Only to these statuses {statuses.length ? '' : '(none picked: any status)'}</span>
            <Chips label="Statuses" options={projectStatuses.map((s) => [s.name, s.name])} value={statuses} onToggle={(v) => setStatuses((cur) => flip(cur, v))} />
          </div>
        ) : null}
        {caps.includes('edit') ? (
          <div className="cs-field cs-span2">
            <span className="cs-label">Only these fields {fields.length ? '' : '(none picked: any field)'}</span>
            <Chips label="Fields" options={FIELD_CHOICES} value={fields} onToggle={(v) => setFields((cur) => flip(cur, v))} />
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
