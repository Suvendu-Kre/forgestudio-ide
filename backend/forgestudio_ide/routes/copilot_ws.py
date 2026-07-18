"""
Copilot WebSocket — Streaming AI chat for the IDE Copilot panel.

Handles real-time chat with multiple AI providers, streaming tokens over WebSocket.
Also provides a REST endpoint for listing available models.
"""
from __future__ import annotations

import asyncio
import json
import logging
from typing import Optional

from fastapi import APIRouter, WebSocket, WebSocketDisconnect

logger = logging.getLogger(__name__)

router = APIRouter()

# Will be initialized in lifespan with API key
_copilot_agent = None


def get_copilot_agent():
    global _copilot_agent
    if _copilot_agent is None:
        from forgestudio_ide.agents.copilot_agent import CopilotAgent
        import os
        api_key = os.environ.get('ANTHROPIC_API_KEY', '')
        groq_api_key = os.environ.get('GROQ_API_KEY', '')
        google_api_key = os.environ.get('GOOGLE_API_KEY', '')
        _copilot_agent = CopilotAgent(
            api_key=api_key,
            groq_api_key=groq_api_key,
            google_api_key=google_api_key,
        )
    return _copilot_agent


@router.get("/api/ide/models")
async def list_models():
    """List available AI models for the Copilot panel."""
    agent = get_copilot_agent()
    return {"models": agent.get_available_models()}


@router.websocket("/ws/copilot")
async def copilot_ws(websocket: WebSocket):
    """WebSocket endpoint for AI Copilot chat.

    Messages from client:
    {
        "type": "chat",
        "message": "explain this code",
        "file_content": "...",      // optional
        "file_path": "src/main.py", // optional
        "selected_text": "...",     // optional
        "action": "explain",        // optional: explain|fix|refactor|comments|tests
        "history": [...]            // optional: conversation history
        "model": "llama-3.3-70b-versatile"  // optional: model ID
    }

    Messages to client:
    - {"type": "token", "data": "..."} — streaming token
    - {"type": "done"} — stream complete
    - {"type": "file_action", "action": "write"|"delete", "path": "...", "status": "success"|"error", "message": "..."} — file operation result
    - {"type": "error", "message": "..."} — error
    """
    await websocket.accept()
    logger.info("Copilot WebSocket connected")

    try:
        while True:
            raw = await websocket.receive_text()

            try:
                msg = json.loads(raw)
            except json.JSONDecodeError:
                await websocket.send_json({"type": "error", "message": "Invalid JSON"})
                continue

            msg_type = msg.get("type", "")

            if msg_type == "ping":
                await websocket.send_json({"type": "pong"})
                continue

            if msg_type == "chat":
                try:
                    agent = get_copilot_agent()

                    # Fetch project context and workspace path
                    project_context = None
                    workspace = None
                    try:
                        from forgestudio_ide.routes.ide import get_workspace
                        from forgestudio_ide.services.project_context import get_project_context_service
                        workspace = get_workspace()
                        if workspace:
                            ctx_service = get_project_context_service()
                            project_context = ctx_service.get_context(workspace)
                    except Exception as ctx_err:
                        logger.debug("Failed to fetch project context: %s", ctx_err)

                    # Stream response with selected model + project context
                    token_count = 0
                    full_response = ""
                    async for token in agent.chat_stream(
                        message=msg.get("message", ""),
                        file_content=msg.get("file_content"),
                        file_path=msg.get("file_path"),
                        selected_text=msg.get("selected_text"),
                        action=msg.get("action"),
                        conversation_history=msg.get("history"),
                        model=msg.get("model"),
                        project_context=project_context,
                    ):
                        token_count += 1
                        full_response += token
                        await websocket.send_json({"type": "token", "data": token})

                    logger.info("Copilot streamed %d tokens, sending done", token_count)
                    await websocket.send_json({"type": "done"})

                    # ── Parse & execute file actions from the response ──
                    from forgestudio_ide.agents.copilot_agent import CopilotAgent as _CA
                    actions = _CA.parse_file_actions(full_response)
                    if actions and workspace:
                        logger.info("Copilot parsed %d file action(s), executing...", len(actions))
                        results = _CA.execute_file_actions(actions, workspace)

                        # Send each result as a file_action event to the client
                        for result in results:
                            await websocket.send_json({
                                "type": "file_action",
                                "action": result["action"],
                                "path": result["path"],
                                "status": result["status"],
                                "message": result.get("message", ""),
                            })

                        # Broadcast file changes via IDE WebSocket so the
                        # file tree, editor tabs, and git status auto-refresh
                        try:
                            from forgestudio_ide.routes.ide_ws import (
                                notify_file_changed,
                                notify_git_fs_changed,
                            )
                            changed_files = [
                                r["path"] for r in results
                                if r["status"] == "success"
                            ]
                            for fp in changed_files:
                                change_type = (
                                    "deleted" if any(
                                        a["action"] == "delete" and a["path"] == fp
                                        for a in actions
                                    ) else "created"
                                )
                                await notify_file_changed(fp, change_type)

                            if changed_files:
                                await notify_git_fs_changed(
                                    changed_files, operation="copilot"
                                )
                        except Exception as notify_err:
                            logger.debug(
                                "Failed to broadcast file changes: %s", notify_err
                            )

                except ValueError as e:
                    await websocket.send_json({
                        "type": "error",
                        "message": str(e),
                    })
                except ImportError as e:
                    await websocket.send_json({
                        "type": "error",
                        "message": f"Missing dependency: {e}",
                    })
                except Exception as e:
                    logger.error("Copilot error: %s", e, exc_info=True)
                    await websocket.send_json({
                        "type": "error",
                        "message": f"AI error: {str(e)[:200]}",
                    })
            else:
                await websocket.send_json({
                    "type": "error",
                    "message": f"Unknown message type: {msg_type}",
                })

    except WebSocketDisconnect:
        pass
    except Exception as e:
        logger.debug("Copilot WebSocket error: %s", e)
    finally:
        logger.info("Copilot WebSocket disconnected")
