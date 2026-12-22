import React, { createContext, useCallback, useContext, useEffect, useRef, useState } from 'react';
import { VERDICTS, KIND_LABEL, colorFor, initials } from './format.js';

// ---------- icons ----------

const PATHS = {
  person: 'M12 12a4 4 0 1 0 0-8 4 4 0 0 0 0 8zm-7 8a7 7 0 0 1 14 0',
  pen: 'M15 4l5 5L9 20l-6 1 1-6zM13 6l5 5',
  shield: 'M12 3l7 3v6c0 4.5-3 7.5-7 9-4-1.5-7-4.5-7-9V6zm-3 9l2 2 4-4',
  alert: 'M12 4l9 16H3zM12 10v4m0 3v.01',
  gear: 'M12 15a3 3 0 1 0 0-6 3 3 0 0 0 0 6zm7-3l2-1-2-4-2 1-2-1-1-2h-4L9 7 7 8 5 7 3 11l2 1v0l-2 1 2 4 2-1 2 1 1 2h4l1-2 2-1 2 1 2-4z',
  bot: 'M7 9h10a2 2 0 0 1 2 2v6a2 2 0 0 1-2 2H7a2 2 0 0 1-2-2v-6a2 2 0 0 1 2-2zm5-5v5M9 14h.01M15 14h.01M3 13v2M21 13v2',
  check: 'M5 12l4 4 10-10',
  x: 'M6 6l12 12M18 6L6 18',
  clock: 'M12 21a9 9 0 1 0 0-18 9 9 0 0 0 0 18zm0-13v5l3 2',
  inbox: 'M3 13l3-8h12l3 8v6H3zm0 0h5l1 3h6l1-3h5',
  list: 'M8 6h13M8 12h13M8 18h13M3 6h.01M3 12h.01M3 18h.01',
  rocket: 'M5 15c-1 1-2 4-2 6 2 0 5-1 6-2m-4-4l4 4m-4-4c1-4 5-11 14-12-1 9-8 13-12 14m4-9a1 1 0 1 0 0-2 1 1 0 0 0 0 2',
  plug: 'M9 3v5m6-5v5M6 8h12v3a6 6 0 0 1-12 0zm6 9v4',
  sliders: 'M4 6h10m4 0h2M4 12h4m4 0h8M4 18h12m4 0h0M14 4v4M8 10v4M16 16v4',
  sparkle: 'M12 3l2 6 6 2-6 2-2 6-2-6-6-2 6-2z',
  eye: 'M2 12s4-7 10-7 10 7 10 7-4 7-10 7S2 12 2 12zm10 3a3 3 0 1 0 0-6 3 3 0 0 0 0 6z',
  undo: 'M9 14L4 9l5-5M4 9h11a5 5 0 0 1 0 10h-3',
  external: 'M14 4h6v6M20 4l-9 9M18 14v5a1 1 0 0 1-1 1H5a1 1 0 0 1-1-1V7a1 1 0 0 1 1-1h5',
  download: 'M12 4v11M7 11l5 5 5-5M5 20h14',
  refresh: 'M20 11a8 8 0 1 0-2 6M20 5v6h-6',
  copy: 'M9 9h10v10H9zM5 15V5h10',
  pause: 'M8 6v12M9 6v12M15 6v12M16 6v12',
  play: 'M8 5l11 7-11 7z',
  gate: 'M4 21V9l8-5 8 5v12M4 13h16M9 21v-8M15 21v-8',
  link: 'M10 14a4 4 0 0 0 6 0l3-3a4 4 0 0 0-6-6l-1 1M14 10a4 4 0 0 0-6 0l-3 3a4 4 0 0 0 6 6l1-1',
  target: 'M12 21a9 9 0 1 0 0-18 9 9 0 0 0 0 18zm0-5a4 4 0 1 0 0-8 4 4 0 0 0 0 8zm0-4h.01',
  ban: 'M12 21a9 9 0 1 0 0-18 9 9 0 0 0 0 18zM6 6l12 12',
};

export function Icon({ name, size = 16, color = 'currentColor', strokeWidth = 2, style }) {
  return (
    <svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke={color} strokeWidth={strokeWidth} strokeLinecap="round" strokeLinejoin="round" style={{ flex: 'none', ...style }} aria-hidden="true">
      <path d={PATHS[name] || PATHS.sparkle} />
    </svg>
  );
}

export function Logo({ size = 40 }) {
  return (
    <svg className="cs-logo" width={size} height={size} viewBox="0 0 64 64" aria-label="Countersign">
      <defs>
        <linearGradient id="cslg" x1="0" y1="0" x2="1" y2="1">
          <stop offset="0" stopColor="#7F6FE0" />
          <stop offset="1" stopColor="#3A2A8C" />
        </linearGradient>
      </defs>
      <rect x="2" y="2" width="60" height="60" rx="14" fill="url(#cslg)" />
      <path d="M15 42c5-1 7-6 10-6s3 5 6 5 4-9 8-9" fill="none" stroke="#fff" strokeWidth="3.2" strokeLinecap="round" strokeLinejoin="round" opacity=".55" />
      <path d="M19 47c4-1 6-5 9-5s3 4 6 4 5-8 9-8" fill="none" stroke="#fff" strokeWidth="3.2" strokeLinecap="round" strokeLinejoin="round" />
      <path d="M40 16l8 8-15 15-9 2 2-9z" fill="#fff" />
      <path d="M43.5 19.5l4 4" stroke="#3A2A8C" strokeWidth="2" strokeLinecap="round" />
    </svg>
  );
}

// ---------- primitives ----------

export function Button({ children, appearance = '', small, icon, loading, disabled, ...rest }) {
  return (
    <button className={`cs-btn ${appearance} ${small ? 'small' : ''}`} disabled={Boolean(loading || disabled)} aria-busy={loading || undefined} {...rest}>
      {loading ? <span className="cs-spinner small" /> : icon ? <Icon name={icon} size={small ? 14 : 16} /> : null}
      {children}
    </button>
  );
}

// Makes a chip behave like the control it looks like: click it, or press Enter or Space.
export function pressable(fn) {
  return {
    tabIndex: 0,
    onClick: fn,
    onKeyDown: (e) => {
      if (e.key !== 'Enter' && e.key !== ' ') return;
      e.preventDefault();
      fn(e);
    },
  };
}

// One choice out of a few, as chips. `options` are [value, label, help]. Arrow keys move the choice, as in any radio group.
export function Choice({ label, options, value, onChange, disabled = false }) {
  const onKeyDown = (e) => {
    const step = { ArrowRight: 1, ArrowDown: 1, ArrowLeft: -1, ArrowUp: -1 }[e.key];
    if (disabled || !step) return;
    e.preventDefault();
    const next = (options.findIndex(([v]) => v === value) + step + options.length) % options.length;
    onChange(options[next][0]);
    e.currentTarget.children[next].focus();
  };
  return (
    <div className="cs-checks" role="radiogroup" aria-label={label} onKeyDown={onKeyDown}>
      {options.map(([v, text, help]) => (
        <span
          key={v}
          className={`cs-check ${value === v ? 'on' : ''} ${help ? 'tall' : ''}`}
          role="radio"
          aria-checked={value === v}
          aria-disabled={disabled || undefined}
          {...pressable(() => !disabled && onChange(v))}
          tabIndex={value === v ? 0 : -1}
        >
          {help ? <b>{text}</b> : text}
          {help ? <span className="cs-faint">{help}</span> : null}
        </span>
      ))}
    </div>
  );
}

export function Lozenge({ tone = '', children, icon }) {
  return (
    <span className={`cs-loz ${tone}`}>
      {icon ? <Icon name={icon} size={12} strokeWidth={2.4} /> : null}
      {children}
    </span>
  );
}

export function VerdictLozenge({ verdict }) {
  const v = VERDICTS[verdict] || VERDICTS.system;
  return (
    <Lozenge tone={v.tone} icon={v.icon}>
      {v.label}
    </Lozenge>
  );
}

export function Avatar({ name, src, kind, size = 28, small }) {
  const isAgent = ['automation', 'app', 'service', 'delegate', 'assistant', 'agent', 'countersign'].includes(kind);
  const style = { background: isAgent ? '#44546F' : colorFor(name), width: small ? 20 : size, height: small ? 20 : size };
  if (src && !isAgent) {
    return (
      <span className={`cs-avatar ${small ? 'small' : ''}`} style={style}>
        <img src={src} alt="" />
      </span>
    );
  }
  return (
    <span className={`cs-avatar ${isAgent ? 'square' : ''} ${small ? 'small' : ''}`} style={style} title={name}>
      {isAgent ? <Icon name="bot" size={small ? 12 : 16} color="#fff" /> : initials(name)}
    </span>
  );
}

export function ActorTag({ actor }) {
  if (!actor) return null;
  const label = KIND_LABEL[actor.kind] || 'Agent';
  if (actor.type === 'human' && !actor.via) return null;
  return <span className="cs-tag">{actor.via && actor.type === 'human' ? actor.via : label}</span>;
}

export function Spinner({ label = 'Loading' }) {
  return (
    <div className="cs-loading">
      <span className="cs-spinner" />
      <span>{label}…</span>
    </div>
  );
}

export function Empty({ title, children, action, art = 'pen' }) {
  return (
    <div className="cs-empty">
      <EmptyArt kind={art} />
      <h4>{title}</h4>
      <div>{children}</div>
      {action ? <div className="cs-mt">{action}</div> : null}
    </div>
  );
}

function EmptyArt({ kind }) {
  return (
    <svg className="art" viewBox="0 0 72 72" aria-hidden="true">
      <circle cx="36" cy="36" r="34" fill="var(--cs-purple-bg)" />
      <path d="M20 48c4-1 6-6 9-6s3 5 6 5 4-9 8-9" fill="none" stroke="var(--cs-purple-bold)" strokeWidth="3" strokeLinecap="round" />
      {kind === 'pen' ? <path d="M43 20l8 8-13 13-8 2 2-8z" fill="var(--cs-purple-bold)" /> : null}
      {kind === 'check' ? <path d="M40 22l6 6 10-12" fill="none" stroke="var(--cs-ok-icon)" strokeWidth="4" strokeLinecap="round" /> : null}
      {kind === 'inbox' ? <path d="M38 16h16v14H38z" fill="none" stroke="var(--cs-purple-bold)" strokeWidth="3" /> : null}
    </svg>
  );
}

export function ErrorBanner({ error, onRetry }) {
  if (!error) return null;
  return (
    <div className="cs-banner bad">
      <Icon name="alert" />
      <div className="text">{String(error.message || error)}</div>
      {onRetry ? (
        <Button small onClick={onRetry} icon="refresh">
          Retry
        </Button>
      ) : null}
    </div>
  );
}

export function Card({ children, className = '', ...rest }) {
  return (
    <div className={`cs-card ${className}`} {...rest}>
      {children}
    </div>
  );
}

export function Kpi({ label, value, hint, tone }) {
  return (
    <Card className={`cs-kpi ${tone || ''}`}>
      <div className="label">{label}</div>
      <div className="value">{value}</div>
      {hint ? <div className="hint">{hint}</div> : null}
    </Card>
  );
}

// No value means no agent changes: there is nothing to trace, so it shows no percentage and no color.
export function Ring({ value = null, size = 96, label = 'traced' }) {
  const r = size / 2 - 8;
  const c = 2 * Math.PI * r;
  const none = value === null;
  const v = Math.max(0, Math.min(100, value || 0));
  const color = v >= 90 ? 'var(--cs-ok-icon)' : v >= 60 ? 'var(--cs-warn-icon)' : 'var(--cs-bad-icon)';
  return (
    <svg width={size} height={size} viewBox={`0 0 ${size} ${size}`} role="img" aria-label={none ? 'No agent changes yet' : `${v}% ${label}`}>
      <circle cx={size / 2} cy={size / 2} r={r} fill="none" stroke="var(--cs-neutral-hover)" strokeWidth="10" />
      {none ? null : (
        <circle
          cx={size / 2}
          cy={size / 2}
          r={r}
          fill="none"
          stroke={color}
          strokeWidth="10"
          strokeDasharray={`${(v / 100) * c} ${c}`}
          strokeLinecap="round"
          transform={`rotate(-90 ${size / 2} ${size / 2})`}
        />
      )}
      <text x="50%" y="48%" textAnchor="middle" fontSize={size / 4.2} fontWeight="700" fill="var(--cs-ink)">
        {none ? 0 : `${v}%`}
      </text>
      <text x="50%" y="66%" textAnchor="middle" fontSize={size / 10} fill="var(--cs-subtle)">
        {none ? 'by agents' : label}
      </text>
    </svg>
  );
}

// Stacked daily bars: people / authorized agent / unauthorized agent.
export function Bars({ series = [] }) {
  const w = 640;
  const h = 150;
  const pad = 22;
  const max = Math.max(1, ...series.map((d) => d.human + d.authorized + d.unauthorized));
  const bw = (w - pad * 2) / Math.max(1, series.length);
  return (
    <div>
      <svg className="cs-chart" viewBox={`0 0 ${w} ${h + 20}`} preserveAspectRatio="none" role="img" aria-label="Changes per day">
        {[0.25, 0.5, 0.75, 1].map((t) => (
          <line key={t} x1={pad} x2={w - pad} y1={h - (h - 10) * t} y2={h - (h - 10) * t} stroke="var(--cs-border)" strokeDasharray="3 4" />
        ))}
        {series.map((d, i) => {
          const x = pad + i * bw + bw * 0.18;
          const bwi = bw * 0.64;
          const scale = (v) => ((h - 10) * v) / max;
          const parts = [
            { v: d.human, c: 'var(--ds-chart-neutral, #8590A2)' },
            { v: d.authorized, c: 'var(--cs-ok-icon)' },
            { v: d.unauthorized, c: 'var(--cs-bad-icon)' },
          ];
          let y = h;
          return (
            <g key={d.day}>
              {parts.map((p, j) => {
                if (!p.v) return null;
                const hh = Math.max(2, scale(p.v));
                y -= hh;
                return <rect key={j} x={x} y={y} width={bwi} height={hh} rx="2" fill={p.c} />;
              })}
              {i % Math.ceil(series.length / 7) === 0 ? (
                <text x={x + bwi / 2} y={h + 15} textAnchor="middle" fontSize="11" fill="var(--cs-subtlest)">
                  {d.day.slice(5)}
                </text>
              ) : null}
            </g>
          );
        })}
      </svg>
      <div className="cs-legend">
        <span>
          <i style={{ background: 'var(--ds-chart-neutral, #8590A2)' }} />
          People
        </span>
        <span>
          <i style={{ background: 'var(--cs-ok-icon)' }} />
          Agents, authorized
        </span>
        <span>
          <i style={{ background: 'var(--cs-bad-icon)' }} />
          Agents, no authorization
        </span>
      </div>
    </div>
  );
}

export function TrustBar({ authorized, unauthorized }) {
  const total = authorized + unauthorized || 1;
  return (
    <div className="cs-bar-track" title={`${authorized} authorized, ${unauthorized} not`}>
      <span style={{ width: `${(authorized / total) * 100}%`, background: 'var(--cs-ok-icon)' }} />
      <span style={{ width: `${(unauthorized / total) * 100}%`, background: 'var(--cs-bad-icon)' }} />
    </div>
  );
}

export function Tabs({ tabs, value, onChange }) {
  return (
    <div className="cs-tabs" role="tablist">
      {tabs.map((t) => (
        <button key={t.id} role="tab" className="cs-tab" aria-selected={value === t.id} onClick={() => onChange(t.id)}>
          {t.icon ? <Icon name={t.icon} size={16} /> : null}
          {t.label}
          {t.count ? <span className={`cs-count ${t.tone || ''}`}>{t.count}</span> : null}
        </button>
      ))}
    </div>
  );
}

export function Dialog({ title, icon, children, footer, onClose, width }) {
  const box = useRef(null);
  useEffect(() => {
    const onKey = (e) => {
      if (e.key === 'Escape') onClose?.();
      if (e.key !== 'Tab' || !box.current) return;
      const stops = [...box.current.querySelectorAll('button:not(:disabled), input, select, textarea, a[href], [tabindex="0"]')];
      const edge = e.shiftKey ? stops[0] : stops[stops.length - 1];
      if (document.activeElement !== edge && document.activeElement !== box.current) return;
      e.preventDefault();
      (e.shiftKey ? stops[stops.length - 1] : stops[0])?.focus();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [onClose]);
  // Keyboard focus moves into the dialog, and back to where it was afterwards.
  useEffect(() => {
    const before = document.activeElement;
    box.current?.focus();
    return () => before?.focus?.();
  }, []);
  return (
    <div className="cs-backdrop" onMouseDown={(e) => e.target === e.currentTarget && onClose?.()}>
      <div className="cs-dialog" ref={box} tabIndex={-1} role="dialog" aria-modal="true" aria-label={title} style={width ? { maxWidth: width } : null}>
        <header>
          {icon ? <Icon name={icon} size={22} color="var(--cs-ink-purple)" /> : null}
          <h3>{title}</h3>
          <span className="cs-spacer" />
          <Button appearance="subtle" small icon="x" onClick={onClose} aria-label="Close" />
        </header>
        <div className="content">{children}</div>
        {footer ? <footer>{footer}</footer> : null}
      </div>
    </div>
  );
}

// ---------- toasts ----------

const ToastCtx = createContext(() => {});

export function ToastProvider({ children }) {
  const [toast, setToast] = useState(null);
  const timer = useRef(null);
  const show = useCallback((message, tone = '') => {
    clearTimeout(timer.current);
    setToast({ message, tone });
    timer.current = setTimeout(() => setToast(null), 4200);
  }, []);
  return (
    <ToastCtx.Provider value={show}>
      {children}
      {toast ? (
        <div className={`cs-toast ${toast.tone}`} role="status">
          {toast.message}
        </div>
      ) : null}
    </ToastCtx.Provider>
  );
}

export function useToast() {
  return useContext(ToastCtx);
}

// ---------- data hook ----------

// The first dependency says whose data this is (a project or a work item). Anything after it only asks for a
// refresh, which keeps the old data on screen. Another project's data is never shown while the new one loads.
export function useResource(loader, deps = []) {
  const id = deps[0];
  const [state, setState] = useState({ id, loading: true, data: null, error: null });
  const counter = useRef(0);
  const load = useCallback(async () => {
    const n = ++counter.current;
    setState((s) => ({ id, loading: true, data: s.id === id ? s.data : null, error: null }));
    try {
      const data = await loader();
      if (n === counter.current) setState({ id, loading: false, data, error: null });
    } catch (error) {
      if (n === counter.current) setState({ id, loading: false, data: null, error });
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, deps);
  useEffect(() => {
    load();
  }, [load]);
  return state.id === id ? { ...state, reload: load } : { loading: true, data: null, error: null, reload: load };
}

export function CopyButton({ text, label = 'Copy' }) {
  const toast = useToast();
  return (
    <Button
      small
      icon="copy"
      onClick={async () => {
        try {
          await navigator.clipboard.writeText(text);
          toast('Copied');
        } catch {
          toast('Select the text and copy it', 'bad');
        }
      }}
    >
      {label}
    </Button>
  );
}
