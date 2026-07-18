import { useState, useEffect, useCallback, useRef } from 'react';
import FileExplorer from './FileExplorer';
import EditorPanel from './EditorPanel';
import CopilotPanel from './CopilotPanel';
import TerminalPanel from './TerminalPanel';
import GitPanel from './GitPanel';
import FolderPickerModal from './FolderPickerModal';
import QuickOpenPalette from './QuickOpenPalette';
import localFs from '../services/localFs';
import './IDEPage.css';

const API = '/api/ide';

/* ── Clamp helper ─────────────────────────────────────────────────── */
const clamp = (v, min, max) => Math.min(Math.max(v, min), max);

/* ── Resize Handle (Sash) component ───────────────────────────────── */
function Sash({ direction, onDrag }) {
  const dragging = useRef(false);
  const startPos = useRef(0);

  const onMouseDown = useCallback((e) => {
    e.preventDefault();
    dragging.current = true;
    startPos.current = direction === 'v' ? e.clientX : e.clientY;

    const cls = direction === 'v' ? 'ide-page--resizing ide-page--resizing-v' : 'ide-page--resizing ide-page--resizing-h';
    document.querySelector('.ide-page')?.classList.add(...cls.split(' '));
    e.currentTarget.classList.add('ide-sash--active');
    const sashEl = e.currentTarget;

    const onMouseMove = (ev) => {
      if (!dragging.current) return;
      const curr = direction === 'v' ? ev.clientX : ev.clientY;
      const delta = curr - startPos.current;
      startPos.current = curr;
      onDrag(delta);
    };

    const onMouseUp = () => {
      dragging.current = false;
      document.querySelector('.ide-page')?.classList.remove('ide-page--resizing', 'ide-page--resizing-v', 'ide-page--resizing-h');
      sashEl.classList.remove('ide-sash--active');
      window.removeEventListener('mousemove', onMouseMove);
      window.removeEventListener('mouseup', onMouseUp);
    };

    window.addEventListener('mousemove', onMouseMove);
    window.addEventListener('mouseup', onMouseUp);
  }, [direction, onDrag]);

  return (
    <div
      className={`ide-sash ide-sash--${direction}`}
      onMouseDown={onMouseDown}
    />
  );
}

export default function IDEPage({ onBack }) {
  const [files, setFiles] = useState([]);
  const [openTabs, setOpenTabs] = useState([]);
  const [activeTab, setActiveTab] = useState(null);
  const [tabContents, setTabContents] = useState({});
  const [modifiedTabs, setModifiedTabs] = useState(new Set());

  // Panel sizes (in pixels)
  const [leftWidth, setLeftWidth] = useState(260);
  const [rightWidth, setRightWidth] = useState(320);
  const [bottomHeight, setBottomHeight] = useState(200);

  // Panel visibility
  const [leftPanelType, setLeftPanelType] = useState('explorer');
  const [showLeft, setShowLeft] = useState(true);
  const [showRight, setShowRight] = useState(true);
  const [showBottom, setShowBottom] = useState(true);

  // Fullscreen
  const [fullscreenPanel, setFullscreenPanel] = useState(null);

  const [gitStatus, setGitStatus] = useState(null);
  const [statusBar, setStatusBar] = useState({ line: 1, col: 1, language: 'plaintext', encoding: 'UTF-8', branch: '' });
  const [fileChangedBar, setFileChangedBar] = useState({});
  const [workspacePath, setWorkspacePath] = useState('');
  const [showFolderPicker, setShowFolderPicker] = useState(false);
  const [showQuickOpen, setShowQuickOpen] = useState(false);

  // ── Filesystem mode: 'server' (pod FS via REST) or 'local' (user's
  // machine via the browser File System Access API). ────────────────────
  const [fsMode, setFsMode] = useState('server');
  const fsModeRef = useRef('server');
  const dirHandleRef = useRef(null);

  const wsRef = useRef(null);

  // ── File Tree ───────────────────────────────────────────────────────
  const fetchFiles = useCallback(async () => {
    if (fsModeRef.current === 'local') {
      const handle = dirHandleRef.current;
      if (!handle) { setFiles([]); return; }
      try {
        const tree = await localFs.buildTree(handle);
        setFiles(tree);
      } catch (err) {
        console.error('Failed to read local folder:', err);
      }
      return;
    }
    try {
      const res = await fetch(`${API}/files`);
      const data = await res.json();
      setFiles(data.tree || []);
    } catch (err) {
      console.error('Failed to fetch files:', err);
    }
  }, []);

  // ── Workspace ──────────────────────────────────────────────────────
  const fetchWorkspace = useCallback(async () => {
    try {
      const res = await fetch(`${API}/workspace`);
      const data = await res.json();
      setWorkspacePath(data.workspace || '');
    } catch {}
  }, []);

  // ── Git Status ──────────────────────────────────────────────────────
  const fetchGitStatus = useCallback(async () => {
    // Git runs server-side against the pod workspace; it cannot operate on
    // the user's local folder, so skip it entirely in local mode.
    if (fsModeRef.current === 'local') {
      setGitStatus(null);
      setStatusBar(prev => ({ ...prev, branch: '' }));
      return;
    }
    try {
      const res = await fetch(`${API}/git/status`);
      const data = await res.json();
      setGitStatus(data);
      setStatusBar(prev => ({ ...prev, branch: data.branch || '' }));
    } catch {
      setGitStatus(null);
    }
  }, []);

  // ── Reset all open editors/tabs (used when switching folders) ──────
  const resetWorkspaceState = useCallback(() => {
    setOpenTabs([]);
    setActiveTab(null);
    setTabContents({});
    setModifiedTabs(new Set());
    setFileChangedBar({});
  }, []);

  // ── Server-side workspace open (fallback / non-Chromium browsers) ──
  const openFolder = useCallback(async (path) => {
    if (!path?.trim()) return;
    try {
      const res = await fetch(`${API}/workspace`, {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ path: path.trim() }),
      });
      const data = await res.json();
      if (data.workspace) {
        fsModeRef.current = 'server';
        dirHandleRef.current = null;
        setFsMode('server');
        setWorkspacePath(data.workspace);
        resetWorkspaceState();
        fetchFiles();
        fetchGitStatus();
      }
    } catch (err) {
      console.error('Failed to set workspace:', err);
    }
  }, [fetchFiles, fetchGitStatus, resetWorkspaceState]);

  // ── Activate a locally-picked directory handle (local mode) ────────
  const activateLocalFolder = useCallback(async (handle) => {
    const granted = await localFs.verifyPermission(handle, true);
    if (!granted) {
      console.warn('Permission to access the local folder was not granted.');
      return;
    }
    dirHandleRef.current = handle;
    fsModeRef.current = 'local';
    setFsMode('local');
    setWorkspacePath(handle.name);
    setLeftPanelType('explorer');
    setGitStatus(null);
    setStatusBar(prev => ({ ...prev, branch: '' }));
    resetWorkspaceState();
    localFs.saveHandle(handle);
    fetchFiles();
  }, [fetchFiles, resetWorkspaceState]);

  // ── Open Folder button ─────────────────────────────────────────────
  // Opens the in-app folder picker, which browses the filesystem of the
  // machine where the IDE runs (via /api/ide/browse) and returns an
  // ABSOLUTE path. That path is used for full "server" mode, so the terminal
  // cd's into it, Git works, and the file tree loads — the reliable,
  // Cursor-like local experience with no hidden native dialogs.
  const handleOpenFolderShow = useCallback(() => {
    setShowFolderPicker(true);
  }, []);

  // Fallback for remote deployments: let the viewer edit a folder on their
  // own machine via the browser File System Access API (files only). Not
  // wired to a button by default; kept for programmatic use.
  const openLocalViaBrowser = useCallback(async () => {
    if (!localFs.isSupported()) { setShowFolderPicker(true); return; }
    try {
      const handle = await localFs.pickDirectory();
      if (!handle) return;
      await activateLocalFolder(handle);
    } catch (err) {
      console.error('Failed to open local folder:', err);
    }
  }, [activateLocalFolder]);

  const handleFolderPickerSelect = useCallback((path) => {
    openFolder(path);
  }, [openFolder]);

  // ── IDE WebSocket with auto-reconnect ────────────────────────────────
  const wsReconnectRef = useRef(0);
  const wsReconnectTimerRef = useRef(null);
  const wsUnmountedRef = useRef(false);

  useEffect(() => {
    wsUnmountedRef.current = false;

    function connectIdeWs() {
      if (wsUnmountedRef.current) return;

      const protocol = window.location.protocol === 'https:' ? 'wss:' : 'ws:';
      const ws = new WebSocket(`${protocol}//${window.location.host}/ws/ide`);
      wsRef.current = ws;

      ws.onopen = () => {
        wsReconnectRef.current = 0;
      };

      ws.onmessage = (event) => {
        // Server FS/git events are irrelevant when editing a local folder.
        if (fsModeRef.current === 'local') return;
        try {
          const data = JSON.parse(event.data);
          if (data.type === 'git_fs_changed' || data.type === 'git_clone_complete') {
            fetchFiles();
            fetchGitStatus();
            if (data.files?.length > 0) {
              const changed = {};
              data.files.forEach(f => { changed[f] = true; });
              setFileChangedBar(prev => ({ ...prev, ...changed }));
            }
          } else if (data.type === 'git_status_changed') {
            fetchGitStatus();
          } else if (data.type === 'file_changed' && data.path) {
            setFileChangedBar(prev => ({ ...prev, [data.path]: true }));
            // Refresh tree when files are created or deleted (e.g. by copilot)
            if (data.change_type === 'created' || data.change_type === 'deleted') {
              fetchFiles();
            }
          }
        } catch {}
      };

      ws.onerror = () => {
        // Handled by onclose
      };

      ws.onclose = () => {
        if (wsUnmountedRef.current) return;
        if (wsReconnectRef.current < 10) {
          const delay = Math.min(1000 * Math.pow(2, wsReconnectRef.current), 30000);
          wsReconnectRef.current += 1;
          wsReconnectTimerRef.current = setTimeout(connectIdeWs, delay);
        }
      };
    }

    connectIdeWs();

    return () => {
      wsUnmountedRef.current = true;
      if (wsReconnectTimerRef.current) clearTimeout(wsReconnectTimerRef.current);
      if (wsRef.current) wsRef.current.close();
    };
  }, [fetchFiles, fetchGitStatus]);

  // ── Initial load: try to restore a previously-opened local folder ──
  useEffect(() => {
    let cancelled = false;
    (async () => {
      if (localFs.isSupported()) {
        try {
          const handle = await localFs.loadHandle();
          // Only auto-restore if permission is already granted (no prompt
          // is allowed without a user gesture). Otherwise fall back to
          // server mode until the user clicks Open Folder.
          if (handle && (await handle.queryPermission({ mode: 'readwrite' })) === 'granted') {
            if (cancelled) return;
            dirHandleRef.current = handle;
            fsModeRef.current = 'local';
            setFsMode('local');
            setWorkspacePath(handle.name);
            fetchFiles();
            return;
          }
        } catch {
          // ignore and fall through to server mode
        }
      }
      if (cancelled) return;
      fetchFiles();
      fetchGitStatus();
      fetchWorkspace();
    })();
    return () => { cancelled = true; };
  }, [fetchFiles, fetchGitStatus, fetchWorkspace]);

  // ── Escape exits fullscreen ────────────────────────────────────────
  useEffect(() => {
    const h = (e) => { if (e.key === 'Escape' && fullscreenPanel) setFullscreenPanel(null); };
    window.addEventListener('keydown', h);
    return () => window.removeEventListener('keydown', h);
  }, [fullscreenPanel]);

  // ── Ctrl+P — Quick Open palette ────────────────────────────────────
  useEffect(() => {
    const h = (e) => {
      if ((e.ctrlKey || e.metaKey) && e.key === 'p') {
        e.preventDefault();
        setShowQuickOpen(prev => !prev);
      }
    };
    window.addEventListener('keydown', h);
    return () => window.removeEventListener('keydown', h);
  }, []);

  // ── Ctrl+` / Ctrl+~ — Toggle Terminal ──────────────────────────────
  useEffect(() => {
    const h = (e) => {
      // Backtick and tilde share the same physical key; match both plus the
      // Backquote code so layout differences still trigger the toggle.
      if ((e.ctrlKey || e.metaKey) && (e.key === '`' || e.key === '~' || e.code === 'Backquote')) {
        e.preventDefault();
        setShowBottom(prev => !prev);
      }
    };
    window.addEventListener('keydown', h);
    return () => window.removeEventListener('keydown', h);
  }, []);

  // ── Resize drag handlers ───────────────────────────────────────────
  const onLeftDrag  = useCallback((d) => setLeftWidth(w  => clamp(w + d, 160, 500)), []);
  const onRightDrag = useCallback((d) => setRightWidth(w => clamp(w - d, 200, 600)), []);
  const onBottomDrag = useCallback((d) => setBottomHeight(h => clamp(h - d, 80, 500)), []);

  // ── Activity bar click: show sidebar → fullscreen → exit ───────────
  const handleActivityClick = useCallback((panel) => {
    if (fullscreenPanel === panel) {
      setFullscreenPanel(null);
    } else if (fullscreenPanel) {
      setFullscreenPanel(panel);
    } else if (leftPanelType === panel && showLeft) {
      setFullscreenPanel(panel);
    } else {
      setLeftPanelType(panel);
      setShowLeft(true);
    }
  }, [fullscreenPanel, leftPanelType, showLeft]);

  // ── File Operations ─────────────────────────────────────────────────
  const openFile = useCallback(async (path) => {
    if (!openTabs.includes(path)) setOpenTabs(prev => [...prev, path]);
    setActiveTab(path);
    if (!tabContents[path]) {
      try {
        let data;
        if (fsModeRef.current === 'local') {
          data = await localFs.readFile(dirHandleRef.current, path);
        } else {
          const res = await fetch(`${API}/files/read?path=${encodeURIComponent(path)}`);
          data = await res.json();
        }
        setTabContents(prev => ({ ...prev, [path]: { content: data.content, language: data.language } }));
        setStatusBar(prev => ({ ...prev, language: data.language || 'plaintext' }));
      } catch (err) { console.error('Failed to read file:', err); }
    } else {
      setStatusBar(prev => ({ ...prev, language: tabContents[path].language || 'plaintext' }));
    }
  }, [openTabs, tabContents]);

  const closeTab = useCallback((path) => {
    setOpenTabs(prev => {
      const next = prev.filter(p => p !== path);
      if (activeTab === path) setActiveTab(next.length > 0 ? next[next.length - 1] : null);
      return next;
    });
    setTabContents(prev => { const n = { ...prev }; delete n[path]; return n; });
    setModifiedTabs(prev => { const n = new Set(prev); n.delete(path); return n; });
    setFileChangedBar(prev => { const n = { ...prev }; delete n[path]; return n; });
  }, [activeTab]);

  const handleContentChange = useCallback((path, c) => {
    setTabContents(prev => ({ ...prev, [path]: { ...prev[path], content: c } }));
    setModifiedTabs(prev => new Set(prev).add(path));
  }, []);

  const saveFile = useCallback(async (path) => {
    const entry = tabContents[path]; if (!entry) return;
    try {
      if (fsModeRef.current === 'local') {
        await localFs.writeFile(dirHandleRef.current, path, entry.content);
      } else {
        await fetch(`${API}/files/write`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ path, content: entry.content }) });
      }
      setModifiedTabs(prev => { const n = new Set(prev); n.delete(path); return n; });
    } catch (err) { console.error('Failed to save:', err); }
  }, [tabContents]);

  const reloadFile = useCallback(async (path) => {
    try {
      let data;
      if (fsModeRef.current === 'local') {
        data = await localFs.readFile(dirHandleRef.current, path);
      } else {
        const res = await fetch(`${API}/files/read?path=${encodeURIComponent(path)}`);
        data = await res.json();
      }
      setTabContents(prev => ({ ...prev, [path]: { content: data.content, language: data.language } }));
      setModifiedTabs(prev => { const n = new Set(prev); n.delete(path); return n; });
      setFileChangedBar(prev => { const n = { ...prev }; delete n[path]; return n; });
    } catch (err) { console.error('Failed to reload:', err); }
  }, []);

  const dismissFileChange = useCallback((path) => {
    setFileChangedBar(prev => { const n = { ...prev }; delete n[path]; return n; });
  }, []);

  const handleCursorChange = useCallback((line, col) => {
    setStatusBar(prev => ({ ...prev, line, col }));
  }, []);

  const createFile = useCallback(async (path, isDir) => {
    try {
      if (fsModeRef.current === 'local') {
        await localFs.createEntry(dirHandleRef.current, path, isDir);
      } else {
        await fetch(`${API}/files/create`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ path, is_directory: isDir }) });
      }
      fetchFiles();
    } catch (err) { console.error('Failed to create:', err); }
  }, [fetchFiles]);

  const renameFile = useCallback(async (oldPath, newPath) => {
    try {
      if (fsModeRef.current === 'local') {
        await localFs.renameEntry(dirHandleRef.current, oldPath, newPath);
      } else {
        await fetch(`${API}/files/rename`, { method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ old_path: oldPath, new_path: newPath }) });
      }
      fetchFiles();
      if (openTabs.includes(oldPath)) {
        setOpenTabs(prev => prev.map(p => p === oldPath ? newPath : p));
        if (activeTab === oldPath) setActiveTab(newPath);
        setTabContents(prev => { const n = { ...prev }; if (n[oldPath]) { n[newPath] = n[oldPath]; delete n[oldPath]; } return n; });
      }
    } catch (err) { console.error('Failed to rename:', err); }
  }, [fetchFiles, openTabs, activeTab]);

  const deleteFile = useCallback(async (path) => {
    try {
      if (fsModeRef.current === 'local') {
        await localFs.deleteEntry(dirHandleRef.current, path);
      } else {
        await fetch(`${API}/files/delete?path=${encodeURIComponent(path)}`, { method: 'DELETE' });
      }
      fetchFiles();
      if (openTabs.includes(path)) closeTab(path);
    } catch (err) { console.error('Failed to delete:', err); }
  }, [fetchFiles, openTabs, closeTab]);

  const applyDiff = useCallback((path, c) => {
    setTabContents(prev => ({ ...prev, [path]: { ...prev[path], content: c } }));
    setModifiedTabs(prev => new Set(prev).add(path));
  }, []);

  // ── Copilot autonomous file ops applied to the LOCAL folder ────────
  const handleCopilotLocalWrite = useCallback(async (path, content) => {
    await localFs.writeFile(dirHandleRef.current, path, content);
    // Keep an already-open tab in sync with what the AI wrote.
    setTabContents(prev => prev[path]
      ? { ...prev, [path]: { ...prev[path], content } }
      : prev);
    setModifiedTabs(prev => { const n = new Set(prev); n.delete(path); return n; });
    fetchFiles();
  }, [fetchFiles]);

  const handleCopilotLocalDelete = useCallback(async (path) => {
    await localFs.deleteEntry(dirHandleRef.current, path);
    setOpenTabs(prev => prev.filter(p => p !== path));
    setTabContents(prev => { const n = { ...prev }; delete n[path]; return n; });
    fetchFiles();
  }, [fetchFiles]);

  // ── Panel renderers ────────────────────────────────────────────────
  const renderLeftContent = (type) => {
    if (type === 'explorer') {
      return <FileExplorer files={files} onFileOpen={openFile} onRefresh={fetchFiles} onCreate={createFile} onRename={renameFile} onDelete={deleteFile} gitStatus={gitStatus} activeFile={activeTab} onOpenFolder={handleOpenFolderShow} workspacePath={workspacePath} />;
    }
    if (type === 'git') {
      return <GitPanel gitStatus={gitStatus} onRefresh={fetchGitStatus} onFileOpen={openFile} onFilesChanged={() => { fetchFiles(); fetchGitStatus(); }} />;
    }
    return null;
  };

  const panelTitle = (t) => t === 'explorer' ? 'Explorer' : t === 'git' ? 'Source Control' : '';

  return (
    <div className="ide-page">
      {/* ════ Activity Bar ════ */}
      <div className="ide-activity-bar">
        <button className="ide-activity-btn ide-activity-btn--back" onClick={() => onBack ? onBack() : window.location.href = '/'} title="Back to App">
          <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round"><path d="M19 12H5M12 19l-7-7 7-7" /></svg>
        </button>
        <div className="ide-activity-bar__divider" />
        <button className={`ide-activity-btn ${leftPanelType === 'explorer' && showLeft ? 'ide-activity-btn--active' : ''}`} onClick={() => handleActivityClick('explorer')} title="Explorer">
          <svg width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.6"><path d="M3 7V17C3 18.1 3.9 19 5 19H19C20.1 19 21 18.1 21 17V9C21 7.9 20.1 7 19 7H11L9 5H5C3.9 5 3 5.9 3 7Z" /></svg>
        </button>
        {fsMode !== 'local' && (
          <button className={`ide-activity-btn ${leftPanelType === 'git' && showLeft ? 'ide-activity-btn--active' : ''}`} onClick={() => handleActivityClick('git')} title="Source Control">
            <svg width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.6"><circle cx="12" cy="18" r="2" /><circle cx="12" cy="6" r="2" /><circle cx="18" cy="12" r="2" /><path d="M12 8v8M14 6h2c1.1 0 2 .9 2 2v2" /></svg>
          </button>
        )}
      </div>

      {/* ════ Main Wrapper ════ */}
      <div className="ide-main-wrapper">
        {/* ── View Toolbar ── */}
        <div className="ide-view-toolbar">
          <div className="ide-view-toolbar__left">
            <span className="ide-view-toolbar__title">ProbeStack IDE</span>
          </div>
          <div className="ide-view-toolbar__center">
            <button
              className="ide-view-toolbar__btn ide-view-toolbar__btn--open"
              onClick={handleOpenFolderShow}
              title="Open Folder / Project"
            >
              <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8"><path d="M22 19a2 2 0 0 1-2 2H4a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h5l2 3h9a2 2 0 0 1 2 2z" /></svg>
              <span>Open Folder</span>
            </button>
            <div className="ide-view-toolbar__sep" />
            <button
              className={`ide-view-toolbar__btn ${showLeft ? 'ide-view-toolbar__btn--active' : ''}`}
              onClick={() => setShowLeft(s => !s)}
              title={showLeft ? 'Hide Sidebar' : 'Show Sidebar'}
            >
              <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8"><rect x="3" y="3" width="18" height="18" rx="2" /><path d="M9 3v18" /></svg>
              <span>Sidebar</span>
            </button>
            <button
              className={`ide-view-toolbar__btn ${showBottom ? 'ide-view-toolbar__btn--active' : ''}`}
              onClick={() => setShowBottom(s => !s)}
              title={showBottom ? 'Hide Terminal (Ctrl+`)' : 'Show Terminal (Ctrl+`)'}
            >
              <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8"><rect x="3" y="3" width="18" height="18" rx="2" /><path d="M3 15h18" /></svg>
              <span>Terminal</span>
            </button>
            <button
              className={`ide-view-toolbar__btn ${showRight ? 'ide-view-toolbar__btn--active' : ''}`}
              onClick={() => setShowRight(s => !s)}
              title={showRight ? 'Hide Copilot' : 'Show Copilot'}
            >
              <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8"><rect x="3" y="3" width="18" height="18" rx="2" /><path d="M15 3v18" /></svg>
              <span>Copilot</span>
            </button>
          </div>
          <div className="ide-view-toolbar__right">
            <button
              className="ide-view-toolbar__btn ide-view-toolbar__btn--fullscreen"
              onClick={() => setFullscreenPanel(fullscreenPanel ? null : leftPanelType)}
              title={fullscreenPanel ? 'Exit Fullscreen' : 'Fullscreen'}
            >
              <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2">
                {fullscreenPanel ? (
                  <path d="M8 3v3a2 2 0 0 1-2 2H3m18 0h-3a2 2 0 0 1-2-2V3m0 18v-3a2 2 0 0 1 2-2h3M3 16h3a2 2 0 0 1 2 2v3" />
                ) : (
                  <path d="M8 3H5a2 2 0 0 0-2 2v3m18 0V5a2 2 0 0 0-2-2h-3m0 18h3a2 2 0 0 0 2-2v-3M3 16v3a2 2 0 0 0 2 2h3" />
                )}
              </svg>
            </button>
          </div>
        </div>

        {/* ── Top area: left + editor + right ─── */}
        <div className="ide-top-area" style={{ flex: 1, minHeight: 0 }}>

          {/* ── Left Panel ── */}
          {showLeft && (
            <>
              <div className="ide-panel ide-panel--left" style={{ width: leftWidth }}>
                <div className="ide-panel-header">
                  <span>{panelTitle(leftPanelType)}</span>
                  <div className="ide-panel-header__actions">
                    <button className="ide-panel-header__btn" onClick={() => setFullscreenPanel(leftPanelType)} title="Maximize">
                      <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2"><path d="M8 3H5a2 2 0 0 0-2 2v3m18 0V5a2 2 0 0 0-2-2h-3m0 18h3a2 2 0 0 0 2-2v-3M3 16v3a2 2 0 0 0 2 2h3" /></svg>
                    </button>
                    <button className="ide-panel-header__btn" onClick={() => setShowLeft(false)} title="Close sidebar">
                      <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2"><path d="M18 6L6 18M6 6l12 12" /></svg>
                    </button>
                  </div>
                </div>
                <div style={{ flex: 1, overflow: 'auto', minHeight: 0 }}>
                  {renderLeftContent(leftPanelType)}
                </div>
              </div>
              <Sash direction="v" onDrag={onLeftDrag} />
            </>
          )}

          {/* ── Center (Editor) ── */}
          <div className="ide-panel ide-panel--center">
            <EditorPanel
              openTabs={openTabs}
              activeTab={activeTab}
              tabContents={tabContents}
              modifiedTabs={modifiedTabs}
              fileChangedBar={fileChangedBar}
              onTabSelect={setActiveTab}
              onTabClose={closeTab}
              onContentChange={handleContentChange}
              onSave={saveFile}
              onReload={reloadFile}
              onDismissChange={dismissFileChange}
              onCursorChange={handleCursorChange}
              onOpenFolder={handleOpenFolderShow}
            />
          </div>

          {/* ── Right Panel (Copilot) ── */}
          {showRight && (
            <>
              <Sash direction="v" onDrag={onRightDrag} />
              <div className="ide-panel ide-panel--right" style={{ width: rightWidth }}>
                <CopilotPanel
                  activeFile={activeTab}
                  fileContent={tabContents[activeTab]?.content || ''}
                  onApplyDiff={applyDiff}
                  onCollapse={() => setShowRight(false)}
                  onFilesChanged={fetchFiles}
                  fsMode={fsMode}
                  onLocalWrite={handleCopilotLocalWrite}
                  onLocalDelete={handleCopilotLocalDelete}
                />
              </div>
            </>
          )}
        </div>

        {/* ── Bottom sash + Terminal ── */}
        {showBottom && (
          <>
            <Sash direction="h" onDrag={onBottomDrag} />
            <div className="ide-panel ide-panel--bottom" style={{ height: bottomHeight, flexShrink: 0 }}>
              <TerminalPanel onCollapse={() => setShowBottom(false)} workspacePath={workspacePath} />
            </div>
          </>
        )}

        {/* ── Status Bar ── */}
        <div className="ide-status-bar">
          <div className="ide-status-bar__left">
            {workspacePath && (
              <span className="ide-status-bar__workspace" title={fsMode === 'local' ? `${workspacePath} (local folder on your machine)` : workspacePath}>
                <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2"><path d="M22 19a2 2 0 0 1-2 2H4a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h5l2 3h9a2 2 0 0 1 2 2z" /></svg>
                {workspacePath.split(/[\\/]/).pop()}
              </span>
            )}
            {fsMode === 'local' && (
              <span className="ide-status-bar__mode" title="Editing a folder on your local machine">Local</span>
            )}
            {statusBar.branch && (
              <span className="ide-status-bar__branch">
                <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2"><circle cx="12" cy="18" r="2" /><circle cx="12" cy="6" r="2" /><circle cx="18" cy="12" r="2" /><path d="M12 8v8M14 6h2c1.1 0 2 .9 2 2v2" /></svg>
                {statusBar.branch}
              </span>
            )}
            {gitStatus && (
              <span className="ide-status-bar__sync">
                {gitStatus.ahead > 0 && <span>↑{gitStatus.ahead}</span>}
                {gitStatus.behind > 0 && <span>↓{gitStatus.behind}</span>}
              </span>
            )}
          </div>
          <div className="ide-status-bar__right">
            {/* Panel toggles */}
            <button className={`ide-status-bar__toggle ${showLeft ? 'ide-status-bar__toggle--active' : ''}`} onClick={() => setShowLeft(s => !s)} title={showLeft ? 'Hide Sidebar' : 'Show Sidebar'}>
              <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8"><rect x="3" y="3" width="18" height="18" rx="2" /><path d="M9 3v18" /></svg>
            </button>
            <button className={`ide-status-bar__toggle ${showBottom ? 'ide-status-bar__toggle--active' : ''}`} onClick={() => setShowBottom(s => !s)} title={showBottom ? 'Hide Terminal (Ctrl+`)' : 'Show Terminal (Ctrl+`)'}>
              <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8"><rect x="3" y="3" width="18" height="18" rx="2" /><path d="M3 15h18" /></svg>
            </button>
            <button className={`ide-status-bar__toggle ${showRight ? 'ide-status-bar__toggle--active' : ''}`} onClick={() => setShowRight(s => !s)} title={showRight ? 'Hide Copilot' : 'Show Copilot'}>
              <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8"><rect x="3" y="3" width="18" height="18" rx="2" /><path d="M15 3v18" /></svg>
            </button>
            <span style={{ margin: '0 4px', opacity: 0.3 }}>│</span>
            <span>Ln {statusBar.line}, Col {statusBar.col}</span>
            <span>{statusBar.encoding}</span>
            <span className="ide-status-bar__lang">{statusBar.language}</span>
          </div>
        </div>
      </div>

      {/* ════ Fullscreen Overlay ════ */}
      {fullscreenPanel && (
        <div className="ide-fullscreen-overlay">
          <div className="ide-fullscreen-overlay__header">
            <span className="ide-fullscreen-overlay__title">{panelTitle(fullscreenPanel)}</span>
            <span className="ide-fullscreen-overlay__hint">Press <kbd>Esc</kbd> to exit</span>
            <button className="ide-fullscreen-overlay__close" onClick={() => setFullscreenPanel(null)} title="Exit fullscreen">×</button>
          </div>
          <div className="ide-fullscreen-overlay__content">
            {renderLeftContent(fullscreenPanel)}
          </div>
        </div>
      )}

      {/* ════ Folder Picker Modal ════ */}
      <FolderPickerModal
        isOpen={showFolderPicker}
        onClose={() => setShowFolderPicker(false)}
        onSelect={handleFolderPickerSelect}
      />

      {/* ════ Quick Open Palette (Ctrl+P) ════ */}
      <QuickOpenPalette
        isOpen={showQuickOpen}
        onClose={() => setShowQuickOpen(false)}
        files={files}
        openTabs={openTabs}
        onFileOpen={openFile}
      />

    </div>
  );
}
