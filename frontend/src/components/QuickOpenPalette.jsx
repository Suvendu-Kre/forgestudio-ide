import { useState, useCallback, useEffect, useRef, useMemo } from 'react';
import './QuickOpenPalette.css';

/* ── File Icons (same as FileExplorer) ─────────────────────────────── */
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

/* ── Flatten file tree into a list of file paths ───────────────────── */
function flattenTree(tree, prefix = '') {
  const result = [];
  for (const item of tree) {
    if (item.type === 'directory') {
      result.push(...flattenTree(item.children || [], item.path));
    } else {
      result.push({
        name: item.name,
        path: item.path,
        dir: prefix,
      });
    }
  }
  return result;
}

/* ── Fuzzy match with scoring & highlighted ranges ─────────────────── */
function fuzzyMatch(query, text) {
  if (!query) return { match: true, score: 0, ranges: [] };

  const queryLower = query.toLowerCase();
  const textLower = text.toLowerCase();

  // Exact substring match (highest priority)
  const exactIdx = textLower.indexOf(queryLower);
  if (exactIdx !== -1) {
    return {
      match: true,
      score: 100 - exactIdx, // earlier match = higher score
      ranges: [{ start: exactIdx, end: exactIdx + query.length }],
    };
  }

  // Fuzzy character-by-character match
  let qi = 0;
  const ranges = [];
  let rangeStart = -1;
  let score = 0;
  let consecutiveBonus = 0;

  for (let ti = 0; ti < text.length && qi < queryLower.length; ti++) {
    if (textLower[ti] === queryLower[qi]) {
      if (rangeStart === -1) rangeStart = ti;
      qi++;
      consecutiveBonus += 5;
      score += consecutiveBonus;

      // Bonus for matching after separator (/, ., -, _)
      if (ti === 0 || '/.-_'.includes(text[ti - 1])) {
        score += 10;
      }
      // Bonus for matching uppercase (camelCase)
      if (text[ti] !== textLower[ti]) {
        score += 5;
      }
    } else {
      if (rangeStart !== -1) {
        ranges.push({ start: rangeStart, end: ti });
        rangeStart = -1;
      }
      consecutiveBonus = 0;
    }
  }

  if (rangeStart !== -1) {
    ranges.push({ start: rangeStart, end: rangeStart + (qi - ranges.reduce((s, r) => s + (r.end - r.start), 0)) });
  }

  if (qi !== queryLower.length) {
    return { match: false, score: 0, ranges: [] };
  }

  return { match: true, score, ranges };
}

/* ── Render text with highlighted match ranges ─────────────────────── */
function HighlightedText({ text, ranges }) {
  if (!ranges || ranges.length === 0) return <>{text}</>;

  const parts = [];
  let lastIdx = 0;

  for (const range of ranges) {
    if (range.start > lastIdx) {
      parts.push(<span key={`t-${lastIdx}`}>{text.slice(lastIdx, range.start)}</span>);
    }
    parts.push(
      <span key={`h-${range.start}`} className="qo-match">
        {text.slice(range.start, range.end)}
      </span>
    );
    lastIdx = range.end;
  }

  if (lastIdx < text.length) {
    parts.push(<span key={`t-${lastIdx}`}>{text.slice(lastIdx)}</span>);
  }

  return <>{parts}</>;
}

/* ── Quick Open Palette Component ──────────────────────────────────── */
export default function QuickOpenPalette({ isOpen, onClose, files, openTabs, onFileOpen }) {
  const [query, setQuery] = useState('');
  const [activeIndex, setActiveIndex] = useState(0);
  const inputRef = useRef(null);
  const listRef = useRef(null);
  const itemRefs = useRef({});

  // Flatten the file tree
  const allFiles = useMemo(() => flattenTree(files), [files]);

  // Build recently opened set
  const recentSet = useMemo(() => new Set(openTabs || []), [openTabs]);

  // Filter & sort files
  const results = useMemo(() => {
    if (!query.trim()) {
      // No query: show recent files first, then all files
      const recent = allFiles
        .filter(f => recentSet.has(f.path))
        .map(f => ({ ...f, score: 1000, ranges: [], isRecent: true }));

      const rest = allFiles
        .filter(f => !recentSet.has(f.path))
        .map(f => ({ ...f, score: 0, ranges: [], isRecent: false }));

      return [...recent, ...rest];
    }

    // Fuzzy match against file name
    const matched = [];
    for (const file of allFiles) {
      const nameResult = fuzzyMatch(query, file.name);
      const pathResult = fuzzyMatch(query, file.path);

      // Use whichever match is better
      const best = nameResult.score >= pathResult.score ? nameResult : pathResult;
      const nameRanges = nameResult.match ? nameResult.ranges : [];

      if (best.match) {
        matched.push({
          ...file,
          score: best.score + (recentSet.has(file.path) ? 50 : 0),
          ranges: nameRanges,
          isRecent: recentSet.has(file.path),
        });
      }
    }

    // Sort by score descending
    matched.sort((a, b) => b.score - a.score);
    return matched;
  }, [allFiles, query, recentSet]);

  // Reset active index when results change
  useEffect(() => {
    setActiveIndex(0);
  }, [results.length, query]);

  // Focus input when opened
  useEffect(() => {
    if (isOpen) {
      setQuery('');
      setActiveIndex(0);
      // Small delay to ensure DOM is ready
      requestAnimationFrame(() => {
        inputRef.current?.focus();
      });
    }
  }, [isOpen]);

  // Scroll active item into view
  useEffect(() => {
    const el = itemRefs.current[activeIndex];
    if (el) {
      el.scrollIntoView({ block: 'nearest', behavior: 'smooth' });
    }
  }, [activeIndex]);

  // Keyboard navigation
  const handleKeyDown = useCallback((e) => {
    if (e.key === 'Escape') {
      e.preventDefault();
      onClose();
      return;
    }

    if (e.key === 'ArrowDown') {
      e.preventDefault();
      setActiveIndex(prev => Math.min(prev + 1, results.length - 1));
      return;
    }

    if (e.key === 'ArrowUp') {
      e.preventDefault();
      setActiveIndex(prev => Math.max(prev - 1, 0));
      return;
    }

    if (e.key === 'Enter') {
      e.preventDefault();
      if (results[activeIndex]) {
        onFileOpen(results[activeIndex].path);
        onClose();
      }
      return;
    }
  }, [results, activeIndex, onFileOpen, onClose]);

  // Click on overlay to close
  const handleOverlayClick = useCallback((e) => {
    if (e.target === e.currentTarget) {
      onClose();
    }
  }, [onClose]);

  if (!isOpen) return null;

  // Group results for section labels
  const showRecentLabel = query.trim() === '' && results.some(r => r.isRecent);
  const recentCount = results.filter(r => r.isRecent).length;

  return (
    <div className="qo-overlay" onClick={handleOverlayClick}>
      <div className="qo-palette" onKeyDown={handleKeyDown}>
        {/* Search Input */}
        <div className="qo-input-wrapper">
          <span className="qo-input-icon">
            <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
              <circle cx="11" cy="11" r="8" />
              <path d="M21 21l-4.35-4.35" />
            </svg>
          </span>
          <input
            ref={inputRef}
            className="qo-input"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            onKeyDown={handleKeyDown}
            placeholder="Search files by name..."
            autoComplete="off"
            spellCheck={false}
          />
        </div>

        {/* Results */}
        <div className="qo-results" ref={listRef}>
          {results.length === 0 ? (
            <div className="qo-empty">
              <div className="qo-empty__icon">🔍</div>
              <div>No files found matching &ldquo;{query}&rdquo;</div>
            </div>
          ) : (
            <>
              {results.map((file, i) => {
                // Section labels
                let sectionLabel = null;
                if (showRecentLabel && i === 0 && file.isRecent) {
                  sectionLabel = <div className="qo-section-label">Recently Opened</div>;
                }
                if (showRecentLabel && i === recentCount) {
                  sectionLabel = <div className="qo-section-label">Files</div>;
                }

                return (
                  <div key={file.path}>
                    {sectionLabel}
                    <div
                      ref={(el) => { itemRefs.current[i] = el; }}
                      className={`qo-item ${i === activeIndex ? 'qo-item--active' : ''}`}
                      onClick={() => { onFileOpen(file.path); onClose(); }}
                      onMouseEnter={() => setActiveIndex(i)}
                    >
                      <span className="qo-item__icon">{getFileIcon(file.name)}</span>
                      <div className="qo-item__info">
                        <span className="qo-item__name">
                          <HighlightedText text={file.name} ranges={file.ranges} />
                        </span>
                        {file.dir && (
                          <span className="qo-item__path">{file.dir}</span>
                        )}
                      </div>
                    </div>
                  </div>
                );
              })}
            </>
          )}
        </div>

        {/* Footer Hints */}
        <div className="qo-footer">
          <div className="qo-footer__hints">
            <span className="qo-footer__hint"><kbd>↑↓</kbd> navigate</span>
            <span className="qo-footer__hint"><kbd>↵</kbd> open</span>
            <span className="qo-footer__hint"><kbd>esc</kbd> close</span>
          </div>
          <span className="qo-footer__count">
            {results.length} file{results.length !== 1 ? 's' : ''}
          </span>
        </div>
      </div>
    </div>
  );
}
