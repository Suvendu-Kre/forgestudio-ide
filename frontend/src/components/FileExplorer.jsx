import { useState, useCallback, useRef, useEffect } from 'react';
import './FileExplorer.css';

/* ── File/Language Icons ───────────────────────────────────────────── */
const FILE_ICONS = {
  js: '📜', jsx: '⚛️', ts: '🔷', tsx: '⚛️',
  py: '🐍', json: '📋', yaml: '📄', yml: '📄',
  md: '📝', css: '🎨', html: '🌐', xml: '📰',
  sh: '🖥️', bash: '🖥️', sql: '🗄️',
  go: '🔵', rs: '🦀', java: '☕', rb: '💎',
  php: '🐘', swift: '🐦', kt: '🟣',
  txt: '📄', env: '🔒', gitignore: '📂',
  dockerfile: '🐳', toml: '⚙️', ini: '⚙️', cfg: '⚙️',
  png: '🖼️', jpg: '🖼️', jpeg: '🖼️', svg: '🖼️', gif: '🖼️',
};

function getFileIcon(name) {
  const ext = name.split('.').pop()?.toLowerCase();
  if (name === 'Dockerfile') return '🐳';
  if (name === '.env') return '🔒';
  if (name === '.gitignore') return '📂';
  return FILE_ICONS[ext] || '📄';
}

/* ── Git Status Badges ─────────────────────────────────────────────── */
const GIT_STATUS_MAP = {
  M: { label: 'M', cls: 'modified' },
  A: { label: 'A', cls: 'added' },
  D: { label: 'D', cls: 'deleted' },
  R: { label: 'R', cls: 'renamed' },
  U: { label: 'U', cls: 'untracked' },
};

function getGitBadge(path, gitStatus) {
  if (!gitStatus) return null;
  const allFiles = [
    ...(gitStatus.staged || []),
    ...(gitStatus.unstaged || []),
    ...(gitStatus.untracked || []),
  ];
  const match = allFiles.find(f => f.path === path);
  if (!match) return null;
  const info = GIT_STATUS_MAP[match.status] || { label: match.status, cls: 'modified' };
  return <span className={`fe-git-badge fe-git-badge--${info.cls}`}>{info.label}</span>;
}

/* ── Tree Item Component ───────────────────────────────────────────── */
function TreeItem({ item, depth, gitStatus, activeFile, onFileOpen, onContextMenu, expandedDirs, toggleDir }) {
  const isDir = item.type === 'directory';
  const isOpen = expandedDirs.has(item.path);
  const isActive = activeFile === item.path;

  return (
    <>
      <div
        className={`fe-tree-item ${isActive ? 'fe-tree-item--active' : ''} ${isDir ? 'fe-tree-item--dir' : ''}`}
        style={{ paddingLeft: `${12 + depth * 16}px` }}
        onClick={() => isDir ? toggleDir(item.path) : onFileOpen(item.path)}
        onContextMenu={(e) => onContextMenu(e, item)}
        title={item.path}
      >
        {isDir && (
          <span className={`fe-tree-chevron ${isOpen ? 'fe-tree-chevron--open' : ''}`}>
            <svg width="10" height="10" viewBox="0 0 10 10"><path d="M3 2L7 5L3 8" fill="none" stroke="currentColor" strokeWidth="1.5" /></svg>
          </span>
        )}
        <span className="fe-tree-icon">
          {isDir ? (isOpen ? '📂' : '📁') : getFileIcon(item.name)}
        </span>
        <span className="fe-tree-name">{item.name}</span>
        {!isDir && getGitBadge(item.path, gitStatus)}
      </div>
      {isDir && isOpen && item.children?.map(child => (
        <TreeItem
          key={child.path}
          item={child}
          depth={depth + 1}
          gitStatus={gitStatus}
          activeFile={activeFile}
          onFileOpen={onFileOpen}
          onContextMenu={onContextMenu}
          expandedDirs={expandedDirs}
          toggleDir={toggleDir}
        />
      ))}
    </>
  );
}

/* ── File Explorer ─────────────────────────────────────────────────── */
export default function FileExplorer({
  files, onFileOpen, onRefresh, onCreate, onRename, onDelete,
  gitStatus, activeFile, onOpenFolder, workspacePath,
}) {
  const [expandedDirs, setExpandedDirs] = useState(new Set());
  const [contextMenu, setContextMenu] = useState(null);
  const [renaming, setRenaming] = useState(null);
  const [newItemMode, setNewItemMode] = useState(null); // { parentPath: '', isDir: false }
  const [newItemName, setNewItemName] = useState('');
  const renameRef = useRef(null);
  const newItemRef = useRef(null);

  const toggleDir = useCallback((path) => {
    setExpandedDirs(prev => {
      const next = new Set(prev);
      if (next.has(path)) next.delete(path);
      else next.add(path);
      return next;
    });
  }, []);

  const collapseAll = useCallback(() => {
    setExpandedDirs(new Set());
  }, []);

  // ── Context Menu ────────────────────────────────────────────────────
  const handleContextMenu = useCallback((e, item) => {
    e.preventDefault();
    setContextMenu({ x: e.clientX, y: e.clientY, item });
  }, []);

  useEffect(() => {
    const close = () => setContextMenu(null);
    document.addEventListener('click', close);
    return () => document.removeEventListener('click', close);
  }, []);

  const handleContextAction = useCallback((action) => {
    if (!contextMenu?.item) return;
    const item = contextMenu.item;

    switch (action) {
      case 'newFile':
        setNewItemMode({ parentPath: item.type === 'directory' ? item.path : item.path.split('/').slice(0, -1).join('/'), isDir: false });
        setNewItemName('');
        if (item.type === 'directory') {
          setExpandedDirs(prev => new Set(prev).add(item.path));
        }
        break;
      case 'newFolder':
        setNewItemMode({ parentPath: item.type === 'directory' ? item.path : item.path.split('/').slice(0, -1).join('/'), isDir: true });
        setNewItemName('');
        if (item.type === 'directory') {
          setExpandedDirs(prev => new Set(prev).add(item.path));
        }
        break;
      case 'rename':
        setRenaming(item.path);
        break;
      case 'delete':
        if (window.confirm(`Delete "${item.name}"?`)) {
          onDelete(item.path);
        }
        break;
      case 'copyPath':
        navigator.clipboard?.writeText(item.path);
        break;
    }
    setContextMenu(null);
  }, [contextMenu, onDelete]);

  // ── Inline Rename ───────────────────────────────────────────────────
  useEffect(() => {
    if (renaming && renameRef.current) {
      renameRef.current.focus();
      const name = renaming.split('/').pop();
      const dotIdx = name.lastIndexOf('.');
      renameRef.current.value = name;
      renameRef.current.setSelectionRange(0, dotIdx > 0 ? dotIdx : name.length);
    }
  }, [renaming]);

  const handleRenameSubmit = useCallback((e) => {
    e.preventDefault();
    if (!renaming) return;
    const newName = renameRef.current?.value?.trim();
    if (!newName) { setRenaming(null); return; }
    const parts = renaming.split('/');
    parts[parts.length - 1] = newName;
    const newPath = parts.join('/');
    if (newPath !== renaming) {
      onRename(renaming, newPath);
    }
    setRenaming(null);
  }, [renaming, onRename]);

  // ── New Item ────────────────────────────────────────────────────────
  useEffect(() => {
    if (newItemMode && newItemRef.current) {
      newItemRef.current.focus();
    }
  }, [newItemMode]);

  const handleNewItemSubmit = useCallback((e) => {
    e.preventDefault();
    if (!newItemMode || !newItemName.trim()) {
      setNewItemMode(null);
      setNewItemName('');
      return;
    }
    const path = newItemMode.parentPath ? `${newItemMode.parentPath}/${newItemName.trim()}` : newItemName.trim();
    onCreate(path, newItemMode.isDir);
    setNewItemMode(null);
    setNewItemName('');
  }, [newItemMode, newItemName, onCreate]);

  // Derive folder name from workspace path
  const folderName = workspacePath ? workspacePath.split(/[\\/]/).filter(Boolean).pop() : '';

  return (
    <div className="fe-container">
      {/* Header */}
      <div className="fe-header">
        <span className="fe-header__title">EXPLORER</span>
        <div className="fe-header__actions">
          <button className="fe-header__btn" onClick={() => { setNewItemMode({ parentPath: '', isDir: false }); setNewItemName(''); }} title="New File">
            <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2"><path d="M14 2H6a2 2 0 00-2 2v16a2 2 0 002 2h12a2 2 0 002-2V8z" /><path d="M14 2v6h6M12 18v-6M9 15h6" /></svg>
          </button>
          <button className="fe-header__btn" onClick={() => { setNewItemMode({ parentPath: '', isDir: true }); setNewItemName(''); }} title="New Folder">
            <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2"><path d="M22 19a2 2 0 01-2 2H4a2 2 0 01-2-2V5a2 2 0 012-2h5l2 3h9a2 2 0 012 2z" /><path d="M12 11v6M9 14h6" /></svg>
          </button>
          <button className="fe-header__btn" onClick={collapseAll} title="Collapse All">
            <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2"><path d="M4 14h16M4 10h16M4 6h16" /></svg>
          </button>
          <button className="fe-header__btn" onClick={onRefresh} title="Refresh">
            <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2"><path d="M23 4v6h-6M1 20v-6h6" /><path d="M3.51 9a9 9 0 0114.85-3.36L23 10M1 14l4.64 4.36A9 9 0 0020.49 15" /></svg>
          </button>
        </div>
      </div>

      {/* Workspace folder selector */}
      {onOpenFolder && (
        <div className="fe-workspace-selector">
          <button className="fe-workspace-selector__btn" onClick={onOpenFolder} title={workspacePath || 'Open a folder'}>
            <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="#e8ab4a" strokeWidth="1.8">
              <path d="M22 19a2 2 0 0 1-2 2H4a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h5l2 3h9a2 2 0 0 1 2 2z" />
            </svg>
            <span className="fe-workspace-selector__name">
              {folderName || 'Open Folder...'}
            </span>
            <svg className="fe-workspace-selector__change-icon" width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2">
              <path d="M17 3a2.83 2.83 0 114 4L7.5 20.5 2 22l1.5-5.5L17 3z" />
            </svg>
          </button>
          {workspacePath && (
            <span className="fe-workspace-selector__path" title={workspacePath}>
              {workspacePath}
            </span>
          )}
        </div>
      )}

      {/* Tree */}
      <div className="fe-tree">
        {/* New item input at root */}
        {newItemMode && newItemMode.parentPath === '' && (
          <form className="fe-new-item" onSubmit={handleNewItemSubmit} style={{ paddingLeft: '12px' }}>
            <span className="fe-tree-icon">{newItemMode.isDir ? '📁' : '📄'}</span>
            <input
              ref={newItemRef}
              className="fe-new-item__input"
              value={newItemName}
              onChange={(e) => setNewItemName(e.target.value)}
              onBlur={() => { setNewItemMode(null); setNewItemName(''); }}
              onKeyDown={(e) => e.key === 'Escape' && setNewItemMode(null)}
              placeholder={newItemMode.isDir ? 'folder name' : 'file name'}
            />
          </form>
        )}

        {files.map(item => (
          <TreeItem
            key={item.path}
            item={item}
            depth={0}
            gitStatus={gitStatus}
            activeFile={activeFile}
            onFileOpen={onFileOpen}
            onContextMenu={handleContextMenu}
            expandedDirs={expandedDirs}
            toggleDir={toggleDir}
          />
        ))}

        {files.length === 0 && (
          <div className="fe-empty">
            <span>No files in workspace</span>
          </div>
        )}
      </div>

      {/* Context Menu */}
      {contextMenu && (
        <div className="fe-context-menu" style={{ top: contextMenu.y, left: contextMenu.x }}>
          <button onClick={() => handleContextAction('newFile')}>New File</button>
          <button onClick={() => handleContextAction('newFolder')}>New Folder</button>
          <div className="fe-context-menu__divider" />
          <button onClick={() => handleContextAction('rename')}>Rename</button>
          <button onClick={() => handleContextAction('delete')} className="fe-context-menu__danger">Delete</button>
          <div className="fe-context-menu__divider" />
          <button onClick={() => handleContextAction('copyPath')}>Copy Path</button>
        </div>
      )}

      {/* Inline Rename Overlay */}
      {renaming && (
        <div className="fe-rename-overlay" onClick={() => setRenaming(null)}>
          <form className="fe-rename-form" onClick={(e) => e.stopPropagation()} onSubmit={handleRenameSubmit}>
            <input ref={renameRef} className="fe-rename-input" onBlur={handleRenameSubmit} onKeyDown={(e) => e.key === 'Escape' && setRenaming(null)} />
          </form>
        </div>
      )}
    </div>
  );
}
