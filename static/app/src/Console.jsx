import React, { Fragment, useEffect, useMemo, useState } from 'react';
import { router } from '@forge/bridge';
import { call } from './api.js';
import {
  Logo,
  Tabs,
  Card,
  Kpi,
  Ring,
  Bars,
  TrustBar,
  Button,
  Choice,
  Icon,
  Lozenge,
  Spinner,
  ErrorBanner,
  Empty,
  Avatar,
  CopyButton,
  useResource,
  useToast,
  VerdictLozenge,
  Dialog,
} from './ui.jsx';
import { Timeline, RequestCard, MandateRow, ReviewActions, Suggestions, openGrantModal } from './components.jsx';
import { AUDIT_VERB, KIND_LABEL, timeAgo, describeChange, verbForKey, fullDate, withStops } from './format.js';
import { auditCsv, ledgerCsv, saveCsv } from './csv.js';

function remembered() {
  try {
    return window.localStorage.getItem('cs-project');
  } catch {
    return null;
  }
}

export function Console({ boot, initialProject }) {
  const projects = boot.projects || [];
  const saved = remembered();
  const [projectKey, setProjectKey] = useState(
    initialProject || (saved && projects.some((p) => p.key === saved) ? saved : projects[0]?.key) || '',
  );
  const [tab, setTab] = useState('overview');
  const [ledgerView, setLedgerView] = useState('agents');
  const goTo = (id, view = 'agents') => {
    setLedgerView(view);
    setTab(id);
  };
  const [pausing, setPausing] = useState(false);
  const [tick, setTick] = useState(0);
  const [settings, setSettings] = useState(boot.settings); // kept here, so a saved change survives switching tabs
  useEffect(() => {
    try {
      if (projectKey) window.localStorage.setItem('cs-project', projectKey);
    } catch {
      /* storage can be unavailable inside the iframe */
    }
  }, [projectKey]);
  const overview = useResource(() => (projectKey ? call('project.overview', { projectKey, days: 30 }) : Promise.resolve(null)), [projectKey, tick]);
  const refresh = () => setTick((t) => t + 1);
  const o = overview.data;
  const tabs = [
    { id: 'overview', label: 'Overview', icon: 'eye' },
    { id: 'inbox', label: 'Inbox', icon: 'inbox', count: o?.pending?.length || 0, tone: 'hot' },
    { id: 'review', label: 'Needs a decision', icon: 'alert', count: o?.reviewQueue?.length || 0, tone: 'bad' },
    { id: 'mandates', label: 'Mandates', icon: 'shield', count: o?.activeMandates || 0 },
    { id: 'ledger', label: 'Ledger', icon: 'list' },
    { id: 'releases', label: 'Releases', icon: 'rocket' },
    { id: 'connect', label: 'Connect agents', icon: 'plug' },
    { id: 'controls', label: 'Controls', icon: 'sliders' },
  ];
  return (
    <div className="cs-page">
      <div className="cs-header">
        <Logo />
        <div>
          <h1 className="cs-title">Countersign</h1>
          <p className="cs-tagline">Agents ask, people sign, and Jira shows who pressed go.</p>
        </div>
        <div className="cs-header-right">
          {initialProject ? (
            <Lozenge tone="info">{initialProject}</Lozenge>
          ) : (
            <select className="cs-select" style={{ width: 240 }} value={projectKey} onChange={(e) => setProjectKey(e.target.value)} aria-label="Project">
              {projects.map((p) => (
                <option key={p.key} value={p.key}>
                  {p.name} ({p.key})
                </option>
              ))}
            </select>
          )}
          <Button icon="refresh" onClick={refresh} loading={overview.loading} aria-label="Refresh">
            Refresh
          </Button>
          {o && !o.pause?.active ? (
            <Button icon="pause" onClick={() => setPausing(true)} title={`Suspend every mandate in ${projectKey} at once`}>
              Pause agents
            </Button>
          ) : null}
        </div>
      </div>
      {o?.pause?.active ? <PausedBanner projectKey={projectKey} pause={o.pause.active} onChanged={refresh} /> : null}
      {pausing ? <PauseDialog projectKey={projectKey} mandates={o?.activeMandates || 0} onClose={() => setPausing(false)} onChanged={refresh} /> : null}
      <Tabs tabs={tabs} value={tab} onChange={(id) => goTo(id)} />
      {/* The key gives each project a clean slate: no half-filled form or picked release carries over. */}
      <Fragment key={projectKey}>
        {!projectKey ? (
          <Empty title="No projects yet">Create a Jira project, then come back to see who pressed go.</Empty>
        ) : overview.error ? (
          <ErrorBanner error={overview.error} onRetry={overview.reload} />
        ) : tab === 'overview' ? (
          <Overview o={o} loading={overview.loading} projectKey={projectKey} boot={boot} goTo={goTo} refresh={refresh} onPause={() => setPausing(true)} />
        ) : tab === 'inbox' ? (
          <Inbox projectKey={projectKey} refresh={refresh} tick={tick} paused={Boolean(o?.pause?.active)} />
        ) : tab === 'review' ? (
          <Review o={o} loading={overview.loading} refresh={refresh} />
        ) : tab === 'mandates' ? (
          <Mandates projectKey={projectKey} boot={boot} refresh={refresh} tick={tick} suggestions={o?.suggestions} paused={Boolean(o?.pause?.active)} />
        ) : tab === 'ledger' ? (
          <Ledger key={ledgerView} projectKey={projectKey} tick={tick} refresh={refresh} startWith={ledgerView} />
        ) : tab === 'releases' ? (
          <Releases projectKey={projectKey} boot={boot} />
        ) : tab === 'connect' ? (
          <Connect boot={boot} projectKey={projectKey} />
        ) : (
          <Controls boot={boot} settings={settings} onSettings={setSettings} o={o} projectKey={projectKey} refresh={refresh} />
        )}
      </Fragment>
    </div>
  );
}

// ---------- pause ----------

function PausedBanner({ projectKey, pause, onChanged }) {
  const toast = useToast();
  const [busy, setBusy] = useState(false);
  const resume = async () => {
    setBusy(true);
    try {
      await call('agents.resume', { projectKey });
      toast('Agents resumed. Their mandates count again.');
      onChanged();
    } catch (err) {
      toast(err.message, 'bad');
    } finally {
      setBusy(false);
    }
  };
  return (
    <div className="cs-banner bad" style={{ marginBottom: 16 }}>
      <Icon name="pause" />
      <div className="text">
        <b>Agents are paused in {projectKey}.</b> {pause.byName} paused them {timeAgo(pause.from)}
        {pause.reason ? `: “${pause.reason}”` : ''}. No mandate counts until someone resumes them. People can work as usual.
      </div>
      <Button small icon="play" loading={busy} onClick={resume}>
        Resume agents
      </Button>
    </div>
  );
}

function PauseDialog({ projectKey, mandates, onClose, onChanged }) {
  const toast = useToast();
  const [reason, setReason] = useState('');
  const [busy, setBusy] = useState(false);
  const pause = async () => {
    setBusy(true);
    try {
      await call('agents.pause', { projectKey, reason });
      toast(`Every agent in ${projectKey} is paused`);
      onClose();
      onChanged();
    } catch (err) {
      toast(err.message, 'bad');
      setBusy(false);
    }
  };
  return (
    <Dialog
      title={`Pause every agent in ${projectKey}?`}
      icon="pause"
      width={520}
      onClose={onClose}
      footer={
        <>
          <Button appearance="subtle" onClick={onClose}>
            Cancel
          </Button>
          <Button appearance="danger" icon="pause" loading={busy} onClick={pause}>
            Pause agents
          </Button>
        </>
      }
    >
      <p className="cs-muted" style={{ marginTop: 0 }}>
        {mandates ? `${mandates} active mandate${mandates === 1 ? ' stops' : 's stop'} counting right away. ` : ''}Agents that ask are told to wait, the workflow gate turns all of them away, and any change an agent still makes is flagged. People are not affected.
      </p>
      <div className="cs-field">
        <label htmlFor="cs-pause-reason">Why (shown to agents and in the record)</label>
        <input id="cs-pause-reason" className="cs-input" placeholder="Release freeze" value={reason} onChange={(e) => setReason(e.target.value)} onKeyDown={(e) => e.key === 'Enter' && pause()} />
      </div>
    </Dialog>
  );
}

// ---------- overview ----------

function Overview({ o, loading, projectKey, boot, goTo, refresh, onPause }) {
  const [showDemo, setShowDemo] = useState(false);
  if (!o) return <Spinner label="Reading the last 30 days of changes" />;
  const s = o.summary;
  // Offer the guided demo until the project has agent activity to look at (or the demo already ran here).
  const demoRan = [...s.agents.map((a) => a.name), ...o.pending.map((r) => r.agentName)].some((n) => /\(demo\)/.test(n || ''));
  const noAgents = showDemo || (s.agentChanges < 5 && !demoRan);
  return (
    <div className="cs-stack">
      <Card className="cs-hero">
        <Ring value={s.agentChanges ? s.coverage : null} size={104} />
        <div>
          <h2>
            {s.agentChanges
              ? `${s.authorized} of ${s.agentChanges} agent changes in ${projectKey} trace back to a person`
              : `No agent changes recorded in ${projectKey} in the last 30 days`}
          </h2>
          <p>
            {s.needsReview
              ? `${s.needsReview} agent change${s.needsReview === 1 ? '' : 's'} went through with nobody’s sign-off. `
              : s.agentChanges
                ? s.authorized < s.agentChanges
                  ? `Nobody had signed for the other ${s.agentChanges - s.authorized === 1 ? 'one' : s.agentChanges - s.authorized} when ${s.agentChanges - s.authorized === 1 ? 'it' : 'they'} happened. A person has since signed or reverted ${s.agentChanges - s.authorized === 1 ? 'it' : 'them'}. `
                  : 'Every agent change was countersigned, covered by a mandate, or made with a person in the chat. '
                : 'When automations, apps or AI agents start changing work here, Countersign shows who authorized each change. '}
            {o.pending.length ? `${o.pending.length} request${o.pending.length === 1 ? ' is' : 's are'} waiting for a countersign.` : ''}
          </p>
          <div className="cs-row cs-mt-s">
            {o.pending.length ? (
              <Button appearance="purple" icon="inbox" onClick={() => goTo('inbox')}>
                Review {o.pending.length} request{o.pending.length === 1 ? '' : 's'}
              </Button>
            ) : null}
            {s.needsReview ? (
              <Button appearance="danger" icon="alert" onClick={() => goTo('review')}>
                Decide on {s.needsReview} change{s.needsReview === 1 ? '' : 's'}
              </Button>
            ) : null}
            <Button icon="plug" onClick={() => goTo('connect')}>
              Connect an AI agent
            </Button>
          </div>
        </div>
        <div className="cs-faint" style={{ textAlign: 'right' }}>
          {o.issuesScanned} work items scanned
          <br />
          last 30 days
        </div>
      </Card>

      {demoRan ? <Tour o={o} projectKey={projectKey} goTo={goTo} onPause={onPause} onRerun={() => setShowDemo(true)} /> : null}

      {noAgents ? (
        <DemoCard
          projectKey={projectKey}
          boot={boot}
          onStart={() => setShowDemo(true)}
          onDone={refresh}
        />
      ) : null}

      <div className="cs-grid kpis">
        <Kpi label="Agent changes" value={s.agentChanges} hint={`${s.total} changes in total`} />
        <Kpi label="Authorized by a person" value={s.authorized} tone="good" hint={authorizedHint(s.counts)} />
        <Kpi label="No human sign-off" value={s.needsReview} tone={s.needsReview ? 'bad' : ''} hint={`${s.reviewed} already reviewed`} />
        <Kpi label="Awaiting countersign" value={o.pending.length} tone={o.pending.length ? 'purple' : ''} hint="agents asked first" />
        <Kpi label="Stopped at the gate" value={o.stopCount} tone={o.stopCount ? 'purple' : ''} hint={o.gate ? 'before anything changed' : 'workflow gate not in use yet'} />
        <Kpi label="Active mandates" value={o.activeMandates} hint="human signatures in force" />
      </div>

      <div className="cs-grid two">
        <div className="cs-column">
          <Card>
            <h3>Latest agent activity</h3>
            <p className="cs-sub">Each change, and the person behind it</p>
            <div className="cs-mt">
              {o.recentAgentChanges.length || o.stops.length ? (
                <Timeline entries={withStops(o.recentAgentChanges, o.stops).slice(0, 12)} showIssue compact onChanged={refresh} />
              ) : (
                <p className="cs-muted">Nothing yet.</p>
              )}
            </div>
          </Card>
          <Card>
            <div className="cs-row between">
              <div>
                <h3>Who changed {projectKey}, day by day</h3>
                <p className="cs-sub">Last 14 days</p>
              </div>
            </div>
            <div className="cs-mt">
              <Bars series={s.series} />
            </div>
          </Card>
        </div>
        <div className="cs-column">
          <Suggestions projectKey={projectKey} items={o.suggestions} onChanged={refresh} />
          <Card>
            <h3>Agents at work</h3>
            <p className="cs-sub">Trust = share of an agent’s changes a person authorized</p>
            <div className="cs-mt">
              {s.agents.length ? (
                s.agents.slice(0, 6).map((a) => (
                  <div key={a.id} style={{ padding: '8px 0', borderBottom: '1px solid var(--cs-border)' }}>
                    <div className="cs-row">
                      <Avatar name={a.name} kind={a.kind} small />
                      <span className="cs-strong cs-ellipsis" style={{ maxWidth: 180 }}>
                        {a.name}
                      </span>
                      <span className="cs-tag">{KIND_LABEL[a.kind] || 'Agent'}</span>
                      <span className="cs-spacer" />
                      <span className={a.trust >= 90 ? 'cs-strong' : ''} style={{ color: a.trust >= 90 ? 'var(--cs-ok)' : a.trust >= 60 ? 'var(--cs-warn)' : 'var(--cs-bad)' }}>
                        {a.trust}%
                      </span>
                    </div>
                    <div className="cs-mt-s">
                      <TrustBar authorized={a.authorized} unauthorized={a.unauthorized} />
                    </div>
                    <div className="cs-faint cs-mt-s">
                      {a.total} change{a.total === 1 ? '' : 's'} on {a.issues} work item{a.issues === 1 ? '' : 's'} · last {timeAgo(a.lastSeen)}
                    </div>
                  </div>
                ))
              ) : (
                <p className="cs-muted">No agent activity yet.</p>
              )}
            </div>
          </Card>
          <Card>
            <div className="cs-row">
              <h3>Signatures</h3>
              <span className="cs-spacer" />
              {o.audit.length ? (
                <Button small appearance="subtle" onClick={() => goTo('ledger', 'signatures')}>
                  See all
                </Button>
              ) : null}
            </div>
            <p className="cs-sub">Countersign’s own audit trail: who granted, approved, declined and reviewed</p>
            <div className="cs-mt">{o.audit.length ? <AuditRows rows={o.audit} /> : <p className="cs-muted">No signatures yet.</p>}</div>
          </Card>
        </div>
      </div>
    </div>
  );
}

function authorizedHint(c) {
  const parts = [
    c.countersigned && `${c.countersigned} countersigned`,
    c.mandated && `${c.mandated} mandated`,
    c.supervised && `${c.supervised} in a chat`,
  ].filter(Boolean);
  return parts.join(' · ') || 'none yet';
}

function AuditRows({ rows, exact = false }) {
  return rows.map((a) => (
    <div key={a.id} className="cs-mini">
      <Icon name={AUDIT_ICON[a.type] || 'pen'} size={16} color="var(--cs-ink-purple)" />
      <div>
        <b>{a.byName}</b> {AUDIT_VERB[a.type] || a.type} <span className="cs-muted">{a.subject}</span>
        <div className="cs-faint">
          {exact ? fullDate(a.ts) : timeAgo(a.ts)}
          {a.detail ? ` · ${a.detail}` : ''}
        </div>
      </div>
    </div>
  ));
}

const AUDIT_ICON = {
  'request.denied': 'x',
  'request.closed': 'check',
  'mandate.granted': 'shield',
  'mandate.revoked': 'ban',
  'change.reverted': 'undo',
  'report.published': 'external',
  'request.created': 'clock',
  'agents.paused': 'pause',
  'agents.resumed': 'play',
  'gate.stopped': 'gate',
  'gate.held': 'gate',
};

// ---------- demo ----------

const STEP_LABEL = {
  setup: 'Create four work items in a demo release, one blocked by another',
  mandate: 'Grant release-bot a narrow, 7-day mandate',
  agent: 'release-bot acts: one change allowed, two need a signature and are routed to you',
  rogue: 'A rogue script bypasses Countersign (simulated)',
  human: 'A person makes an ordinary change',
};

function DemoCard({ projectKey, boot, onStart, onDone }) {
  const toast = useToast();
  const [running, setRunning] = useState(false);
  const [done, setDone] = useState([]);
  const [log, setLog] = useState([]);
  const run = async () => {
    onStart?.();
    setRunning(true);
    setDone([]);
    let state = { projectKey, log: [] };
    try {
      for (const step of boot.demoSteps) {
        state = await call('demo.step', { step, state });
        setDone((d) => [...d, step]);
        setLog(state.log || []);
      }
      toast('Demo ready. Your turn: five things to try');
      onDone?.();
    } catch (err) {
      toast(err.message, 'bad');
    } finally {
      setRunning(false);
    }
  };
  return (
    <Card>
      <div className="cs-row" style={{ alignItems: 'flex-start' }}>
        <div style={{ flex: 1 }}>
          <h3>See Countersign in action</h3>
          <p className="cs-sub">
            Runs a short, real scenario in {projectKey}: it creates work items and lets a demo agent act through the same gateway Rovo and MCP agents use. Nothing is faked except the rogue script, which is clearly labeled.
          </p>
          <ol className="cs-steps cs-mt">
            {boot.demoSteps.map((s) => (
              <li key={s} className={done.includes(s) ? 'done' : ''}>
                {STEP_LABEL[s]}
              </li>
            ))}
          </ol>
          {log.length ? (
            <div className="cs-code">{log.map((l) => `• ${l}`).join('\n')}</div>
          ) : null}
        </div>
        <Button appearance="purple" icon="sparkle" loading={running} onClick={run}>
          Run the demo in {projectKey}
        </Button>
      </div>
    </Card>
  );
}

// ---------- tour: what to try after the demo ----------

const isDemo = (name) => /\(demo\)/.test(name || '');

function Tour({ o, projectKey, goTo, onPause, onRerun }) {
  const key = `cs-tour-${projectKey}`;
  const [seen, setSeen] = useState(() => {
    try {
      return JSON.parse(window.localStorage.getItem(key) || '{}');
    } catch {
      return {};
    }
  });
  const mark = (patch) => {
    const next = { ...seen, ...patch };
    setSeen(next);
    try {
      window.localStorage.setItem(key, JSON.stringify(next));
    } catch {
      /* storage can be unavailable inside the iframe */
    }
  };
  if (seen.hidden) return null;
  const steps = [
    {
      id: 'sign',
      title: 'Sign or decline what release-bot asked for',
      help: 'It says one item is finished. Read “Before you sign”: Jira says that item is still blocked.',
      done: !o.pending.some((r) => isDemo(r.agentName)),
      label: 'Open the inbox',
      go: () => goTo('inbox'),
    },
    {
      id: 'review',
      title: 'Decide on the change nobody signed for',
      help: 'A script added the label skip-qa without asking. Revert it, or sign for it after the fact.',
      done: !o.reviewQueue.some((e) => isDemo(e.actor.name)),
      label: 'See the change',
      go: () => goTo('review'),
    },
    {
      id: 'release',
      title: 'Check whether the demo release is safe to ship',
      help: 'It says Hold until every agent change has a person behind it, then Ready to ship.',
      done: Boolean(seen.release),
      label: 'Check the release',
      go: () => {
        mark({ release: true });
        goTo('releases');
      },
    },
    {
      id: 'pause',
      title: 'Pause every agent, then resume them',
      help: 'One switch suspends every mandate in the project.',
      done: Boolean(o.pause?.active || o.pause?.windows?.length),
      label: 'Pause agents',
      go: onPause,
    },
    {
      id: 'gate',
      title: 'Stop an agent before it acts',
      help: 'Add the Countersign gate to a workflow transition, then let a rogue script try to get past it.',
      done: Boolean(o.gate?.stopped),
      label: 'Set up the gate',
      go: () => goTo('controls'),
    },
  ];
  const left = steps.filter((s) => !s.done).length;
  return (
    <Card>
      <div className="cs-row between">
        <div>
          <h3>{left ? `Your turn: ${left} thing${left === 1 ? '' : 's'} to try` : 'All five done'}</h3>
          <p className="cs-sub">
            {left
              ? `The demo left real requests and changes in ${projectKey}. Each step ticks itself off.`
              : `Next, open Rovo, switch to the Countersign agent and ask “Who pressed go in ${projectKey}?”, or connect your own coding agent.`}
          </p>
        </div>
        <div className="cs-row">
          <Button small appearance="subtle" icon="refresh" onClick={onRerun}>
            Run the demo again
          </Button>
          <Button small appearance="subtle" icon="x" onClick={() => mark({ hidden: true })}>
            Hide
          </Button>
        </div>
      </div>
      <ol className="cs-tour">
        {steps.map((s, i) => (
          <li key={s.id} className={s.done ? 'done' : ''}>
            <span className="dot">{s.done ? <Icon name="check" size={14} strokeWidth={3} /> : i + 1}</span>
            <div>
              <div className="cs-strong">{s.title}</div>
              <div className="cs-faint">{s.help}</div>
            </div>
            <Button small onClick={s.go} disabled={s.id === 'pause' && Boolean(o.pause?.active)}>
              {s.label}
            </Button>
          </li>
        ))}
      </ol>
    </Card>
  );
}

// ---------- inbox ----------

function Inbox({ projectKey, refresh, tick, paused }) {
  const res = useResource(() => call('requests.list', { projectKey }), [projectKey, tick]);
  if (res.loading && !res.data) return <Spinner />;
  if (res.error) return <ErrorBanner error={res.error} onRetry={res.reload} />;
  const pending = res.data.filter((r) => r.status === 'pending');
  const decided = res.data.filter((r) => r.status !== 'pending').slice(0, 20);
  const onDecided = () => {
    res.reload();
    refresh();
  };
  return (
    <div className="cs-stack">
      {paused && pending.length ? (
        <div className="cs-banner warn">
          <Icon name="pause" />
          <div className="text">Agents are paused, so nothing here can be signed until you resume them. You can still decline.</div>
        </div>
      ) : null}
      <div className="cs-banner purple">
        <Icon name="inbox" />
        <div className="text">
          Agents ask here before they act. Countersigning creates a mandate (once, for this work item, or project-wide), and Countersign makes the change for the agent and records your signature on it.
        </div>
      </div>
      {pending.length ? (
        pending.map((r) => <RequestCard key={r.id} r={r} onDecided={onDecided} paused={paused} />)
      ) : (
        <Empty title="Inbox zero" art="check">
          No agent is waiting for you in {projectKey}.
        </Empty>
      )}
      {decided.length ? (
        <>
          <div className="cs-section-title cs-mt">Recently decided</div>
          {decided.map((r) => (
            <RequestCard key={r.id} r={r} />
          ))}
        </>
      ) : null}
    </div>
  );
}

// ---------- review queue ----------

function Review({ o, loading, refresh }) {
  if (!o) return <Spinner />;
  if (!o.reviewQueue.length) {
    return (
      <Empty title="Nothing slipped through" art="check">
        Every agent change in the last 30 days was authorized by a person or has been reviewed.
      </Empty>
    );
  }
  return (
    <div className="cs-stack">
      <div className="cs-banner bad">
        <Icon name="alert" />
        <div className="text">
          <b>These agent changes went through with nobody’s sign-off.</b> Countersign one after the fact if it was fine (your name is recorded), or revert it. Countersign never undoes anything on its own.
        </div>
      </div>
      <Card className="flat">
        <table className="cs-table">
          <thead>
            <tr>
              <th>Agent</th>
              <th>Change</th>
              <th>Why it was flagged</th>
              <th>When</th>
              <th />
            </tr>
          </thead>
          <tbody>
            {o.reviewQueue.map((e) => {
              const d = describeChange(e);
              return (
                <tr key={e.id}>
                  <td>
                    <div className="cs-row">
                      <Avatar name={e.actor.name} kind={e.actor.kind} small />
                      <span className="cs-strong">{e.actor.name}</span>
                    </div>
                    <div className="cs-faint">{KIND_LABEL[e.actor.kind] || 'Agent'}</div>
                  </td>
                  <td>
                    {verbForKey(d.verb)}{' '}
                    <a
                      href="#"
                      onClick={(ev) => {
                        ev.preventDefault();
                        router.open(`/browse/${e.issueKey}`);
                      }}
                    >
                      {e.issueKey}
                    </a>{' '}
                    <span className="cs-muted">{d.detail}</span>
                    <div className="cs-faint cs-ellipsis" style={{ maxWidth: 280 }}>
                      {e.issueSummary}
                    </div>
                  </td>
                  <td>
                    <VerdictLozenge verdict={e.verdict} />
                    <div className="cs-faint">{e.reason}</div>
                  </td>
                  <td className="cs-faint" title={fullDate(e.ts)}>
                    {timeAgo(e.ts)}
                  </td>
                  <td style={{ minWidth: 250 }}>
                    <ReviewActions e={e} onChanged={refresh} />
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </Card>
    </div>
  );
}

// ---------- mandates ----------

function Mandates({ projectKey, boot, refresh, tick, suggestions, paused }) {
  const toast = useToast();
  const res = useResource(() => Promise.all([call('mandates.list', { projectKey }), call('agents.list', { projectKey })]), [projectKey, tick]);
  const [showAll, setShowAll] = useState(false);
  if (res.loading && !res.data) return <Spinner />;
  if (res.error) return <ErrorBanner error={res.error} onRetry={res.reload} />;
  const [mandates] = res.data;
  const active = mandates.filter((m) => m.state === 'active');
  const rest = mandates.filter((m) => m.state !== 'active');
  const revoke = async (m) => {
    try {
      await call('mandates.revoke', { projectKey, id: m.id });
      toast('Mandate revoked. The agent has to ask again.');
      res.reload();
      refresh();
    } catch (err) {
      toast(err.message, 'bad');
    }
  };
  return (
    <div className="cs-stack">
      <div className="cs-row between">
        <p className="cs-muted" style={{ margin: 0, maxWidth: 720 }}>
          A mandate is a person’s signature on what an agent may do without asking: which agent, which actions, where, and until when. Agents can never grant themselves one.
        </p>
        <Button
          appearance="primary"
          icon="shield"
          onClick={() =>
            openGrantModal({
              projectKey,
              onClose: () => {
                res.reload();
                refresh();
              },
            })
          }
        >
          Grant a mandate
        </Button>
      </div>
      <Suggestions
        projectKey={projectKey}
        items={suggestions}
        onChanged={() => {
          res.reload();
          refresh();
        }}
      />
      <Card>
        <h3>{paused ? 'Suspended while agents are paused' : 'In force'} ({active.length})</h3>
        {active.length ? active.map((m) => <MandateRow key={m.id} m={m} onRevoke={revoke} />) : <p className="cs-muted">No active mandates. Every agent change will need a countersign.</p>}
      </Card>
      {rest.length ? (
        <Card>
          <div className="cs-row between">
            <h3>History ({rest.length})</h3>
            <Button small appearance="subtle" onClick={() => setShowAll((s) => !s)}>
              {showAll ? 'Hide' : 'Show'}
            </Button>
          </div>
          {showAll ? rest.map((m) => <MandateRow key={m.id} m={m} />) : null}
        </Card>
      ) : null}
    </div>
  );
}

// ---------- ledger ----------

// Countersign writes who signed for what where Jira's own search can find it (see src/lib/signoff.js).
const SEARCHES = [
  ['Nobody signed', 'unsignedAgentChanges > 0'],
  ['Waiting for a person', 'waitingForSignature > 0'],
  ['I pressed go', 'pressedGo = currentUser()'],
  ['Changed by agents', 'agentChanges > 0'],
];

function JiraSearches({ projectKey }) {
  return (
    <Card>
      <h3>Search it in Jira</h3>
      <div className="cs-muted">Countersign adds these fields to Jira’s own search. Save one as a filter to use it on a board or a dashboard.</div>
      <div className="cs-searches cs-mt">
        {SEARCHES.map(([label, jql]) => (
          <button key={jql} type="button" className="cs-search" onClick={() => router.open(`/issues/?jql=${encodeURIComponent(`project = "${projectKey}" AND ${jql} ORDER BY updated DESC`)}`)}>
            <span className="cs-strong">
              {label} <Icon name="external" size={12} />
            </span>
            <code>{jql}</code>
          </button>
        ))}
      </div>
    </Card>
  );
}

function Ledger({ projectKey, tick, refresh, startWith }) {
  const res = useResource(() => call('project.ledger', { projectKey, days: 30 }), [projectKey, tick]);
  const [filter, setFilter] = useState(startWith);
  const onTrail = filter === 'signatures';
  const trail = useResource(() => (onTrail ? call('audit.list', { projectKey }) : Promise.resolve(null)), [projectKey, tick, onTrail]);
  const [agent, setAgent] = useState('all');
  const entries = useMemo(() => {
    const list = withStops(res.data?.entries, res.data?.stops);
    return list.filter((e) => {
      if (e.verdict === 'system') return false;
      if (filter === 'agents' && e.actor.type !== 'agent') return false;
      if (filter === 'review' && !((e.verdict === 'unmandated' || e.verdict === 'out-of-scope') && !e.review)) return false;
      if (agent !== 'all' && e.actor.id !== agent) return false;
      return true;
    });
  }, [res.data, filter, agent]);
  const view = onTrail ? trail : res;
  const shown = onTrail ? trail.data || [] : entries;
  const save = () => saveCsv(`countersign-${projectKey}-${onTrail ? 'signatures' : 'changes'}`, onTrail ? auditCsv(shown) : ledgerCsv(shown));
  return (
    <div className="cs-stack">
      <div className="cs-row">
        <Choice
          label="Show"
          value={filter}
          onChange={setFilter}
          options={[
            ['agents', 'Agent changes'],
            ['all', 'Everyone'],
            ['review', 'Needs a decision'],
            ['signatures', 'Signatures'],
          ]}
        />
        {onTrail ? null : (
          <select className="cs-select" style={{ width: 200 }} value={agent} onChange={(e) => setAgent(e.target.value)} aria-label="Agent">
            <option value="all">All agents</option>
            {(res.data?.summary.agents || []).map((a) => (
              <option key={a.id} value={a.id}>
                {a.name}
              </option>
            ))}
          </select>
        )}
        <span className="cs-spacer" />
        {view.data ? (
          <span className="cs-faint">
            {onTrail
              ? `${shown.length} entr${shown.length === 1 ? 'y' : 'ies'}, newest first`
              : `${shown.length} change${shown.length === 1 ? '' : 's'} · ${res.data.issuesScanned} work items · 30 days`}
          </span>
        ) : null}
        <Button icon="download" disabled={!shown.length} onClick={save} title="Save what is shown here as a spreadsheet">
          Download CSV
        </Button>
      </div>
      {onTrail ? null : <JiraSearches projectKey={projectKey} />}
      <Card>
        {view.error ? (
          <ErrorBanner error={view.error} onRetry={view.reload} />
        ) : !view.data ? (
          <Spinner label={onTrail ? 'Reading the audit trail' : 'Reading change history'} />
        ) : onTrail && shown.length ? (
          <AuditRows rows={shown} exact />
        ) : shown.length ? (
          <Timeline entries={entries} showIssue onChanged={() => { res.reload(); refresh(); }} />
        ) : (
          <Empty title={onTrail ? 'No signatures yet' : 'No changes match'} art="check">
            {onTrail ? 'Grants, approvals, declines and reviews are recorded here.' : 'Try another filter.'}
          </Empty>
        )}
      </Card>
    </div>
  );
}

// ---------- releases ----------

function Releases({ projectKey }) {
  const toast = useToast();
  const versions = useResource(() => call('releases.list', { projectKey }), [projectKey]);
  const [versionId, setVersionId] = useState('');
  const [report, setReport] = useState(null);
  const [loading, setLoading] = useState(false);
  const [spaces, setSpaces] = useState(null);
  const [spaceId, setSpaceId] = useState('');
  const [publishing, setPublishing] = useState(false);
  const [published, setPublished] = useState(null);
  useEffect(() => {
    if (versions.data?.length && !versionId) {
      const next = versions.data.find((v) => !v.released) || versions.data[0];
      setVersionId(next.id);
    }
  }, [versions.data, versionId]);
  useEffect(() => {
    if (!versionId) return;
    setLoading(true);
    setReport(null);
    setPublished(null);
    call('releases.report', { projectKey, versionId })
      .then(setReport)
      .catch((err) => toast(err.message, 'bad'))
      .finally(() => setLoading(false));
  }, [versionId, projectKey, toast]);
  const loadSpaces = async () => {
    try {
      const s = await call('confluence.spaces');
      setSpaces(s);
      setSpaceId(s[0]?.id || '');
    } catch (err) {
      toast(err.message, 'bad');
    }
  };
  const publish = async () => {
    setPublishing(true);
    try {
      const page = await call('releases.publish', { projectKey, versionId, spaceId });
      setPublished(page);
      toast('Published to Confluence');
    } catch (err) {
      toast(err.message, 'bad');
    } finally {
      setPublishing(false);
    }
  };
  if (versions.loading) return <Spinner />;
  if (versions.error) return <ErrorBanner error={versions.error} onRetry={versions.reload} />;
  if (!versions.data.length) {
    return (
      <Empty title={`${projectKey} has no releases yet`} art="pen">
        Add a release (fix version) in Jira, or run the demo from the Overview tab, then check it here before you ship.
      </Empty>
    );
  }
  return (
    <div className="cs-stack">
      <div className="cs-row">
        <span className="cs-label">Release</span>
        <select className="cs-select" style={{ width: 320 }} value={versionId} onChange={(e) => setVersionId(e.target.value)} aria-label="Release">
          {versions.data.map((v) => (
            <option key={v.id} value={v.id}>
              {v.name}
              {v.released ? ' (released)' : ''}
            </option>
          ))}
        </select>
      </div>
      {loading || !report ? (
        <Spinner label="Checking every change in this release" />
      ) : (
        <>
          <div className={`cs-banner ${report.ready ? 'ok' : 'bad'}`}>
            <Icon name={report.ready ? 'check' : 'alert'} size={22} />
            <div className="text">
              <b style={{ fontSize: 16 }}>{report.verdict}</b>
              <div>
                {report.totals.workItems} work items · {report.totals.changes} changes · {report.totals.agentChanges} by agents · {report.totals.authorized} authorized by people beforehand
                {report.totals.reviewed ? ` · ${report.totals.reviewed} reviewed afterwards` : ''}
              </div>
            </div>
            <Lozenge tone={report.ready ? 'okbold' : 'badbold'}>{report.ready ? 'Ready to ship' : 'Hold'}</Lozenge>
          </div>
          <Card className="flat">
            <table className="cs-table">
              <thead>
                <tr>
                  <th>Work item</th>
                  <th>Status</th>
                  <th className="cs-num">Agent changes</th>
                  <th>Countersigned by</th>
                  <th>Provenance</th>
                </tr>
              </thead>
              <tbody>
                {report.items.map((i) => (
                  <tr key={i.key}>
                    <td>
                      <b>{i.key}</b> <span className="cs-muted">{i.summary}</span>
                    </td>
                    <td>
                      <span className="cs-tag">{i.status}</span>
                    </td>
                    <td className="cs-num">{i.agentChanges}</td>
                    <td>
                      {i.signers.join(', ')}
                      {(i.reviewers || []).map((r) => (
                        <div key={r} className="cs-faint">
                          {r}
                        </div>
                      ))}
                      {!i.signers.length && !i.reviewers?.length ? <span className="cs-faint">—</span> : null}
                    </td>
                    <td>
                      {i.openFindings ? (
                        <>
                          <Lozenge tone="badbold" icon="alert">
                            {i.openFindings} unauthorized
                          </Lozenge>
                          {i.findings.map((f) => (
                            <div key={f.id} className="cs-faint">
                              {f.agent} {f.change}
                            </div>
                          ))}
                        </>
                      ) : i.agentChanges && i.signed < i.agentChanges ? (
                        <Lozenge tone="info" icon="eye">
                          Accounted for
                        </Lozenge>
                      ) : i.agentChanges ? (
                        <Lozenge tone="ok" icon="check">
                          All countersigned
                        </Lozenge>
                      ) : (
                        <Lozenge>No agent changes</Lozenge>
                      )}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </Card>
          <Card>
            <h3>Put it on the record</h3>
            <p className="cs-sub">Publish this provenance report to Confluence, for release notes, audits or the change advisory board.</p>
            <div className="cs-row cs-mt">
              {spaces ? (
                <>
                  <select className="cs-select" style={{ width: 280 }} value={spaceId} onChange={(e) => setSpaceId(e.target.value)} aria-label="Confluence space">
                    {spaces.map((s) => (
                      <option key={s.id} value={s.id}>
                        {s.name}
                      </option>
                    ))}
                  </select>
                  <Button appearance="primary" icon="external" loading={publishing} disabled={!spaceId} onClick={publish}>
                    Publish to Confluence
                  </Button>
                </>
              ) : (
                <Button icon="external" onClick={loadSpaces}>
                  Choose a Confluence space
                </Button>
              )}
              {published?.url ? (
                <a href={published.url} target="_blank" rel="noreferrer">
                  Open “{published.title}” <Icon name="external" size={12} />
                </a>
              ) : null}
            </div>
          </Card>
        </>
      )}
    </div>
  );
}

// ---------- connect ----------

function Connect({ boot, projectKey }) {
  const endpoint = boot.mcpEndpoint || 'https://mcp.atlassian.com/forge/<app-id>';
  const claude = `claude mcp add --transport http countersign ${endpoint}`;
  const cursor = JSON.stringify({ mcpServers: { countersign: { url: endpoint } } }, null, 2);
  return (
    <div className="cs-stack">
      <div className="cs-grid two">
        <Card>
          <div className="cs-row">
            <Icon name="sparkle" size={20} color="var(--cs-ink-purple)" />
            <h3 style={{ margin: 0 }}>Rovo</h3>
            <Lozenge tone="ok">Ready</Lozenge>
          </div>
          <p className="cs-sub cs-mt-s">
            Open Rovo chat and pick the <b>Countersign</b> agent. Ask “Who pressed go on {projectKey}-1?”, “Is our next release safe to ship?”, or tell it to change a work item; it can only act under a human mandate.
          </p>
          <p className="cs-sub">
            Building your own agent in Rovo Studio? Add the Countersign tools under <b>Tools → Add tools → Connected apps</b>, and the <b>countersign-protocol</b> skill comes with them.
          </p>
        </Card>
        <Card>
          <div className="cs-row">
            <Icon name="plug" size={20} color="var(--cs-ink-purple)" />
            <h3 style={{ margin: 0 }}>Any MCP client</h3>
            <Lozenge tone="purple">Coding agents and IDEs</Lozenge>
          </div>
          <p className="cs-sub cs-mt-s">Countersign is an MCP server. Coding agents check for a mandate, act through Countersign, or ask the accountable person, all from your IDE.</p>
          <div className="cs-label cs-mt-s">Endpoint</div>
          <div className="cs-row">
            <code className="cs-code" style={{ flex: 1 }}>
              {endpoint}
            </code>
            <CopyButton text={endpoint} />
          </div>
        </Card>
      </div>
      <Card>
        <h3>The protocol your agents follow</h3>
        <p className="cs-sub">Ships as the open countersign-protocol skill (SKILL.md), so third-party agents behave the same way Rovo does.</p>
        <ol className="cs-steps cs-mt">
          <li>
            <span className="cs-kbd">cs-check</span>: is there a human mandate for this change?
          </li>
          <li>
            <span className="cs-kbd">cs-perform</span>: if yes, Countersign makes the change and records who authorized it. If no, it routes a request to the accountable person (goal owner from Teamwork Graph, assignee or project lead).
          </li>
          <li>Never work around a pending countersign. Wait for a person.</li>
        </ol>
      </Card>
      <Card>
        <h3>Connect a coding agent in three steps</h3>
        <ol className="cs-steps cs-mt">
          <li>
            <b>Turn on external tools</b> (site admin, once): Atlassian Administration → Apps → Sites → your site → Connected apps → Countersign, then scroll down to Tools and click <b>Enable tools</b>.
          </li>
          <li>
            <b>Add the server.</b> Claude Code:
            <div className="cs-row cs-mt-s">
              <code className="cs-code" style={{ flex: 1 }}>
                {claude}
              </code>
              <CopyButton text={claude} />
            </div>
            <div className="cs-mt-s">Cursor and other clients (mcp.json):</div>
            <div className="cs-row cs-mt-s">
              <code className="cs-code" style={{ flex: 1 }}>
                {cursor}
              </code>
              <CopyButton text={cursor} />
            </div>
          </li>
          <li>
            <b>Sign in.</b> Your client opens an Atlassian consent screen; pick this site. From then on the agent acts as itself, operated by you, and every change it makes shows who countersigned it.
          </li>
        </ol>
      </Card>
    </div>
  );
}

// ---------- controls ----------

function Controls({ boot, settings, onSettings, o, projectKey, refresh }) {
  const toast = useToast();
  const [busy, setBusy] = useState(false);
  const [query, setQuery] = useState('');
  const [results, setResults] = useState([]);
  const save = async (patch) => {
    setBusy(true);
    try {
      onSettings(await call('settings.save', patch)); // only what changed, so another admin's edit is never undone
      toast('Settings saved');
    } catch (err) {
      toast(err.message, 'bad');
    } finally {
      setBusy(false);
    }
  };
  const search = async () => {
    try {
      setResults(await call('users.search', { query }));
    } catch (err) {
      toast(err.message, 'bad');
    }
  };
  return (
    <div className="cs-stack" style={{ maxWidth: 900 }}>
      {!boot.isAdmin ? (
        <div className="cs-banner info">
          <Icon name="sliders" />
          <div className="text">Only Jira admins can change these settings.</div>
        </div>
      ) : null}
      <GateCard boot={boot} o={o} projectKey={projectKey} refresh={refresh} holdsPeople={settings.gateHoldsPeople} busy={busy} onHold={(v) => save({ gateHoldsPeople: v })} />
      <Card>
        <h3>When an agent changes something without a mandate</h3>
        <div className="cs-mt">
          <Choice
            label="When an agent changes something without a mandate"
            value={settings.mode}
            disabled={!boot.isAdmin || busy}
            onChange={(mode) => mode !== settings.mode && save({ mode })}
            options={[
              ['flag', 'Flag it', 'Comment on the work item and notify the accountable person'],
              ['observe', 'Observe only', 'Record it in the ledger, stay quiet'],
            ]}
          />
        </div>
      </Card>
      <Card>
        <h3>Countersign rules</h3>
        <div className="cs-stack cs-mt">
          <label className="cs-row">
            <input type="checkbox" checked={settings.requireSeparateApprover} disabled={!boot.isAdmin || busy} onChange={(e) => save({ requireSeparateApprover: e.target.checked })} />
            <span>
              <b>Four-eyes rule:</b> the person operating an agent cannot sign for it: not its requests, not its mandates, and not what it already did
            </span>
          </label>
          <label className="cs-row">
            <input type="checkbox" checked={settings.commentOnRequests} disabled={!boot.isAdmin || busy} onChange={(e) => save({ commentOnRequests: e.target.checked })} />
            <span>Comment on the work item when an agent asks for a countersign</span>
          </label>
          <label className="cs-row">
            <span>Default mandate length</span>
            <select className="cs-select" style={{ width: 140 }} value={settings.defaultDays} disabled={!boot.isAdmin || busy} onChange={(e) => save({ defaultDays: Number(e.target.value) })}>
              {[1, 3, 7, 14, 30].map((d) => (
                <option key={d} value={d}>
                  {d} day{d === 1 ? '' : 's'}
                </option>
              ))}
            </select>
          </label>
        </div>
      </Card>
      <Card>
        <h3>Bots that look like people</h3>
        <p className="cs-sub">Countersign recognizes automation rules and apps on its own. Add service accounts (for example a CI user) so their changes are treated as agent changes too.</p>
        <div className="cs-mt">
          {settings.agentAccounts.length ? (
            settings.agentAccounts.map((a) => (
              <div key={a.accountId} className="cs-row" style={{ padding: '6px 0' }}>
                <Avatar name={a.displayName} kind="service" small />
                <span>{a.displayName}</span>
                <span className="cs-spacer" />
                {boot.isAdmin ? (
                  <Button small appearance="subtle" icon="x" onClick={() => save({ agentAccounts: settings.agentAccounts.filter((x) => x.accountId !== a.accountId) })}>
                    Remove
                  </Button>
                ) : null}
              </div>
            ))
          ) : (
            <p className="cs-muted">None yet.</p>
          )}
        </div>
        {boot.isAdmin ? (
          <div className="cs-row cs-mt">
            <input className="cs-input" style={{ width: 280 }} placeholder="Search for a user" value={query} onChange={(e) => setQuery(e.target.value)} onKeyDown={(e) => e.key === 'Enter' && search()} />
            <Button onClick={search} icon="eye">
              Search
            </Button>
          </div>
        ) : null}
        {results.map((u) => (
          <div key={u.accountId} className="cs-row" style={{ padding: '6px 0' }}>
            <Avatar name={u.displayName} src={u.avatar} small />
            <span>{u.displayName}</span>
            <span className="cs-tag">{u.accountType}</span>
            <span className="cs-spacer" />
            <Button
              small
              icon="bot"
              onClick={() => {
                save({ agentAccounts: [...settings.agentAccounts.filter((x) => x.accountId !== u.accountId), { accountId: u.accountId, displayName: u.displayName }] });
                setResults([]);
              }}
            >
              Treat as a bot
            </Button>
          </div>
        ))}
      </Card>
    </div>
  );
}

// Shows what the workflow gate does, where it was last seen working, and how to turn it on.
function GateCard({ boot, o, projectKey, refresh, holdsPeople, busy, onHold }) {
  const toast = useToast();
  const [trying, setTrying] = useState(false);
  const [tried, setTried] = useState(null);
  const gate = o?.gate;
  const seen = gate ? Object.entries(gate.statuses || {}).sort((a, b) => b[1] - a[1]) : [];
  const project = (boot.projects || []).find((p) => p.key === projectKey);
  const teamManaged = project?.style === 'next-gen';
  const workflowUrl = teamManaged ? `/jira/software/projects/${projectKey}/settings/issuetypes` : `/plugins/servlet/project-config/${projectKey}/workflows`;
  const hasDemo = o && [...(o.recentAgentChanges || []).map((e) => e.actor.name), ...(o.recentRequests || []).map((r) => r.agentName)].some((n) => isDemo(n));
  const attempt = async () => {
    setTrying(true);
    setTried(null);
    try {
      setTried(await call('gate.try', { projectKey }));
      refresh();
    } catch (err) {
      toast(err.message, 'bad');
    } finally {
      setTrying(false);
    }
  };
  return (
    <Card>
      <div className="cs-row between">
        <h3 style={{ margin: 0 }}>
          <Icon name="gate" size={18} color="var(--cs-ink-purple)" style={{ verticalAlign: -3, marginRight: 6 }} />
          Workflow gate
        </h3>
        {seen.length ? (
          <Lozenge tone="ok" icon="check">
            Working on {seen.map(([name]) => `→ ${name}`).join(', ')}
          </Lozenge>
        ) : (
          <Lozenge>Not seen in {projectKey} yet</Lozenge>
        )}
      </div>
      <p className="cs-sub cs-mt-s">Jira asks Countersign before anything moves through a gated transition, so an agent that never asks is stopped before it changes anything.</p>
      <div className="cs-flow">
        <div>
          <b>An agent with a mandate</b>
          Goes through, and the move is recorded against that mandate.
        </div>
        <div>
          <b>An agent without one</b>
          Is stopped. Its attempt becomes a request, routed to the accountable person.
        </div>
        <div>
          <b>A person</b>
          Goes through{holdsPeople ? ', once every agent change on the work item is signed or reverted.' : '.'}
        </div>
      </div>
      {gate ? (
        <p className="cs-faint cs-mt-s">
          {gate.checks} move{gate.checks === 1 ? '' : 's'} checked · {gate.stopped} agent{gate.stopped === 1 ? '' : 's'} stopped · {gate.held} held for a signature · last check {timeAgo(gate.lastRun)}
        </p>
      ) : null}
      <label className="cs-row cs-mt">
        <input type="checkbox" checked={Boolean(holdsPeople)} disabled={!boot.isAdmin || busy} onChange={(e) => onHold(e.target.checked)} />
        <span>
          <b>Hold people too</b> while an agent change on the work item has no signature
        </span>
      </label>
      <div className="cs-divider" />
      <h4 style={{ margin: '0 0 8px' }}>{seen.length ? 'Add it to another transition' : 'Turn it on (Jira admin, about a minute)'}</h4>
      <ol className="cs-steps">
        {teamManaged ? (
          <li>
            Open the work types page, pick a work type (the demo uses Task) and click <b>Edit workflow</b>.
          </li>
        ) : (
          <li>
            Open the project’s workflows and click <b>Edit workflow</b>.
          </li>
        )}
        <li>
          In the diagram, click the label on the arrow into <b>Done</b> (it usually says Any).
        </li>
        <li>
          On the right, click + next to <b>Validate details</b>, pick <b>Countersign gate</b>, then Select and Add.
        </li>
        <li>
          Click <b>Update workflow</b>, and Save if Jira asks.
        </li>
      </ol>
      <div className="cs-row">
        <Button icon="external" onClick={() => router.open(workflowUrl)}>
          Open {projectKey}’s {teamManaged ? 'work types' : 'workflows'}
        </Button>
        {hasDemo ? (
          <Button appearance="purple" icon="bot" loading={trying} onClick={attempt}>
            Let a rogue script try it
          </Button>
        ) : null}
      </div>
      {tried ? (
        <div className={`cs-banner cs-mt ${tried.stopped ? 'ok' : 'warn'}`}>
          <Icon name={tried.stopped ? 'gate' : 'alert'} />
          <div className="text">
            {tried.stopped ? (
              <>
                <b>
                  Jira refused to move {tried.issueKey} to {tried.to}.
                </b>{' '}
                What the script was told: “{tried.message}”
              </>
            ) : (
              <>
                <b>
                  The script moved {tried.issueKey} to {tried.to}.
                </b>{' '}
                There is no gate on that transition yet, so Countersign could only flag it afterwards. It is waiting under Needs a decision.
              </>
            )}
          </div>
        </div>
      ) : null}
    </Card>
  );
}
