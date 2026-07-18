import { useCallback, useEffect, useRef } from 'react';
import Editor, { DiffEditor } from '@monaco-editor/react';
import './EditorPanel.css';

export default function EditorPanel({
  openTabs, activeTab, tabContents, modifiedTabs, fileChangedBar,
  onTabSelect, onTabClose, onContentChange, onSave, onReload, onDismissChange, onCursorChange,
  onOpenFolder,
}) {
  const editorRef = useRef(null);

  const handleEditorMount = useCallback((editor) => {
    editorRef.current = editor;

    // Track cursor position
    editor.onDidChangeCursorPosition((e) => {
      onCursorChange(e.position.lineNumber, e.position.column);
    });

    // Ctrl+S to save
    editor.addCommand(
      // eslint-disable-next-line no-bitwise
      monaco.KeyMod.CtrlCmd | monaco.KeyCode.KeyS,
      () => {
        if (activeTab) onSave(activeTab);
      }
    );
  }, [activeTab, onSave, onCursorChange]);

  // Focus editor when active tab changes
  useEffect(() => {
    if (editorRef.current) {
      editorRef.current.focus();
    }
  }, [activeTab]);

  const activeContent = activeTab ? tabContents[activeTab] : null;

  const getTabName = (path) => {
    return path.split('/').pop() || path;
  };

  const getLanguageFromPath = (path) => {
    const ext = path.split('.').pop()?.toLowerCase();
    const map = {
      js: 'javascript', jsx: 'javascript', ts: 'typescript', tsx: 'typescript',
      py: 'python', json: 'json', yaml: 'yaml', yml: 'yaml',
      md: 'markdown', css: 'css', html: 'html', xml: 'xml',
      sh: 'shell', sql: 'sql', go: 'go', rs: 'rust', java: 'java',
      rb: 'ruby', php: 'php', c: 'c', cpp: 'cpp', h: 'c',
      toml: 'toml', ini: 'ini', txt: 'plaintext',
    };
    return map[ext] || 'plaintext';
  };

  return (
    <div className="ep-container">
      {/* Tab Bar */}
      {openTabs.length > 0 && (
        <div className="ep-tab-bar">
          {openTabs.map(path => (
            <div
              key={path}
              className={`ep-tab ${activeTab === path ? 'ep-tab--active' : ''} ${modifiedTabs.has(path) ? 'ep-tab--modified' : ''}`}
              onClick={() => onTabSelect(path)}
              title={path}
            >
              <span className="ep-tab__name">{getTabName(path)}</span>
              {modifiedTabs.has(path) && <span className="ep-tab__dot">●</span>}
              <button
                className="ep-tab__close"
                onClick={(e) => { e.stopPropagation(); onTabClose(path); }}
                title="Close"
              >
                ×
              </button>
            </div>
          ))}
        </div>
      )}

      {/* File Changed Bar */}
      {activeTab && fileChangedBar[activeTab] && (
        <div className="ep-changed-bar">
          <span>File has been changed on disk</span>
          <button onClick={() => onReload(activeTab)} className="ep-changed-bar__btn">Reload</button>
          <button onClick={() => {
            if (onDismissChange) onDismissChange(activeTab);
          }} className="ep-changed-bar__btn ep-changed-bar__btn--dismiss">Dismiss</button>
        </div>
      )}

      {/* Editor */}
      <div className="ep-editor-area">
        {activeContent ? (
          <Editor
            key={activeTab}
            height="100%"
            language={activeContent.language || getLanguageFromPath(activeTab)}
            value={activeContent.content || ''}
            theme="vs-dark"
            onChange={(value) => onContentChange(activeTab, value || '')}
            onMount={handleEditorMount}
            options={{
              minimap: { enabled: true },
              fontSize: 14,
              fontFamily: "'Cascadia Code', 'Fira Code', 'JetBrains Mono', Consolas, monospace",
              fontLigatures: true,
              lineNumbers: 'on',
              renderLineHighlight: 'all',
              bracketPairColorization: { enabled: true },
              autoClosingBrackets: 'always',
              autoClosingQuotes: 'always',
              formatOnPaste: true,
              smoothScrolling: true,
              cursorBlinking: 'smooth',
              cursorSmoothCaretAnimation: 'on',
              scrollBeyondLastLine: false,
              wordWrap: 'off',
              tabSize: 2,
              padding: { top: 8 },
            }}
          />
        ) : (
          <div className="ep-welcome">
            <div className="ep-welcome__icon">
              <svg width="80" height="80" viewBox="0 0 24 24" fill="none" stroke="#4a4a4a" strokeWidth="0.8">
                <path d="M9.4 16.6L4.8 12l4.6-4.6L8 6l-6 6 6 6 1.4-1.4zm5.2 0l4.6-4.6-4.6-4.6L16 6l6 6-6 6-1.4-1.4z" />
              </svg>
            </div>
            <h2 className="ep-welcome__title">ProbeStack IDE</h2>
            <p className="ep-welcome__subtitle">Open a file from the explorer to start editing</p>
            <div className="ep-welcome__shortcuts">
              <div><kbd>Ctrl</kbd> + <kbd>S</kbd> — Save</div>
              <div><kbd>Ctrl</kbd> + <kbd>H</kbd> — Find & Replace</div>
              <div><kbd>Ctrl</kbd> + <kbd>G</kbd> — Go to Line</div>
              <div><kbd>Ctrl</kbd> + <kbd>Shift</kbd> + <kbd>P</kbd> — Command Palette</div>
            </div>
            {onOpenFolder && (
              <div className="ep-welcome__actions">
                <button className="ep-welcome__action-btn" onClick={onOpenFolder}>
                  <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2"><path d="M22 19a2 2 0 0 1-2 2H4a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h5l2 3h9a2 2 0 0 1 2 2z" /></svg>
                  Open Folder...
                </button>
              </div>
            )}
          </div>
        )}
      </div>
    </div>
  );
}
