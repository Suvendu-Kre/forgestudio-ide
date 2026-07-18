import { useState, useCallback, useEffect, useRef } from 'react';
import './FolderPickerModal.css';

const API = '/api/ide';

/**
 * Browser-based folder picker modal.
 * Navigates the server's file system using /api/ide/browse.
 * Single-click to select a folder, double-click to navigate into it.
 */
export default function FolderPickerModal({ isOpen, onClose, onSelect }) {
  const [currentPath, setCurrentPath] = useState('');
  const [parentPath, setParentPath] = useState('');
  const [items, setItems] = useState([]);
  const [selectedPath, setSelectedPath] = useState('');
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState(null);
  const [manualPath, setManualPath] = useState('');
  const [showManualInput, setShowManualInput] = useState(false);
  const inputRef = useRef(null);

  // ── Browse a directory ──────────────────────────────────────────────
  const browse = useCallback(async (path = '') => {
    setLoading(true);
    setError(null);
    setSelectedPath(''); // Clear selection when navigating
    try {
      const url = path
        ? `${API}/browse?path=${encodeURIComponent(path)}`
        : `${API}/browse`;
      const res = await fetch(url);
      if (!res.ok) {
        const errData = await res.json().catch(() => ({}));
        throw new Error(errData.detail || `Error ${res.status}`);
      }
      const data = await res.json();
      setCurrentPath(data.path || '');
      setParentPath(data.parent || '');
      setItems(data.items || []);
      setManualPath(data.path || '');
    } catch (err) {
      setError(err.message || 'Failed to browse directory');
    } finally {
      setLoading(false);
    }
  }, []);

  // Browse on open
  useEffect(() => {
    if (isOpen) {
      setSelectedPath('');
      browse('');
    }
  }, [isOpen, browse]);

  // Focus manual input
  useEffect(() => {
    if (showManualInput && inputRef.current) {
      inputRef.current.focus();
      inputRef.current.select();
    }
  }, [showManualInput]);

  // Close on Escape
  useEffect(() => {
    const handler = (e) => {
      if (e.key === 'Escape' && isOpen) onClose();
    };
    window.addEventListener('keydown', handler);
    return () => window.removeEventListener('keydown', handler);
  }, [isOpen, onClose]);

  // The effective path: selected folder if one is clicked, otherwise current directory
  const effectivePath = selectedPath || currentPath;

  const handleOpen = useCallback(() => {
    if (effectivePath) {
      onSelect(effectivePath);
      onClose();
    }
  }, [effectivePath, onSelect, onClose]);

  // Single click: select the folder
  const handleItemClick = useCallback((item) => {
    setSelectedPath(item.path);
  }, []);

  // Double click: navigate into the folder
  const handleItemDoubleClick = useCallback((item) => {
    setSelectedPath('');
    browse(item.path);
  }, [browse]);

  const handleManualGo = useCallback((e) => {
    e.preventDefault();
    if (manualPath.trim()) {
      browse(manualPath.trim());
      setShowManualInput(false);
    }
  }, [manualPath, browse]);

  if (!isOpen) return null;

  return (
    <div className="fpm-overlay" onClick={onClose}>
      <div className="fpm-modal" onClick={(e) => e.stopPropagation()}>
        {/* Header */}
        <div className="fpm-header">
          <h3 className="fpm-header__title">
            <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="#e8ab4a" strokeWidth="2">
              <path d="M22 19a2 2 0 0 1-2 2H4a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h5l2 3h9a2 2 0 0 1 2 2z" />
            </svg>
            Open Folder
          </h3>
          <button className="fpm-header__close" onClick={onClose} title="Close">
            <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2">
              <path d="M18 6L6 18M6 6l12 12" />
            </svg>
          </button>
        </div>

        {/* Breadcrumb / Path Bar */}
        <div className="fpm-pathbar">
          {showManualInput ? (
            <form className="fpm-pathbar__form" onSubmit={handleManualGo}>
              <input
                ref={inputRef}
                className="fpm-pathbar__input"
                value={manualPath}
                onChange={(e) => setManualPath(e.target.value)}
                placeholder="Enter path, e.g. C:\Projects"
                onBlur={() => setTimeout(() => setShowManualInput(false), 200)}
                onKeyDown={(e) => e.key === 'Escape' && setShowManualInput(false)}
              />
              <button className="fpm-pathbar__go" type="submit">Go</button>
            </form>
          ) : (
            <div className="fpm-pathbar__display" onClick={() => setShowManualInput(true)} title="Click to type a path">
              {parentPath && (
                <button className="fpm-pathbar__up" onClick={(e) => { e.stopPropagation(); browse(parentPath); }} title="Go up">
                  <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2">
                    <path d="M12 19V5M5 12l7-7 7 7" />
                  </svg>
                </button>
              )}
              <span className="fpm-pathbar__text">
                {currentPath || 'Computer'}
              </span>
              <svg className="fpm-pathbar__edit-icon" width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2">
                <path d="M17 3a2.83 2.83 0 114 4L7.5 20.5 2 22l1.5-5.5L17 3z" />
              </svg>
            </div>
          )}
        </div>

        {/* Error */}
        {error && (
          <div className="fpm-error">
            <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="#f48771" strokeWidth="2">
              <circle cx="12" cy="12" r="10" /><path d="M12 8v4M12 16h.01" />
            </svg>
            <span>{error}</span>
          </div>
        )}

        {/* Directory List */}
        <div className="fpm-list">
          {loading ? (
            <div className="fpm-loading">
              <div className="fpm-loading__spinner" />
              <span>Loading...</span>
            </div>
          ) : items.length === 0 ? (
            <div className="fpm-empty">No subdirectories found</div>
          ) : (
            items.map((item) => (
              <div
                key={item.path}
                className={`fpm-item ${item.type === 'drive' ? 'fpm-item--drive' : ''} ${selectedPath === item.path ? 'fpm-item--selected' : ''}`}
                onClick={() => handleItemClick(item)}
                onDoubleClick={() => handleItemDoubleClick(item)}
                title={item.path}
              >
                <span className="fpm-item__icon">
                  {item.type === 'drive' ? (
                    <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="#569cd6" strokeWidth="1.8">
                      <rect x="2" y="4" width="20" height="16" rx="2" />
                      <path d="M2 12h20" />
                      <circle cx="18" cy="16" r="1" fill="#569cd6" />
                    </svg>
                  ) : (
                    <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke={selectedPath === item.path ? '#e8ab4a' : '#c4a45a'} strokeWidth="1.8">
                      <path d="M22 19a2 2 0 0 1-2 2H4a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h5l2 3h9a2 2 0 0 1 2 2z" />
                    </svg>
                  )}
                </span>
                <span className="fpm-item__name">{item.name}</span>
                {item.hasChildren && (
                  <span className="fpm-item__arrow">
                    <svg width="10" height="10" viewBox="0 0 10 10"><path d="M3 2L7 5L3 8" fill="none" stroke="currentColor" strokeWidth="1.5" /></svg>
                  </span>
                )}
              </div>
            ))
          )}
        </div>

        {/* Footer */}
        <div className="fpm-footer">
          <span className="fpm-footer__path" title={effectivePath}>
            {effectivePath
              ? `📁 ${effectivePath}`
              : 'Click a folder to select, double-click to navigate'}
          </span>
          <div className="fpm-footer__actions">
            <button className="fpm-footer__btn fpm-footer__btn--cancel" onClick={onClose}>Cancel</button>
            <button
              className="fpm-footer__btn fpm-footer__btn--open"
              onClick={handleOpen}
              disabled={!effectivePath}
            >
              Open Folder
            </button>
          </div>
        </div>
      </div>
    </div>
  );
}
