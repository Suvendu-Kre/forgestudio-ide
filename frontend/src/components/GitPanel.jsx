import { useState, useCallback, useEffect, useRef } from 'react';
import './GitPanel.css';

const GIT_API = '/api/ide/git';

export default function GitPanel({ gitStatus, onRefresh, onFileOpen, onFilesChanged }) {
  const [commitMsg, setCommitMsg] = useState('');
  const [loading, setLoading] = useState('');
  const [error, setError] = useState(null);
  const [success, setSuccess] = useState(null);
  const [branches, setBranches] = useState([]);
  const [showBranches, setShowBranches] = useState(false);
  const [newBranch, setNewBranch] = useState('');
  const [commits, setCommits] = useState([]);
  const [showHistory, setShowHistory] = useState(false);
  const [cloneUrl, setCloneUrl] = useState('');
  const [showClone, setShowClone] = useState(false);

  const isRepo = gitStatus?.is_repo;

  // Auto-clear messages
  useEffect(() => {
    if (success) {
      const t = setTimeout(() => setSuccess(null), 3000);
      return () => clearTimeout(t);
    }
  }, [success]);
  useEffect(() => {
    if (error) {
      const t = setTimeout(() => setError(null), 5000);
      return () => clearTimeout(t);
    }
  }, [error]);

  // ── API Helpers ─────────────────────────────────────────────────────
  const gitAction = useCallback(async (endpoint, method = 'POST', body = null) => {
    try {
      const res = await fetch(`${GIT_API}${endpoint}`, {
        method,
        headers: body ? { 'Content-Type': 'application/json' } : {},
        body: body ? JSON.stringify(body) : null,
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.detail || 'Git operation failed');
      return data;
    } catch (err) {
      throw err;
    }
  }, []);

  // ── Git Operations ──────────────────────────────────────────────────
  const handleStage = useCallback(async (files) => {
    setLoading('stage');
    try {
      await gitAction('/add', 'POST', { files });
      setSuccess('Files staged');
      onRefresh();
    } catch (e) { setError(e.message); }
    setLoading('');
  }, [gitAction, onRefresh]);

  const handleUnstage = useCallback(async (files) => {
    setLoading('unstage');
    try {
      await gitAction('/unstage', 'POST', { files });
      setSuccess('Files unstaged');
      onRefresh();
    } catch (e) { setError(e.message); }
    setLoading('');
  }, [gitAction, onRefresh]);

  const handleDiscard = useCallback(async (files) => {
    if (!window.confirm(`Discard changes to ${files.length} file(s)?`)) return;
    setLoading('discard');
    try {
      await gitAction('/discard', 'POST', { files });
      setSuccess('Changes discarded');
      onFilesChanged();
    } catch (e) { setError(e.message); }
    setLoading('');
  }, [gitAction, onFilesChanged]);

  const handleCommit = useCallback(async () => {
    if (!commitMsg.trim()) return;
    setLoading('commit');
    try {
      await gitAction('/commit', 'POST', { message: commitMsg.trim() });
      setSuccess('Changes committed');
      setCommitMsg('');
      onRefresh();
    } catch (e) { setError(e.message); }
    setLoading('');
  }, [commitMsg, gitAction, onRefresh]);

  const handleCommitAndPush = useCallback(async () => {
    if (!commitMsg.trim()) return;
    setLoading('commit-push');
    try {
      await gitAction('/commit', 'POST', { message: commitMsg.trim() });
      await gitAction('/push', 'POST', {});
      setSuccess('Committed and pushed');
      setCommitMsg('');
      onRefresh();
    } catch (e) { setError(e.message); }
    setLoading('');
  }, [commitMsg, gitAction, onRefresh]);

  const handlePush = useCallback(async () => {
    setLoading('push');
    try {
      await gitAction('/push', 'POST', {});
      setSuccess('Pushed to remote');
      onRefresh();
    } catch (e) { setError(e.message); }
    setLoading('');
  }, [gitAction, onRefresh]);

  const handlePull = useCallback(async () => {
    setLoading('pull');
    try {
      await gitAction('/pull', 'POST', {});
      setSuccess('Pulled from remote');
      onFilesChanged();
    } catch (e) { setError(e.message); }
    setLoading('');
  }, [gitAction, onFilesChanged]);

  const handleFetch = useCallback(async () => {
    setLoading('fetch');
    try {
      await gitAction('/fetch', 'POST');
      setSuccess('Fetched from remote');
      onRefresh();
    } catch (e) { setError(e.message); }
    setLoading('');
  }, [gitAction, onRefresh]);

  const handleStageAll = useCallback(() => handleStage([]), [handleStage]);

  // ── Init / Clone ────────────────────────────────────────────────────
  const handleInit = useCallback(async () => {
    setLoading('init');
    try {
      await gitAction('/init', 'POST');
      setSuccess('Repository initialized');
      onRefresh();
    } catch (e) { setError(e.message); }
    setLoading('');
  }, [gitAction, onRefresh]);

  const handleClone = useCallback(async () => {
    if (!cloneUrl.trim()) return;
    setLoading('clone');
    try {
      await gitAction('/clone', 'POST', { url: cloneUrl.trim() });
      setSuccess('Repository cloned');
      setCloneUrl('');
      setShowClone(false);
      onFilesChanged();
    } catch (e) { setError(e.message); }
    setLoading('');
  }, [cloneUrl, gitAction, onFilesChanged]);

  // ── Branches ────────────────────────────────────────────────────────
  const fetchBranches = useCallback(async () => {
    try {
      const data = await gitAction('/branches', 'GET');
      setBranches(data.branches || []);
    } catch { }
  }, [gitAction]);

  const handleCheckout = useCallback(async (branch) => {
    setLoading('checkout');
    try {
      await gitAction('/checkout', 'POST', { branch, create: false });
      setSuccess(`Switched to ${branch}`);
      setShowBranches(false);
      onFilesChanged();
    } catch (e) { setError(e.message); }
    setLoading('');
  }, [gitAction, onFilesChanged]);

  const handleCreateBranch = useCallback(async () => {
    if (!newBranch.trim()) return;
    setLoading('create-branch');
    try {
      await gitAction('/checkout', 'POST', { branch: newBranch.trim(), create: true });
      setSuccess(`Created branch ${newBranch.trim()}`);
      setNewBranch('');
      onRefresh();
    } catch (e) { setError(e.message); }
    setLoading('');
  }, [newBranch, gitAction, onRefresh]);

  // ── Commit History ──────────────────────────────────────────────────
  const fetchHistory = useCallback(async () => {
    try {
      const data = await gitAction('/log?limit=30', 'GET');
      setCommits(data.commits || []);
    } catch { }
  }, [gitAction]);

  useEffect(() => {
    if (showHistory) fetchHistory();
  }, [showHistory, fetchHistory]);

  useEffect(() => {
    if (showBranches) fetchBranches();
  }, [showBranches, fetchBranches]);

  // ── Not a Repo ──────────────────────────────────────────────────────
  if (!isRepo) {
    return (
      <div className="gp-container">
        <div className="gp-header">
          <span className="gp-header__title">SOURCE CONTROL</span>
        </div>
        <div className="gp-setup">
          <p className="gp-setup__text">No git repository found in workspace.</p>
          <button className="gp-btn gp-btn--primary" onClick={handleInit} disabled={!!loading}>
            {loading === 'init' ? 'Initializing...' : 'Initialize Repository'}
          </button>
          <div className="gp-divider" />
          <button className="gp-btn gp-btn--secondary" onClick={() => setShowClone(!showClone)}>
            Clone Repository
          </button>
          {showClone && (
            <div className="gp-clone-form">
              <input
                className="gp-input"
                value={cloneUrl}
                onChange={(e) => setCloneUrl(e.target.value)}
                placeholder="https://github.com/user/repo.git"
                onKeyDown={(e) => e.key === 'Enter' && handleClone()}
              />
              <button className="gp-btn gp-btn--primary" onClick={handleClone} disabled={!!loading}>
                {loading === 'clone' ? 'Cloning...' : 'Clone'}
              </button>
            </div>
          )}
        </div>
      </div>
    );
  }

  const staged = gitStatus?.staged || [];
  const unstaged = gitStatus?.unstaged || [];
  const untracked = gitStatus?.untracked || [];

  return (
    <div className="gp-container">
      {/* Header */}
      <div className="gp-header">
        <span className="gp-header__title">SOURCE CONTROL</span>
        <div className="gp-header__actions">
          <button className="gp-header__btn" onClick={onRefresh} title="Refresh">↻</button>
        </div>
      </div>

      {/* Status Messages */}
      {success && <div className="gp-msg gp-msg--success">{success}</div>}
      {error && <div className="gp-msg gp-msg--error">{error}</div>}

      {/* Branch & Remote Actions */}
      <div className="gp-branch-bar">
        <button className="gp-branch-btn" onClick={() => setShowBranches(!showBranches)} title="Switch Branch">
          <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2">
            <circle cx="12" cy="18" r="2" /><circle cx="12" cy="6" r="2" /><circle cx="18" cy="12" r="2" />
            <path d="M12 8v8M14 6h2c1.1 0 2 .9 2 2v2" />
          </svg>
          <span>{gitStatus?.branch || 'main'}</span>
        </button>
        <div className="gp-remote-actions">
          {gitStatus?.ahead > 0 && <span className="gp-sync-badge" title="Commits ahead">↑{gitStatus.ahead}</span>}
          {gitStatus?.behind > 0 && <span className="gp-sync-badge" title="Commits behind">↓{gitStatus.behind}</span>}
          <button className="gp-icon-btn" onClick={handleFetch} disabled={!!loading} title="Fetch">⟳</button>
          <button className="gp-icon-btn" onClick={handlePull} disabled={!!loading} title="Pull">↓</button>
          <button className="gp-icon-btn" onClick={handlePush} disabled={!!loading} title="Push">↑</button>
        </div>
      </div>

      {/* Branch Dropdown */}
      {showBranches && (
        <div className="gp-branch-dropdown">
          <div className="gp-branch-dropdown__new">
            <input
              className="gp-input gp-input--sm"
              value={newBranch}
              onChange={(e) => setNewBranch(e.target.value)}
              placeholder="New branch name..."
              onKeyDown={(e) => e.key === 'Enter' && handleCreateBranch()}
            />
            <button className="gp-btn gp-btn--sm" onClick={handleCreateBranch} disabled={!!loading}>+</button>
          </div>
          {branches.filter(b => !b.is_remote).map(b => (
            <button
              key={b.name}
              className={`gp-branch-item ${b.is_current ? 'gp-branch-item--current' : ''}`}
              onClick={() => !b.is_current && handleCheckout(b.name)}
            >
              {b.is_current && '✓ '}{b.name}
              {b.tracking && <span className="gp-branch-item__tracking">{b.tracking}</span>}
            </button>
          ))}
        </div>
      )}

      <div className="gp-scrollable">
        {/* Commit Message */}
        <div className="gp-commit-section">
          <textarea
            className="gp-commit-input"
            value={commitMsg}
            onChange={(e) => setCommitMsg(e.target.value)}
            placeholder="Commit message..."
            rows={2}
            onKeyDown={(e) => {
              if (e.key === 'Enter' && (e.ctrlKey || e.metaKey)) {
                e.preventDefault();
                handleCommit();
              }
            }}
          />
          <div className="gp-commit-actions">
            <button
              className="gp-btn gp-btn--primary gp-btn--full"
              onClick={handleCommit}
              disabled={!commitMsg.trim() || staged.length === 0 || !!loading}
            >
              {loading === 'commit' ? '...' : '✓ Commit'}
            </button>
            <button
              className="gp-btn gp-btn--secondary gp-btn--sm"
              onClick={handleCommitAndPush}
              disabled={!commitMsg.trim() || staged.length === 0 || !!loading}
              title="Commit & Push"
            >
              {loading === 'commit-push' ? '...' : '↑'}
            </button>
          </div>
        </div>

        {/* Staged Changes */}
        {staged.length > 0 && (
          <div className="gp-section">
            <div className="gp-section__header">
              <span>Staged Changes</span>
              <span className="gp-count">{staged.length}</span>
              <button className="gp-section__btn" onClick={() => handleUnstage(staged.map(f => f.path))} title="Unstage All">−</button>
            </div>
            {staged.map(file => (
              <div key={file.path} className="gp-file">
                <span className="gp-file__name" onClick={() => onFileOpen(file.path)} title={file.path}>
                  {file.path.split('/').pop()}
                </span>
                <span className={`gp-file__badge gp-file__badge--${file.status === 'A' ? 'added' : file.status === 'D' ? 'deleted' : 'modified'}`}>
                  {file.status}
                </span>
                <button className="gp-file__action" onClick={() => handleUnstage([file.path])} title="Unstage">−</button>
              </div>
            ))}
          </div>
        )}

        {/* Unstaged Changes */}
        {(unstaged.length > 0 || untracked.length > 0) && (
          <div className="gp-section">
            <div className="gp-section__header">
              <span>Changes</span>
              <span className="gp-count">{unstaged.length + untracked.length}</span>
              <button className="gp-section__btn" onClick={handleStageAll} title="Stage All">+</button>
            </div>
            {unstaged.map(file => (
              <div key={`u-${file.path}`} className="gp-file">
                <span className="gp-file__name" onClick={() => onFileOpen(file.path)} title={file.path}>
                  {file.path.split('/').pop()}
                </span>
                <span className={`gp-file__badge gp-file__badge--${file.status === 'D' ? 'deleted' : 'modified'}`}>
                  {file.status}
                </span>
                <button className="gp-file__action" onClick={() => handleDiscard([file.path])} title="Discard">↩</button>
                <button className="gp-file__action" onClick={() => handleStage([file.path])} title="Stage">+</button>
              </div>
            ))}
            {untracked.map(file => (
              <div key={`t-${file.path}`} className="gp-file">
                <span className="gp-file__name" onClick={() => onFileOpen(file.path)} title={file.path}>
                  {file.path.split('/').pop()}
                </span>
                <span className="gp-file__badge gp-file__badge--untracked">U</span>
                <button className="gp-file__action" onClick={() => handleStage([file.path])} title="Stage">+</button>
              </div>
            ))}
          </div>
        )}

        {staged.length === 0 && unstaged.length === 0 && untracked.length === 0 && (
          <div className="gp-empty">
            <span>No changes detected</span>
          </div>
        )}

        {/* Commit History Toggle */}
        <div className="gp-section">
          <div className="gp-section__header gp-section__header--clickable" onClick={() => setShowHistory(!showHistory)}>
            <span>{showHistory ? '▾' : '▸'} Commit History</span>
          </div>
          {showHistory && (
            <div className="gp-history">
              {commits.map(c => (
                <div key={c.hash} className="gp-commit-item" title={`${c.author}\n${c.date}\n${c.hash}`}>
                  <div className="gp-commit-item__msg">{c.message}</div>
                  <div className="gp-commit-item__meta">
                    <span>{c.short_hash}</span>
                    <span>{c.author}</span>
                    <span>{new Date(c.date).toLocaleDateString()}</span>
                  </div>
                </div>
              ))}
              {commits.length === 0 && <div className="gp-empty gp-empty--sm">No commits yet</div>}
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
