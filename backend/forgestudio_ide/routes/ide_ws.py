"""
WebSocket endpoint for IDE real-time event notifications.

Broadcasts events like git_fs_changed, git_clone_complete, git_status_changed,
and file_changed to all connected IDE clients.
"""
from __future__ import annotations

import asyncio
import json
import logging
from typing import Set

from fastapi import APIRouter, WebSocket, WebSocketDisconnect

logger = logging.getLogger(__name__)

router = APIRouter()

# ── Connection Manager ───────────────────────────────────────────────────────
_ide_clients: Set[WebSocket] = set()


async def broadcast_ide_event(event: dict):
    """Broadcast an event to all connected IDE WebSocket clients."""
    dead = set()
    for ws in _ide_clients:
        try:
            await ws.send_json(event)
        except Exception:
            dead.add(ws)
    for ws in dead:
        _ide_clients.discard(ws)


async def notify_git_fs_changed(changed_files: list[str], operation: str = "pull"):
    """Notify clients that files changed due to a git operation."""
    await broadcast_ide_event({
        "type": "git_fs_changed",
        "files": changed_files,
        "operation": operation,
    })


async def notify_git_clone_complete(path: str, repo: str):
    """Notify clients that a git clone completed."""
    await broadcast_ide_event({
        "type": "git_clone_complete",
        "path": path,
        "repo": repo,
    })


async def notify_git_status_changed():
    """Notify clients that git status may have changed."""
    await broadcast_ide_event({
        "type": "git_status_changed",
    })


async def notify_file_changed(path: str, change_type: str = "modified"):
    """Notify clients that a file was changed (e.g. saved by another session)."""
    await broadcast_ide_event({
        "type": "file_changed",
        "path": path,
        "change_type": change_type,
    })


@router.websocket("/ws/ide")
async def ide_ws(websocket: WebSocket):
    """WebSocket endpoint for IDE real-time event notifications."""
    await websocket.accept()
    _ide_clients.add(websocket)
    logger.info("IDE WebSocket client connected (total: %d)", len(_ide_clients))

    try:
        while True:
            try:
                msg = await asyncio.wait_for(websocket.receive_text(), timeout=120)
                # Handle ping/pong keep-alive
                try:
                    data = json.loads(msg)
                    if data.get("type") == "ping":
                        await websocket.send_json({"type": "pong"})
                except (json.JSONDecodeError, TypeError):
                    pass
            except asyncio.TimeoutError:
                # Send ping to keep connection alive
                try:
                    await websocket.send_json({"type": "ping"})
                except Exception:
                    break
    except WebSocketDisconnect:
        pass
    except Exception as e:
        logger.debug("IDE WebSocket error: %s", e)
    finally:
        _ide_clients.discard(websocket)
        logger.info("IDE WebSocket client disconnected (total: %d)", len(_ide_clients))
