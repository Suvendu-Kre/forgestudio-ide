import { useEffect, useRef, useState } from 'react';
import './TerminalPanel.css';

export default function TerminalPanel({ onCollapse, workspacePath }) {
  const containerRef = useRef(null);
  const wsRef = useRef(null);
  const termRef = useRef(null);
  const fitRef = useRef(null);
  const [connected, setConnected] = useState(false);
  const [fallbackInput, setFallbackInput] = useState('');
  const [showFallback, setShowFallback] = useState(true);

  useEffect(() => {
    let destroyed = false;
    let resizeObserver = null;

    async function init() {
      try {
        const [{ Terminal }, { FitAddon }, { WebLinksAddon }] = await Promise.all([
          import('@xterm/xterm'),
          import('@xterm/addon-fit'),
          import('@xterm/addon-web-links'),
        ]);
        await import('@xterm/xterm/css/xterm.css');

        if (destroyed || !containerRef.current) return;

        const term = new Terminal({
          theme: {
            background: '#1e1e1e',
            foreground: '#cccccc',
            cursor: '#ffffff',
            selectionBackground: '#264f78',
            black: '#000000', red: '#cd3131', green: '#0dbc79',
            yellow: '#e5e510', blue: '#2472c8', magenta: '#bc3fbc',
            cyan: '#11a8cd', white: '#e5e5e5',
            brightBlack: '#666666', brightRed: '#f14c4c', brightGreen: '#23d18b',
            brightYellow: '#f5f543', brightBlue: '#3b8eea', brightMagenta: '#d670d6',
            brightCyan: '#29b8db', brightWhite: '#e5e5e5',
          },
          fontFamily: "'Cascadia Code', 'Fira Code', 'JetBrains Mono', Consolas, monospace",
          fontSize: 14,
          lineHeight: 1.2,
          cursorBlink: true,
          cursorStyle: 'block',
          scrollback: 5000,
          allowTransparency: true,
          convertEol: true,
        });

        const fitAddon = new FitAddon();
        term.loadAddon(fitAddon);
        term.loadAddon(new WebLinksAddon());

        termRef.current = term;
        fitRef.current = fitAddon;

        term.open(containerRef.current);

        const fit = () => {
          try {
            if (containerRef.current && !destroyed) fitAddon.fit();
          } catch {}
        };

        requestAnimationFrame(fit);
        setTimeout(fit, 100);
        setTimeout(fit, 300);
        setTimeout(fit, 600);

        // ResizeObserver
        resizeObserver = new ResizeObserver(() => {
          fit();
          const ws = wsRef.current;
          if (ws && ws.readyState === WebSocket.OPEN) {
            try { ws.send(JSON.stringify({ type: 'resize', cols: term.cols, rows: term.rows })); } catch {}
          }
        });
        resizeObserver.observe(containerRef.current);

        // WebSocket
        const proto = window.location.protocol === 'https:' ? 'wss:' : 'ws:';
        const ws = new WebSocket(`${proto}//${window.location.host}/ws/terminal`);
        wsRef.current = ws;

        ws.onopen = () => { if (!destroyed) setConnected(true); };
        ws.onmessage = (event) => {
          try {
            const data = JSON.parse(event.data);
            if (data.type === 'output') term.write(data.data);
            else if (data.type === 'exit') {
              term.write(`\r\n\x1b[1;31m[Process exited with code ${data.code}]\x1b[0m\r\n`);
              if (!destroyed) setConnected(false);
            }
          } catch { term.write(event.data); }
        };
        ws.onclose = () => { if (!destroyed) { setConnected(false); term.write('\r\n\x1b[1;33m[Disconnected]\x1b[0m\r\n'); } };
        ws.onerror = () => { if (!destroyed) setConnected(false); };

        // Forward xterm keyboard input → WebSocket
        term.onData((data) => {
          const currentWs = wsRef.current;
          if (currentWs && currentWs.readyState === WebSocket.OPEN) {
            currentWs.send(JSON.stringify({ type: 'input', data }));
          }
        });

        // Focus terminal
        setTimeout(() => { if (!destroyed) term.focus(); }, 500);

      } catch (err) {
        console.error('[Terminal] Init failed:', err);
      }
    }

    init();

    return () => {
      destroyed = true;
      if (resizeObserver) resizeObserver.disconnect();
      if (wsRef.current) { wsRef.current.close(); wsRef.current = null; }
      if (termRef.current) { termRef.current.dispose(); termRef.current = null; }
    };
  }, []);

  // ── CD to workspace when workspacePath changes ──────────────────────
  // Only cd for absolute paths (server mode). In local mode the browser
  // exposes just the folder name, which the server-side shell can't resolve,
  // so we skip the cd but still show the folder in the header.
  const isAbsolutePath = (p) => /^([a-zA-Z]:[\\/]|[\\/]|\\\\)/.test(p);
  const prevWorkspaceRef = useRef('');
  useEffect(() => {
    if (!workspacePath || !connected) return;
    // Skip if same as previous
    if (workspacePath === prevWorkspaceRef.current) return;
    prevWorkspaceRef.current = workspacePath;

    if (!isAbsolutePath(workspacePath)) return;

    const ws = wsRef.current;
    if (ws && ws.readyState === WebSocket.OPEN) {
      // Send cd command to the terminal
      const cdCmd = `cd "${workspacePath}"\r\n`;
      ws.send(JSON.stringify({ type: 'input', data: cdCmd }));
    }
  }, [workspacePath, connected]);

  // Focus xterm when clicking anywhere in terminal panel
  const handleTerminalClick = () => {
    if (termRef.current) termRef.current.focus();
  };

  // Fallback input: send command via WebSocket
  const handleFallbackSubmit = (e) => {
    e.preventDefault();
    const ws = wsRef.current;
    if (ws && ws.readyState === WebSocket.OPEN && fallbackInput) {
      ws.send(JSON.stringify({ type: 'input', data: fallbackInput + '\r\n' }));
      setFallbackInput('');
    }
  };

  return (
    <div className="tp-container">
      <div className="tp-header">
        <div className="tp-header__tabs">
          <div className="tp-header__tab tp-header__tab--active">
            <span className="tp-header__tab-icon">⬛</span>
            <span>Terminal</span>
          </div>
          {workspacePath && (
            <span className="tp-header__path" title={workspacePath}>
              <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8"><path d="M22 19a2 2 0 0 1-2 2H4a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h5l2 3h9a2 2 0 0 1 2 2z" /></svg>
              <span className="tp-header__path-text">{workspacePath}</span>
            </span>
          )}
        </div>
        <div className="tp-header__actions">
          <button
            className="ide-panel-header__btn"
            onClick={() => setShowFallback(s => !s)}
            title={showFallback ? 'Hide command input' : 'Show command input (use if typing doesn\'t work)'}
            style={{ color: showFallback ? '#e5e510' : '#858585', fontSize: '14px' }}
          >
            ⌨
          </button>
          <span className={`tp-status ${connected ? 'tp-status--connected' : ''}`}>
            {connected ? '●' : '○'}
          </span>
          {onCollapse && (
            <button
              className="ide-panel-header__btn"
              onClick={(e) => { e.stopPropagation(); onCollapse(); }}
              title="Collapse Terminal"
              style={{ color: '#858585' }}
            >
              <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2"><path d="M6 9l6 6 6-6" /></svg>
            </button>
          )}
        </div>
      </div>

      <div
        className="tp-terminal"
        ref={containerRef}
        onClick={handleTerminalClick}
        style={{ cursor: 'text' }}
      />

      {/* Fallback command input — visible when xterm keyboard capture doesn't work */}
      {showFallback && (
        <form className="tp-fallback" onSubmit={handleFallbackSubmit}>
          <span className="tp-fallback__prompt">$</span>
          <input
            type="text"
            className="tp-fallback__input"
            value={fallbackInput}
            onChange={(e) => setFallbackInput(e.target.value)}
            placeholder="Type command and press Enter..."
            autoFocus
            spellCheck={false}
          />
          <button type="submit" className="tp-fallback__send" title="Send">
            ⏎
          </button>
        </form>
      )}
    </div>
  );
}
