"""
Terminal WebSocket — shell access for the IDE.

Uses pywinpty (ConPTY) on Windows for full interactive terminal support
(Tab completion, Ctrl+C, colored output, resize).
Falls back to subprocess.Popen if pywinpty is unavailable.
"""
from __future__ import annotations

import asyncio
import json
import logging
import os
import subprocess
import sys
import threading
from typing import Dict, Optional

from fastapi import APIRouter, WebSocket, WebSocketDisconnect

logger = logging.getLogger(__name__)

router = APIRouter()

# ── Try to import pywinpty for ConPTY support ────────────────────────────────
_HAS_WINPTY = False
if sys.platform == "win32":
    try:
        from winpty import PtyProcess  # pywinpty
        _HAS_WINPTY = True
        logger.info("pywinpty available — ConPTY terminal enabled")
    except ImportError:
        logger.warning("pywinpty not installed — falling back to basic pipes")


# ── ConPTY-based Terminal Session (Windows) ──────────────────────────────────

class ConPtySession:
    """Terminal session using Windows ConPTY via pywinpty.
    
    Provides full interactive terminal with Tab completion, Ctrl+C,
    colored output, and resize support.
    """

    def __init__(self, cwd: str | None = None, cols: int = 120, rows: int = 30):
        self.cwd = cwd or os.getcwd()
        self.cols = cols
        self.rows = rows
        self.pty: Optional[PtyProcess] = None
        self._alive = False
        self._output_queue: asyncio.Queue = asyncio.Queue()
        self._reader_thread: Optional[threading.Thread] = None

    def start(self):
        """Start the ConPTY shell process."""
        shell = "powershell.exe"
        self.pty = PtyProcess.spawn(
            shell,
            cwd=self.cwd,
            dimensions=(self.rows, self.cols),
        )
        self._alive = True
        logger.info("ConPTY session started (PID=%s)", self.pty.pid)

        # Start reader thread to read PTY output
        self._reader_thread = threading.Thread(
            target=self._read_loop, daemon=True
        )
        self._reader_thread.start()

    def _read_loop(self):
        """Read PTY output in a thread and put data into the async queue."""
        try:
            while self._alive and self.pty and self.pty.isalive():
                try:
                    data = self.pty.read(4096)
                    if data:
                        try:
                            self._output_queue.put_nowait(data)
                        except Exception:
                            pass
                except EOFError:
                    break
                except Exception as e:
                    if self._alive:
                        logger.debug("ConPTY read error: %s", e)
                    break
        finally:
            self._alive = False
            try:
                self._output_queue.put_nowait(None)  # Signal EOF
            except Exception:
                pass

    def write(self, data: str):
        """Write data to the PTY (keystrokes, commands, signals)."""
        if self.pty and self._alive:
            try:
                self.pty.write(data)
            except (EOFError, OSError):
                self._alive = False

    def resize(self, rows: int, cols: int):
        """Resize the PTY terminal."""
        if self.pty and self._alive:
            try:
                self.pty.setwinsize(rows, cols)
                self.rows = rows
                self.cols = cols
            except Exception as e:
                logger.debug("ConPTY resize error: %s", e)

    @property
    def alive(self) -> bool:
        return self._alive and self.pty is not None and self.pty.isalive()

    @property
    def returncode(self) -> int:
        if self.pty:
            try:
                return self.pty.exitstatus() if not self.pty.isalive() else -1
            except Exception:
                return -1
        return -1

    def kill(self):
        """Terminate the ConPTY process."""
        self._alive = False
        if self.pty:
            try:
                if self.pty.isalive():
                    self.pty.terminate()
            except Exception:
                pass


# ── Fallback Pipe-based Terminal Session ─────────────────────────────────────

class PipeSession:
    """Fallback terminal session using subprocess.Popen with pipes.
    
    Does NOT support Tab completion or proper Ctrl+C handling.
    Used when pywinpty is not available.
    """

    def __init__(self, cwd: str | None = None):
        self.process: Optional[subprocess.Popen] = None
        self.cwd = cwd or os.getcwd()
        self._alive = False
        self._output_queue: asyncio.Queue = asyncio.Queue()
        self._reader_thread: Optional[threading.Thread] = None

    def start(self):
        """Start the shell subprocess."""
        if sys.platform == "win32":
            shell = "powershell.exe"
            self.process = subprocess.Popen(
                [shell, "-NoLogo", "-NoProfile", "-NoExit"],
                stdin=subprocess.PIPE,
                stdout=subprocess.PIPE,
                stderr=subprocess.STDOUT,
                cwd=self.cwd,
                bufsize=0,
                creationflags=subprocess.CREATE_NO_WINDOW,
            )
        else:
            shell = os.environ.get("SHELL", "/bin/bash")
            self.process = subprocess.Popen(
                [shell, "-i"],
                stdin=subprocess.PIPE,
                stdout=subprocess.PIPE,
                stderr=subprocess.STDOUT,
                cwd=self.cwd,
                bufsize=0,
            )
        self._alive = True
        logger.info("Pipe session started (PID=%s)", self.process.pid)

        self._reader_thread = threading.Thread(
            target=self._read_loop, daemon=True
        )
        self._reader_thread.start()

    def _read_loop(self):
        """Read stdout in a thread and put data into the async queue."""
        try:
            while self._alive and self.process and self.process.stdout:
                data = self.process.stdout.read(4096)
                if not data:
                    break
                text = data.decode("utf-8", errors="replace")
                try:
                    self._output_queue.put_nowait(text)
                except Exception:
                    pass
        except Exception as e:
            logger.debug("Pipe reader error: %s", e)
        finally:
            self._alive = False
            try:
                self._output_queue.put_nowait(None)
            except Exception:
                pass

    def write(self, data: str):
        """Write data to stdin."""
        if self.process and self.process.stdin and self._alive:
            try:
                self.process.stdin.write(data.encode("utf-8"))
                self.process.stdin.flush()
            except (BrokenPipeError, OSError):
                self._alive = False

    def resize(self, rows: int, cols: int):
        """Resize not supported in pipe mode."""
        pass

    @property
    def alive(self) -> bool:
        return self._alive and self.process is not None and self.process.poll() is None

    @property
    def returncode(self) -> int:
        if self.process:
            rc = self.process.returncode
            return rc if rc is not None else -1
        return -1

    def kill(self):
        """Terminate the process."""
        self._alive = False
        if self.process:
            try:
                self.process.terminate()
                self.process.wait(timeout=5)
            except Exception:
                try:
                    self.process.kill()
                except Exception:
                    pass


# ── Factory ──────────────────────────────────────────────────────────────────

def create_session(cwd: str | None = None, cols: int = 120, rows: int = 30):
    """Create the best available terminal session for this platform."""
    if _HAS_WINPTY:
        return ConPtySession(cwd=cwd, cols=cols, rows=rows)
    return PipeSession(cwd=cwd)


# ── Active sessions ──────────────────────────────────────────────────────────
_sessions: Dict[str, object] = {}
_session_counter = 0


@router.websocket("/ws/terminal")
async def terminal_ws(websocket: WebSocket):
    """WebSocket endpoint for terminal access.

    Messages from client:
    - {"type": "input", "data": "..."} — send keystrokes
    - {"type": "resize", "cols": N, "rows": N} — resize
    - {"type": "ping"} — keep-alive

    Messages to client:
    - {"type": "output", "data": "..."} — terminal output
    - {"type": "exit", "code": N} — process exited
    """
    global _session_counter
    await websocket.accept()

    _session_counter += 1
    session_id = f"term-{_session_counter}"

    # Determine cwd from IDE workspace
    try:
        from forgestudio_ide.routes.ide import get_workspace
        cwd = get_workspace()
    except Exception:
        cwd = os.getcwd()

    session = create_session(cwd=cwd)
    _sessions[session_id] = session

    loop = asyncio.get_event_loop()

    try:
        # Start the process
        await loop.run_in_executor(None, session.start)

        backend_type = "ConPTY" if _HAS_WINPTY else "Pipe"
        await websocket.send_json({
            "type": "output",
            "data": f"\r\n\x1b[1;36m[ForgeStudio Terminal — {backend_type}]\x1b[0m Connected to {cwd}\r\n\r\n",
        })

        # Reader task: drain the output queue and send to WebSocket
        async def reader():
            while session.alive:
                try:
                    text = await asyncio.wait_for(session._output_queue.get(), timeout=0.1)
                    if text is None:
                        break  # EOF
                    await websocket.send_json({"type": "output", "data": text})
                except asyncio.TimeoutError:
                    continue
                except Exception:
                    break

            # Process exited
            code = session.returncode
            try:
                await websocket.send_json({"type": "exit", "code": code})
            except Exception:
                pass

        reader_task = asyncio.create_task(reader())

        # Writer loop: read WebSocket messages and write to process
        try:
            while True:
                raw = await websocket.receive_text()
                try:
                    msg = json.loads(raw)
                except json.JSONDecodeError:
                    await loop.run_in_executor(None, session.write, raw)
                    continue

                msg_type = msg.get("type", "")
                if msg_type == "input":
                    data = msg.get("data", "")
                    await loop.run_in_executor(None, session.write, data)
                elif msg_type == "resize":
                    cols = msg.get("cols", 120)
                    rows = msg.get("rows", 30)
                    await loop.run_in_executor(None, session.resize, rows, cols)
                elif msg_type == "ping":
                    await websocket.send_json({"type": "pong"})
        except WebSocketDisconnect:
            pass
        except Exception as e:
            logger.debug("Terminal WS error: %s", e)
        finally:
            reader_task.cancel()
            try:
                await reader_task
            except asyncio.CancelledError:
                pass

    finally:
        session.kill()
        _sessions.pop(session_id, None)
        logger.info("Terminal session %s closed", session_id)
