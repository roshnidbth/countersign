import React, { useEffect, useState } from 'react';
import { createRoot } from 'react-dom/client';
import { view } from '@forge/bridge';
import { call } from './api.js';
import { ToastProvider, Spinner, ErrorBanner } from './ui.jsx';
import { IssueGlance, IssueChain } from './IssueView.jsx';
import { Console } from './Console.jsx';
import { GrantModal } from './components.jsx';
import './styles.css';

function App() {
  const [ctx, setCtx] = useState(null);
  const [boot, setBoot] = useState(null);
  const [error, setError] = useState(null);

  useEffect(() => {
    view.theme.enable().catch(() => {});
    view
      .getContext()
      .then(setCtx)
      .catch((err) => setError(err));
  }, []);

  const ext = ctx?.extension || {};
  const modal = ext.modal || null;
  const type = ext.type || '';
  const needsBoot = ctx && !modal && ['jira:projectPage', 'jira:globalPage', 'jira:adminPage'].includes(type);

  useEffect(() => {
    if (!needsBoot) return;
    call('bootstrap')
      .then(setBoot)
      .catch((err) => setError(err));
  }, [needsBoot]);

  if (error) return <div className="cs-page"><ErrorBanner error={error} /></div>;
  if (!ctx) return <Spinner label="Starting Countersign" />;

  if (modal?.view === 'chain') return <IssueChain issueKey={modal.issueKey} inModal />;
  if (modal?.view === 'grant') return <GrantModal projectKey={modal.projectKey} issueKey={modal.issueKey} />;
  if (type === 'jira:issueContext') return <IssueGlance issueKey={ext.issue?.key} />;
  if (type === 'jira:issuePanel') return <IssueChain issueKey={ext.issue?.key} />;

  if (!boot) return <Spinner label="Loading Countersign" />;
  if (type === 'jira:projectPage') return <Console boot={boot} initialProject={ext.project?.key} />;
  if (type === 'jira:adminPage') return <Console boot={boot} adminMode />;
  return <Console boot={boot} />;
}

createRoot(document.getElementById('root')).render(
  <ToastProvider>
    <App />
  </ToastProvider>,
);
