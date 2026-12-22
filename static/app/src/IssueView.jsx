import React, { useState } from 'react';
import { Modal } from '@forge/bridge';
import { call } from './api.js';
import { Button, Icon, Spinner, ErrorBanner, useResource, Empty } from './ui.jsx';
import { Timeline, RequestCard, MandateRow, openGrantModal } from './components.jsx';
import { describeChange, timeAgo } from './format.js';

function statusOf(data) {
  const s = data.summary;
  if (data.pending?.length) {
    return {
      tone: 'purple',
      icon: 'clock',
      title: `${data.pending.length} agent request${data.pending.length === 1 ? '' : 's'} waiting for a countersign`,
      sub: 'An agent asked before acting. Decide below.',
    };
  }
  if (s.needsReview) {
    return {
      tone: 'bad',
      icon: 'alert',
      title: `${s.needsReview} agent change${s.needsReview === 1 ? '' : 's'} with no human sign-off`,
      sub: 'Countersign it after the fact, or revert it.',
    };
  }
  if (s.agentChanges) {
    const one = s.agentChanges === 1;
    const reviewedOnly = s.authorized < s.agentChanges;
    return {
      tone: 'ok',
      icon: 'check',
      title: one
        ? `The agent change here ${reviewedOnly ? 'was reviewed by a person' : 'traces back to a person'}`
        : `All ${s.agentChanges} agent changes ${reviewedOnly ? 'are accounted for' : 'trace back to a person'}`,
      sub: reviewedOnly
        ? `${s.authorized} authorized in advance, ${s.agentChanges - s.authorized} reviewed afterwards.`
        : 'Countersigned, mandated, or made with a person in the chat.',
    };
  }
  return { tone: 'idle', icon: 'person', title: 'No agent changes recorded here', sub: 'Agents that ask through Countersign, automations and built-in agents show up here.' };
}

// Narrow view in the issue sidebar (jira:issueContext).
export function IssueGlance({ issueKey }) {
  const res = useResource(() => call('issue.ledger', { issueKey }), [issueKey]);
  if (res.loading && !res.data) return <Spinner label="Tracing who pressed go" />;
  if (res.error) return <ErrorBanner error={res.error} onRetry={res.reload} />;
  const data = res.data;
  const st = statusOf(data);
  const agentEntries = data.entries.filter((e) => e.actor.type === 'agent');
  const activeMandates = data.mandates.filter((m) => m.state === 'active').length;
  const openChain = () => {
    const modal = new Modal({
      resource: 'app',
      size: 'large',
      context: { view: 'chain', issueKey },
      onClose: () => res.reload(),
    });
    modal.open();
  };
  return (
    <div className="cs-compact cs-stack">
      <div className={`cs-glance-status ${st.tone}`}>
        <Icon name={st.icon} size={20} />
        <div>
          <div className="big">{st.title}</div>
          <div style={{ fontSize: 12, opacity: 0.9 }}>{st.sub}</div>
        </div>
      </div>
      {data.pending.map((r) => (
        <RequestCard key={r.id} r={r} compact onDecided={res.reload} />
      ))}
      {agentEntries.length ? (
        <div>
          <div className="cs-section-title">Latest agent activity</div>
          {agentEntries.slice(0, 4).map((e) => {
            const d = describeChange(e);
            const ok = ['countersigned', 'mandated', 'supervised'].includes(e.verdict);
            return (
              <div className="cs-mini" key={e.id}>
                <Icon name={ok ? 'check' : 'alert'} size={18} color={ok ? 'var(--cs-ok-icon)' : e.review ? 'var(--cs-subtlest)' : 'var(--cs-bad-icon)'} />
                <div>
                  <b>{e.actor.name}</b> {d.verb} {d.detail ? <span className="cs-muted">{d.detail}</span> : null}
                  <div className="cs-faint">
                    {e.verdict === 'supervised'
                      ? `in a chat with ${e.attribution?.operatorName || 'a person'}`
                      : ok
                      ? `by ${e.gateway?.approvedByName || e.mandate?.grantedByName || 'a teammate'}’s sign-off`
                      : e.review
                        ? `${e.review.decision} by ${e.review.byName}`
                        : 'nobody pressed go'}{' '}
                    · {timeAgo(e.ts)}
                  </div>
                </div>
              </div>
            );
          })}
        </div>
      ) : null}
      {activeMandates ? (
        <div className="cs-faint">
          <Icon name="shield" size={12} /> {activeMandates} active mandate{activeMandates === 1 ? ' covers' : 's cover'} this work item
        </div>
      ) : null}
      <div className="cs-row">
        <Button appearance="primary" icon="eye" onClick={openChain}>
          Chain of custody
        </Button>
        <Button icon="shield" onClick={() => openGrantModal({ projectKey: data.issue.projectKey, issueKey, onClose: () => res.reload() })}>
          Grant mandate
        </Button>
      </div>
    </div>
  );
}

// Full chain of custody (jira:issuePanel and the modal).
export function IssueChain({ issueKey, inModal }) {
  const res = useResource(() => call('issue.ledger', { issueKey }), [issueKey]);
  const [filter, setFilter] = useState('all');
  if (res.loading && !res.data) return <Spinner label="Tracing who pressed go" />;
  if (res.error) return <ErrorBanner error={res.error} onRetry={res.reload} />;
  const data = res.data;
  const st = statusOf(data);
  const entries = data.entries.filter((e) => {
    if (filter === 'agents') return e.actor.type === 'agent';
    if (filter === 'review') return (e.verdict === 'unmandated' || e.verdict === 'out-of-scope') && !e.review;
    return e.verdict !== 'system';
  });
  return (
    <div className={inModal ? 'cs-page' : 'cs-compact'}>
      {inModal ? (
        <div className="cs-header">
          <div>
            <h1 className="cs-title">
              Who pressed go on {data.issue.key}?
            </h1>
            <p className="cs-tagline">{data.issue.summary}</p>
          </div>
        </div>
      ) : null}
      <div className={`cs-glance-status ${st.tone}`}>
        <Icon name={st.icon} size={20} />
        <div>
          <div className="big">{st.title}</div>
          <div style={{ fontSize: 12 }}>
            {data.summary.total} changes · {data.summary.agentChanges} by agents · {data.summary.authorized} authorized by people
          </div>
        </div>
      </div>
      {data.pending.length ? (
        <div className="cs-stack cs-mt">
          {data.pending.map((r) => (
            <RequestCard key={r.id} r={r} onDecided={res.reload} />
          ))}
        </div>
      ) : null}
      <div className="cs-row cs-mt">
        {[
          ['all', 'Everything'],
          ['agents', 'Agent changes'],
          ['review', 'Needs a decision'],
        ].map(([v, label]) => (
          <span key={v} className={`cs-check ${filter === v ? 'on' : ''}`} role="radio" aria-checked={filter === v} tabIndex={0} onClick={() => setFilter(v)} onKeyDown={(e) => e.key === 'Enter' && setFilter(v)}>
            {label}
          </span>
        ))}
        <span className="cs-spacer" />
        <Button small appearance="subtle" icon="refresh" onClick={res.reload} loading={res.loading}>
          Refresh
        </Button>
      </div>
      <div className="cs-mt">
        {entries.length ? (
          <Timeline entries={entries} onChanged={res.reload} />
        ) : (
          <Empty title="Nothing here" art="check">
            No changes match this filter.
          </Empty>
        )}
      </div>
      {data.mandates.length ? (
        <div className="cs-mt">
          <div className="cs-section-title">Mandates that apply here</div>
          {data.mandates.map((m) => (
            <MandateRow key={m.id} m={m} />
          ))}
        </div>
      ) : null}
    </div>
  );
}
