import { useState, useCallback, useRef, useEffect } from 'react';
import './CopilotPanel.css';

const ACTIONS = [
  { id: 'explain', label: 'Explain', icon: '💡' },
  { id: 'fix', label: 'Fix', icon: '🔧' },
  { id: 'refactor', label: 'Refactor', icon: '♻️' },
  { id: 'comments', label: 'Comments', icon: '📝' },
  { id: 'tests', label: 'Tests', icon: '🧪' },
];

// Fallback models if API fetch fails
const FALLBACK_MODELS = [
  { id: 'llama-3.3-70b-versatile', name: 'Llama 3.3 70B', provider: 'groq', free: true, available: true },
  { id: 'llama-3.1-8b-instant', name: 'Llama 3.1 8B', provider: 'groq', free: true, available: true },
  { id: 'mixtral-8x7b-32768', name: 'Mixtral 8x7B', provider: 'groq', free: true, available: true },
  { id: 'gemma2-9b-it', name: 'Gemma 2 9B', provider: 'groq', free: true, available: true },
  { id: 'gemini-2.0-flash', name: 'Gemini 2.0 Flash', provider: 'google', free: true, available: true },
  { id: 'gemini-2.5-flash-preview-05-20', name: 'Gemini 2.5 Flash', provider: 'google', free: true, available: true },
  { id: 'claude-sonnet-4-20250514', name: 'Claude Sonnet 4', provider: 'anthropic', free: false, available: false },
  { id: 'claude-haiku-4-20250514', name: 'Claude Haiku 4', provider: 'anthropic', free: false, available: false },
];

// Markers the backend emits for autonomous file operations.
const FILE_WRITE_RE = /<<<FILE_WRITE:path=(.+?)>>>\s*\n([\s\S]*?)<<<END_FILE>>>/g;
const FILE_DELETE_RE = /<<<FILE_DELETE:path=(.+?)>>>/g;

export default function CopilotPanel({ activeFile, fileContent, onApplyDiff, onCollapse, onFilesChanged, fsMode = 'server', onLocalWrite, onLocalDelete }) {
  const [messages, setMessages] = useState([]);
  const [input, setInput] = useState('');
  const [streaming, setStreaming] = useState(false);
  const [error, setError] = useState(null);
  const [models, setModels] = useState(FALLBACK_MODELS);
  const [selectedModel, setSelectedModel] = useState('llama-3.3-70b-versatile');
  const [showModelDropdown, setShowModelDropdown] = useState(false);
  // fileActions: { [messageIndex]: [ {action, path, status, message}, ... ] }
  const [fileActions, setFileActions] = useState({});
  const wsRef = useRef(null);
  const messagesEndRef = useRef(null);
  const inputRef = useRef(null);
  const streamBufferRef = useRef('');
  const dropdownRef = useRef(null);
  // Ref to avoid stale closure in connectWs (which has [] deps)
  const onFilesChangedRef = useRef(onFilesChanged);
  // Local-mode refs (also to avoid stale closures inside connectWs)
  const fsModeRef = useRef(fsMode);
  const onLocalWriteRef = useRef(onLocalWrite);
  const onLocalDeleteRef = useRef(onLocalDelete);

  // ── Fetch Available Models ──────────────────────────────────────────
  useEffect(() => {
    (async () => {
      try {
        const res = await fetch('/api/ide/models');
        const data = await res.json();
        if (data.models && data.models.length > 0) {
          setModels(data.models);
          // Auto-select the first available model
          const firstAvailable = data.models.find(m => m.available);
          if (firstAvailable) {
            setSelectedModel(firstAvailable.id);
          }
        }
      } catch (err) {
        console.warn('Failed to fetch models, using fallbacks:', err);
      }
    })();
  }, []);

  // Keep the refs in sync with the latest callbacks/props
  useEffect(() => {
    onFilesChangedRef.current = onFilesChanged;
    fsModeRef.current = fsMode;
    onLocalWriteRef.current = onLocalWrite;
    onLocalDeleteRef.current = onLocalDelete;
  }, [onFilesChanged, fsMode, onLocalWrite, onLocalDelete]);

  // ── Apply parsed FILE_WRITE/FILE_DELETE actions to the local folder ─
  // In local mode the backend's server-side execution targets the pod, not
  // the user's machine, so we re-apply the actions here via the File System
  // Access API and surface the results as chips on the given message.
  const applyLocalFileActions = useCallback(async (content, msgIdx) => {
    const writes = [...content.matchAll(FILE_WRITE_RE)];
    const deletes = [...content.matchAll(FILE_DELETE_RE)];
    if (writes.length === 0 && deletes.length === 0) return;

    const results = [];
    for (const m of writes) {
      const path = m[1].trim();
      const code = m[2];
      try {
        await onLocalWriteRef.current?.(path, code);
        results.push({ action: 'write', path, status: 'success' });
      } catch (err) {
        results.push({ action: 'write', path, status: 'error', message: String(err?.message || err) });
      }
    }
    for (const m of deletes) {
      const path = m[1].trim();
      try {
        await onLocalDeleteRef.current?.(path);
        results.push({ action: 'delete', path, status: 'success' });
      } catch (err) {
        results.push({ action: 'delete', path, status: 'error', message: String(err?.message || err) });
      }
    }
    setFileActions(fa => ({
      ...fa,
      [msgIdx]: [...(fa[msgIdx] || []), ...results],
    }));
  }, []);

  // ── Close dropdown on outside click ─────────────────────────────────
  useEffect(() => {
    const handleClickOutside = (e) => {
      if (dropdownRef.current && !dropdownRef.current.contains(e.target)) {
        setShowModelDropdown(false);
      }
    };
    document.addEventListener('mousedown', handleClickOutside);
    return () => document.removeEventListener('mousedown', handleClickOutside);
  }, []);

  // ── WebSocket Connection with Auto-Reconnect ─────────────────────
  const reconnectAttempts = useRef(0);
  const reconnectTimer = useRef(null);
  const MAX_RECONNECT = 10;

  const connectWs = useCallback(() => {
    // Close any existing connection first (prevents duplicates from StrictMode)
    if (wsRef.current) {
      try { wsRef.current.close(); } catch {}
      wsRef.current = null;
    }

    const protocol = window.location.protocol === 'https:' ? 'wss:' : 'ws:';
    const ws = new WebSocket(`${protocol}//${window.location.host}/ws/copilot`);
    wsRef.current = ws;

    ws.onopen = () => {
      reconnectAttempts.current = 0;
      setError(null);
    };

    ws.onmessage = (event) => {
      // Ignore messages from stale connections
      if (ws !== wsRef.current) return;
      try {
        const data = JSON.parse(event.data);
        if (data.type === 'token') {
          streamBufferRef.current += data.data;
          setMessages(prev => {
            const next = [...prev];
            const last = next[next.length - 1];
            if (last && last.role === 'assistant' && last.streaming) {
              next[next.length - 1] = { ...last, content: streamBufferRef.current };
            }
            return next;
          });
        } else if (data.type === 'done') {
          setStreaming(false);
          const finalContent = streamBufferRef.current;
          setMessages(prev => {
            const next = [...prev];
            const idx = next.length - 1;
            const last = next[idx];
            if (last && last.role === 'assistant') {
              next[idx] = { ...last, streaming: false };
            }
            // In local mode, apply the AI's file operations to the user's
            // machine (the backend only touched the pod workspace).
            if (fsModeRef.current === 'local' && finalContent) {
              applyLocalFileActions(finalContent, idx);
            }
            return next;
          });
          streamBufferRef.current = '';
        } else if (data.type === 'file_action') {
          // Server-side file actions target the pod workspace; in local mode
          // we apply and report our own results instead (see 'done' handler).
          if (fsModeRef.current === 'local') return;
          // Collect file operation results for the latest assistant message
          setMessages(prev => {
            const lastAssistantIdx = prev.length - 1;
            setFileActions(fa => {
              const existing = fa[lastAssistantIdx] || [];
              return {
                ...fa,
                [lastAssistantIdx]: [...existing, {
                  action: data.action,
                  path: data.path,
                  status: data.status,
                  message: data.message || '',
                }],
              };
            });
            return prev;
          });
          // Notify parent so file tree refreshes
          if (data.status === 'success' && onFilesChangedRef.current) {
            onFilesChangedRef.current();
          }
        } else if (data.type === 'error') {
          setStreaming(false);
          setError(data.message);
          streamBufferRef.current = '';
        }
      } catch { }
    };

    ws.onerror = () => {
      // Error is handled by onclose — just set visual indicator
    };

    ws.onclose = () => {
      // Only reconnect if this is still the active connection
      if (ws !== wsRef.current) return;
      if (reconnectAttempts.current < MAX_RECONNECT) {
        const delay = Math.min(1000 * Math.pow(2, reconnectAttempts.current), 30000);
        reconnectAttempts.current += 1;
        setError(`Copilot disconnected. Reconnecting... (${reconnectAttempts.current}/${MAX_RECONNECT})`);
        reconnectTimer.current = setTimeout(connectWs, delay);
      } else {
        setError('Copilot connection lost. Click Reconnect to try again.');
      }
    };
  }, [applyLocalFileActions]);

  const manualReconnect = useCallback(() => {
    reconnectAttempts.current = 0;
    setError(null);
    if (wsRef.current) {
      try { wsRef.current.close(); } catch {}
    }
    if (reconnectTimer.current) clearTimeout(reconnectTimer.current);
    connectWs();
  }, [connectWs]);

  useEffect(() => {
    connectWs();
    // Capture the WS instance created by this mount's connectWs call
    const wsCreated = wsRef.current;
    return () => {
      if (reconnectTimer.current) clearTimeout(reconnectTimer.current);
      reconnectAttempts.current = MAX_RECONNECT; // prevent reconnect after unmount
      // Only close if this is still the active connection (not replaced by StrictMode re-mount)
      if (wsRef.current === wsCreated && wsCreated) {
        wsCreated.close();
      }
    };
  }, [connectWs]);

  // Auto-scroll to bottom
  useEffect(() => {
    messagesEndRef.current?.scrollIntoView({ behavior: 'smooth' });
  }, [messages]);

  // ── Send Message ────────────────────────────────────────────────────
  const sendMessage = useCallback((text, action = null) => {
    const ws = wsRef.current;
    if (!ws || ws.readyState !== WebSocket.OPEN) {
      setError('Not connected to AI. Please refresh.');
      return;
    }

    const userMsg = action ? `${ACTIONS.find(a => a.id === action)?.label || action}: ${text || 'current code'}` : text;
    setMessages(prev => [...prev, { role: 'user', content: userMsg }]);

    // Add streaming assistant placeholder
    streamBufferRef.current = '';
    setMessages(prev => [...prev, { role: 'assistant', content: '', streaming: true }]);
    setStreaming(true);
    setError(null);

    // Build conversation history for context
    const history = messages
      .filter(m => !m.streaming)
      .map(m => ({ role: m.role, content: m.content }));

    ws.send(JSON.stringify({
      type: 'chat',
      message: text || '',
      file_content: fileContent || '',
      file_path: activeFile || '',
      action: action,
      history: history,
      model: selectedModel,
    }));

    setInput('');
  }, [messages, fileContent, activeFile, selectedModel]);

  const handleSubmit = useCallback((e) => {
    e.preventDefault();
    if (!input.trim() || streaming) return;
    sendMessage(input.trim());
  }, [input, streaming, sendMessage]);

  const handleAction = useCallback((actionId) => {
    if (streaming) return;
    sendMessage('', actionId);
  }, [streaming, sendMessage]);

  // ── Model Info ──────────────────────────────────────────────────────
  const currentModel = models.find(m => m.id === selectedModel);
  const currentModelName = currentModel?.name || 'Select Model';

  // Group models by provider
  const groupedModels = models.reduce((acc, m) => {
    const group = m.provider;
    if (!acc[group]) acc[group] = [];
    acc[group].push(m);
    return acc;
  }, {});

  const providerLabels = {
    groq: '⚡ Groq (Free)',
    google: '🌐 Google (Free)',
    anthropic: '🟣 Anthropic',
  };
  const providerOrder = ['groq', 'google', 'anthropic'];

  // ── Render Message ──────────────────────────────────────────────────
  const renderContent = (content) => {
    // Strip raw FILE_WRITE / FILE_DELETE action markers from the displayed content
    // These are executed by the backend; we show clean indicators instead
    let cleaned = content.replace(
      /<<<FILE_WRITE:path=(.+?)>>>\s*\n([\s\S]*?)<<<END_FILE>>>/g,
      (_match, path, code) => `📄 **Writing file:** \`${path}\`\n\`\`\`\n${code}\n\`\`\``
    );
    cleaned = cleaned.replace(
      /<<<FILE_DELETE:path=(.+?)>>>/g,
      (_match, path) => `🗑️ **Deleting file:** \`${path}\``
    );

    // Simple markdown-like rendering for code blocks
    const parts = cleaned.split(/(```[\s\S]*?```)/g);
    return parts.map((part, i) => {
      if (part.startsWith('```') && part.endsWith('```')) {
        const lines = part.slice(3, -3);
        const firstNewline = lines.indexOf('\n');
        const lang = firstNewline > 0 ? lines.slice(0, firstNewline).trim() : '';
        const code = firstNewline > 0 ? lines.slice(firstNewline + 1) : lines;
        return (
          <div key={i} className="cp-code-block">
            {lang && <div className="cp-code-block__lang">{lang}</div>}
            <pre><code>{code}</code></pre>
            {activeFile && onApplyDiff && (
              <button
                className="cp-code-block__apply"
                onClick={() => onApplyDiff(activeFile, code)}
                title="Apply this code to the current file"
              >
                Apply Changes
              </button>
            )}
          </div>
        );
      }
      // Replace inline code
      return (
        <span key={i}>
          {part.split(/(`[^`]+`)/g).map((seg, j) => {
            if (seg.startsWith('`') && seg.endsWith('`')) {
              return <code key={j} className="cp-inline-code">{seg.slice(1, -1)}</code>;
            }
            // Handle bold text (**text**)
            return seg.split(/(\*\*[^*]+\*\*)/g).map((boldSeg, k) => {
              if (boldSeg.startsWith('**') && boldSeg.endsWith('**')) {
                return <strong key={`${j}-${k}`}>{boldSeg.slice(2, -2)}</strong>;
              }
              return boldSeg;
            });
          })}
        </span>
      );
    });
  };

  return (
    <div className="cp-container">
      {/* Header */}
      <div className="cp-header">
        <span className="cp-header__icon">✨</span>
        <span className="cp-header__title">FORGE COPILOT</span>

        {/* Model Selector Dropdown */}
        <div className="cp-model-selector" ref={dropdownRef}>
          <button
            className="cp-model-selector__trigger"
            onClick={() => setShowModelDropdown(prev => !prev)}
            title="Select AI model"
          >
            <span className="cp-model-selector__name">{currentModelName}</span>
            {currentModel?.free && <span className="cp-model-selector__badge">FREE</span>}
            <svg width="10" height="10" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.5">
              <path d="M6 9l6 6 6-6" />
            </svg>
          </button>

          {showModelDropdown && (
            <div className="cp-model-dropdown">
              <div className="cp-model-dropdown__header">Select Model</div>
              {providerOrder.map(provider => {
                const group = groupedModels[provider];
                if (!group || group.length === 0) return null;
                return (
                  <div key={provider} className="cp-model-dropdown__group">
                    <div className="cp-model-dropdown__group-label">{providerLabels[provider] || provider}</div>
                    {group.map(m => (
                      <button
                        key={m.id}
                        className={`cp-model-dropdown__item ${selectedModel === m.id ? 'cp-model-dropdown__item--active' : ''} ${!m.available ? 'cp-model-dropdown__item--disabled' : ''}`}
                        onClick={() => {
                          if (m.available) {
                            setSelectedModel(m.id);
                            setShowModelDropdown(false);
                          }
                        }}
                        disabled={!m.available}
                        title={m.available ? m.description : `${m.description} — API key not configured`}
                      >
                        <div className="cp-model-dropdown__item-info">
                          <span className="cp-model-dropdown__item-name">{m.name}</span>
                          {m.free && <span className="cp-model-dropdown__item-badge">FREE</span>}
                          {!m.available && <span className="cp-model-dropdown__item-badge cp-model-dropdown__item-badge--key">NO KEY</span>}
                        </div>
                        <span className="cp-model-dropdown__item-desc">{m.description}</span>
                        {selectedModel === m.id && (
                          <svg className="cp-model-dropdown__check" width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="#4ec9b0" strokeWidth="2.5">
                            <path d="M20 6L9 17l-5-5" />
                          </svg>
                        )}
                      </button>
                    ))}
                  </div>
                );
              })}
            </div>
          )}
        </div>

        {onCollapse && (
          <button
            className="ide-panel-header__btn"
            onClick={onCollapse}
            title="Collapse Copilot"
            style={{ marginLeft: '4px', color: '#858585' }}
          >
            <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2"><path d="M9 18l6-6-6-6" /></svg>
          </button>
        )}
      </div>

      {/* Actions Bar */}
      <div className="cp-actions">
        {ACTIONS.map(action => (
          <button
            key={action.id}
            className="cp-action-btn"
            onClick={() => handleAction(action.id)}
            disabled={streaming || !fileContent}
            title={`${action.label} current code`}
          >
            <span>{action.icon}</span>
            <span>{action.label}</span>
          </button>
        ))}
      </div>

      {/* Messages */}
      <div className="cp-messages">
        {messages.length === 0 && (
          <div className="cp-empty">
            <span className="cp-empty__icon">🤖</span>
            <p>Ask me anything about your code!</p>
            <p className="cp-empty__hint">Or use the quick actions above</p>
          </div>
        )}
        {messages.map((msg, i) => (
          <div key={i} className={`cp-message cp-message--${msg.role}`}>
            <div className="cp-message__avatar">
              {msg.role === 'user' ? '👤' : '✨'}
            </div>
            <div className="cp-message__content">
              {msg.streaming && !msg.content ? (
                <div className="cp-typing">
                  <span /><span /><span />
                </div>
              ) : (
                <div className="cp-message__text">{renderContent(msg.content)}</div>
              )}
              {/* File action status chips */}
              {fileActions[i] && fileActions[i].length > 0 && (
                <div className="cp-file-actions">
                  {fileActions[i].map((fa, j) => (
                    <div
                      key={j}
                      className={`cp-file-action cp-file-action--${fa.status}`}
                    >
                      <span className="cp-file-action__icon">
                        {fa.status === 'success'
                          ? (fa.action === 'delete' ? '🗑️' : '✅')
                          : '❌'}
                      </span>
                      <span className="cp-file-action__text">
                        {fa.status === 'success'
                          ? `${fa.action === 'delete' ? 'Deleted' : 'Created'} `
                          : 'Failed: '}
                        <code>{fa.path}</code>
                      </span>
                    </div>
                  ))}
                </div>
              )}
            </div>
          </div>
        ))}
        {error && (
          <div className="cp-error">
            <span>⚠️</span>
            <span>{error}</span>
            <button className="cp-error__reconnect" onClick={manualReconnect}>Reconnect</button>
          </div>
        )}
        <div ref={messagesEndRef} />
      </div>

      {/* Input */}
      <form className="cp-input-form" onSubmit={handleSubmit}>
        <div className="cp-input-wrapper">
          <input
            ref={inputRef}
            className="cp-input"
            value={input}
            onChange={(e) => setInput(e.target.value)}
            placeholder={streaming ? 'AI is thinking...' : 'Ask about your code...'}
            disabled={streaming}
          />
          <button
            type="submit"
            className="cp-send-btn"
            disabled={!input.trim() || streaming}
          >
            <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2">
              <path d="M22 2L11 13M22 2l-7 20-4-9-9-4 20-7z" />
            </svg>
          </button>
        </div>
        {activeFile && (
          <div className="cp-context-file">
            <span>📎</span>
            <span>{activeFile.split('/').pop()}</span>
          </div>
        )}
      </form>
    </div>
  );
}
