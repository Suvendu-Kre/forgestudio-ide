"""
Copilot Agent — Multi-provider AI coding assistant.

Supports Anthropic (Claude), Groq (Llama/Mixtral), and Google Gemini.
Designed to be swappable to LangGraph when needed.
Supports real file-system tool-use via structured action blocks.
"""
from __future__ import annotations

import asyncio
import logging
import re
from pathlib import Path
from typing import AsyncGenerator, Optional

logger = logging.getLogger(__name__)


# ── Model Registry ────────────────────────────────────────────────────
AVAILABLE_MODELS = [
    # Anthropic
    {
        "id": "claude-sonnet-4-20250514",
        "name": "Claude Sonnet 4",
        "provider": "anthropic",
        "free": False,
        "description": "Most capable Claude model for complex coding tasks",
    },
    {
        "id": "claude-haiku-4-20250514",
        "name": "Claude Haiku 4",
        "provider": "anthropic",
        "free": False,
        "description": "Fast & affordable Claude model",
    },
    # Groq (free tier available)
    {
        "id": "llama-3.3-70b-versatile",
        "name": "Llama 3.3 70B",
        "provider": "groq",
        "free": True,
        "description": "Meta's powerful open-source model via Groq",
    },
    {
        "id": "llama-3.1-8b-instant",
        "name": "Llama 3.1 8B",
        "provider": "groq",
        "free": True,
        "description": "Fast & lightweight Llama model via Groq",
    },
    {
        "id": "mixtral-8x7b-32768",
        "name": "Mixtral 8x7B",
        "provider": "groq",
        "free": True,
        "description": "Mistral's MoE model via Groq",
    },
    {
        "id": "gemma2-9b-it",
        "name": "Gemma 2 9B",
        "provider": "groq",
        "free": True,
        "description": "Google's Gemma 2 via Groq",
    },
    # Google Gemini (free tier available)
    {
        "id": "gemini-2.0-flash",
        "name": "Gemini 2.0 Flash",
        "provider": "google",
        "free": True,
        "description": "Google's fast Gemini model (free tier)",
    },
    {
        "id": "gemini-2.5-flash-preview-05-20",
        "name": "Gemini 2.5 Flash",
        "provider": "google",
        "free": True,
        "description": "Latest Gemini Flash preview (free tier)",
    },
]


def get_model_info(model_id: str) -> dict | None:
    """Get model info by ID."""
    for m in AVAILABLE_MODELS:
        if m["id"] == model_id:
            return m
    return None


def get_available_models(api_keys: dict) -> list[dict]:
    """Return models that have valid API keys configured."""
    result = []
    for m in AVAILABLE_MODELS:
        has_key = False
        if m["provider"] == "anthropic" and api_keys.get("anthropic"):
            has_key = True
        elif m["provider"] == "groq" and api_keys.get("groq"):
            has_key = True
        elif m["provider"] == "google" and api_keys.get("google"):
            has_key = True
        result.append({**m, "available": has_key})
    return result


class CopilotAgent:
    """AI coding assistant that can explain, fix, refactor, and generate code."""

    def __init__(
        self,
        api_key: str | None = None,
        groq_api_key: str | None = None,
        google_api_key: str | None = None,
        model: str = "claude-sonnet-4-20250514",
    ):
        self.api_keys = {
            "anthropic": api_key or "",
            "groq": groq_api_key or "",
            "google": google_api_key or "",
        }
        self.default_model = model
        self._clients = {}
        logger.info("CopilotAgent initialised (default_model=%s)", model)

    def _get_anthropic_client(self):
        """Lazy-init the Anthropic client."""
        if "anthropic" not in self._clients:
            key = self.api_keys.get("anthropic")
            if not key:
                raise ValueError("Anthropic API key not configured. Set ANTHROPIC_API_KEY in .env")
            try:
                # pyrefly: ignore [missing-import]
                import anthropic
                self._clients["anthropic"] = anthropic.Anthropic(api_key=key)
            except ImportError:
                raise ImportError("anthropic package not installed. Run: pip install anthropic")
        return self._clients["anthropic"]

    def _get_groq_client(self):
        """Lazy-init the async Groq client."""
        if "groq" not in self._clients:
            key = self.api_keys.get("groq")
            if not key:
                raise ValueError("Groq API key not configured. Set GROQ_API_KEY in .env (free at console.groq.com)")
            try:
                # pyrefly: ignore [missing-import]
                from groq import AsyncGroq
                self._clients["groq"] = AsyncGroq(api_key=key)
            except ImportError:
                raise ImportError("groq package not installed. Run: pip install groq")
        return self._clients["groq"]

    def _get_google_client(self):
        """Lazy-init the Google Gemini client."""
        if "google" not in self._clients:
            key = self.api_keys.get("google")
            if not key:
                raise ValueError("Google API key not configured. Set GOOGLE_API_KEY in .env (free at aistudio.google.com)")
            try:
                # pyrefly: ignore [missing-import]
                import google.generativeai as genai
                genai.configure(api_key=key)
                self._clients["google"] = genai
            except ImportError:
                raise ImportError("google-generativeai package not installed. Run: pip install google-generativeai")
        return self._clients["google"]

    def _resolve_model(self, model_id: str | None) -> tuple[str, str]:
        """Resolve model ID to (provider, model_id)."""
        mid = model_id or self.default_model
        info = get_model_info(mid)
        if info:
            return info["provider"], mid
        # Fallback: guess provider from model name
        if "claude" in mid.lower():
            return "anthropic", mid
        if "llama" in mid.lower() or "mixtral" in mid.lower() or "gemma" in mid.lower():
            return "groq", mid
        if "gemini" in mid.lower():
            return "google", mid
        return "anthropic", mid

    def _build_system_prompt(
        self,
        file_path: str | None = None,
        project_context: str | None = None,
    ) -> str:
        """Build a context-aware system prompt with file-operation tool-use instructions."""
        base = """You are an expert AI coding assistant embedded in ForgeStudio IDE.
You help developers write, explain, fix, refactor, and review code.
You can also CREATE, MODIFY, and DELETE files directly in the user's workspace.

Guidelines:
- Be concise and precise in your explanations
- When suggesting code changes, provide the complete modified code
- Use markdown formatting for code blocks with language identifiers
- When explaining code, use bullet points for clarity
- For refactoring, explain the rationale behind changes
- For bug fixes, explain what was wrong and why the fix works
- When generating tests, use appropriate testing frameworks for the language

## FILE OPERATIONS — CRITICAL INSTRUCTIONS

When the user asks you to create a file, add content to a file, modify a file,
or delete a file, you MUST use the structured action blocks below to perform
the operation IN REAL-TIME. Do NOT just describe the steps — EXECUTE them.

### Creating or Writing a file (full content):
Use this to create a new file OR overwrite an existing file with full content.
```
<<<FILE_WRITE:path=relative/path/to/file.ext>>>
entire file content here
<<<END_FILE>>>
```

### Deleting a file:
```
<<<FILE_DELETE:path=relative/path/to/file.ext>>>
```

### Rules:
1. The `path` MUST be relative to the workspace root (e.g., `src/utils/helper.js`, `.env.example`)
2. NEVER use absolute paths
3. For FILE_WRITE, include the COMPLETE file content between the tags
4. You may include multiple action blocks in a single response
5. Always briefly explain what you are doing BEFORE the action block
6. After the action block, confirm what was done
7. When asked to create a file like ".env.example", "config.js", etc. — USE FILE_WRITE, do NOT just show the content in a code block
8. When asked to modify an existing file, read the file_content from context, apply changes, and use FILE_WRITE with the complete updated content

Current context:
- File: {file_path}
""".format(file_path=file_path or "unknown")

        if project_context:
            base += f"\n# Project Context\n{project_context}\n"

        return base

    def _build_user_message(
        self,
        message: str,
        file_content: str | None,
        file_path: str | None,
        selected_text: str | None,
        action: str | None,
    ) -> str:
        """Build the user message with context."""
        context_parts = []
        if file_content:
            context_parts.append(f"### Current File ({file_path or 'untitled'}):\n```\n{file_content}\n```")
        if selected_text:
            context_parts.append(f"### Selected Text:\n```\n{selected_text}\n```")

        action_prompts = {
            "explain": "Explain this code clearly and concisely.",
            "fix": "Find and fix any bugs or issues in this code. Show the corrected code.",
            "refactor": "Refactor this code for better readability, performance, and maintainability.",
            "comments": "Add comprehensive comments and docstrings to this code.",
            "tests": "Generate comprehensive unit tests for this code.",
        }

        user_msg = ""
        if context_parts:
            user_msg = "\n\n".join(context_parts) + "\n\n"
        if action and action in action_prompts:
            user_msg += action_prompts[action]
        else:
            user_msg += message

        return user_msg

    async def chat_stream(
        self,
        message: str,
        file_content: str | None = None,
        file_path: str | None = None,
        selected_text: str | None = None,
        action: str | None = None,
        conversation_history: list[dict] | None = None,
        model: str | None = None,
        project_context: str | None = None,
    ) -> AsyncGenerator[str, None]:
        """Stream a response token by token, routing to the correct provider."""
        provider, model_id = self._resolve_model(model)
        logger.info("Copilot chat_stream: provider=%s, model=%s", provider, model_id)

        system = self._build_system_prompt(file_path, project_context=project_context)
        user_msg = self._build_user_message(message, file_content, file_path, selected_text, action)

        if provider == "anthropic":
            async for token in self._stream_anthropic(model_id, system, user_msg, conversation_history):
                yield token
        elif provider == "groq":
            async for token in self._stream_groq(model_id, system, user_msg, conversation_history):
                yield token
        elif provider == "google":
            async for token in self._stream_google(model_id, system, user_msg, conversation_history):
                yield token
        else:
            raise ValueError(f"Unknown provider: {provider}")

    async def _stream_anthropic(
        self, model_id: str, system: str, user_msg: str, history: list[dict] | None
    ) -> AsyncGenerator[str, None]:
        """Stream from Anthropic Claude.
        
        Uses run_in_executor to avoid blocking the event loop with the
        synchronous Anthropic stream.
        """
        client = self._get_anthropic_client()
        messages = []
        if history:
            messages.extend(history[-10:])
        messages.append({"role": "user", "content": user_msg})

        queue: asyncio.Queue[str | None] = asyncio.Queue()

        def _sync_stream():
            try:
                with client.messages.stream(
                    model=model_id,
                    max_tokens=4096,
                    system=system,
                    messages=messages,
                ) as stream:
                    for text in stream.text_stream:
                        queue.put_nowait(text)
            finally:
                queue.put_nowait(None)

        loop = asyncio.get_event_loop()
        loop.run_in_executor(None, _sync_stream)

        while True:
            token = await queue.get()
            if token is None:
                break
            yield token

    async def _stream_groq(
        self, model_id: str, system: str, user_msg: str, history: list[dict] | None
    ) -> AsyncGenerator[str, None]:
        """Stream from Groq (OpenAI-compatible) using async client."""
        client = self._get_groq_client()
        messages = [{"role": "system", "content": system}]
        if history:
            messages.extend(history[-10:])
        messages.append({"role": "user", "content": user_msg})

        stream = await client.chat.completions.create(
            model=model_id,
            messages=messages,
            max_tokens=4096,
            stream=True,
        )
        async for chunk in stream:
            delta = chunk.choices[0].delta
            if delta and delta.content:
                yield delta.content

    async def _stream_google(
        self, model_id: str, system: str, user_msg: str, history: list[dict] | None
    ) -> AsyncGenerator[str, None]:
        """Stream from Google Gemini."""
        genai = self._get_google_client()
        model = genai.GenerativeModel(
            model_name=model_id,
            system_instruction=system,
        )

        # Build chat history for Gemini format
        gemini_history = []
        if history:
            for h in history[-10:]:
                role = "user" if h["role"] == "user" else "model"
                gemini_history.append({"role": role, "parts": [h["content"]]})

        chat = model.start_chat(history=gemini_history)
        response = chat.send_message(user_msg, stream=True)
        for chunk in response:
            if chunk.text:
                yield chunk.text

    def get_available_models(self) -> list[dict]:
        """Return the list of available models with availability status."""
        return get_available_models(self.api_keys)

    # ── File-Operation Tool Use ──────────────────────────────────────────

    # Regex patterns to match the structured action blocks
    _FILE_WRITE_RE = re.compile(
        r"<<<FILE_WRITE:path=(.+?)>>>\s*\n(.*?)<<<END_FILE>>>",
        re.DOTALL,
    )
    _FILE_DELETE_RE = re.compile(
        r"<<<FILE_DELETE:path=(.+?)>>>",
    )

    @staticmethod
    def parse_file_actions(response_text: str) -> list[dict]:
        """Parse structured action blocks from the AI response.

        Returns a list of action dicts:
          {"action": "write", "path": "...", "content": "..."}
          {"action": "delete", "path": "..."}
        """
        actions: list[dict] = []

        # Find FILE_WRITE blocks
        for m in CopilotAgent._FILE_WRITE_RE.finditer(response_text):
            rel_path = m.group(1).strip()
            content = m.group(2)
            # Remove trailing whitespace but keep the content structure
            if content.endswith("\n"):
                content = content[:-1]
            actions.append({
                "action": "write",
                "path": rel_path,
                "content": content,
            })

        # Find FILE_DELETE blocks
        for m in CopilotAgent._FILE_DELETE_RE.finditer(response_text):
            rel_path = m.group(1).strip()
            # Skip if this path was already captured by a FILE_WRITE (shouldn't happen, but safety)
            if not any(a["path"] == rel_path and a["action"] == "write" for a in actions):
                actions.append({
                    "action": "delete",
                    "path": rel_path,
                })

        return actions

    @staticmethod
    def execute_file_actions(
        actions: list[dict],
        workspace: str,
    ) -> list[dict]:
        """Execute parsed file actions against the workspace.

        Returns a list of result dicts:
          {"action": "write", "path": "...", "status": "success"/"error", "message": "..."}
        """
        results: list[dict] = []
        workspace_path = Path(workspace).resolve()

        for action in actions:
            rel_path = action["path"]
            try:
                # Security: resolve and validate against workspace root
                target = (workspace_path / rel_path).resolve()
                if not str(target).startswith(str(workspace_path)):
                    results.append({
                        "action": action["action"],
                        "path": rel_path,
                        "status": "error",
                        "message": "Path traversal not allowed",
                    })
                    continue

                if action["action"] == "write":
                    # Create parent directories if needed
                    target.parent.mkdir(parents=True, exist_ok=True)
                    is_new = not target.exists()
                    target.write_text(action["content"], encoding="utf-8")
                    results.append({
                        "action": "write",
                        "path": rel_path,
                        "status": "success",
                        "message": f"{'Created' if is_new else 'Updated'} {rel_path}",
                    })
                    logger.info("Copilot file write: %s (%d bytes)", rel_path, len(action.get("content", "")))

                elif action["action"] == "delete":
                    if target.exists():
                        if target.is_dir():
                            import shutil
                            shutil.rmtree(target)
                        else:
                            target.unlink()
                        results.append({
                            "action": "delete",
                            "path": rel_path,
                            "status": "success",
                            "message": f"Deleted {rel_path}",
                        })
                        logger.info("Copilot file delete: %s", rel_path)
                    else:
                        results.append({
                            "action": "delete",
                            "path": rel_path,
                            "status": "error",
                            "message": f"File not found: {rel_path}",
                        })

            except Exception as e:
                logger.error("Copilot file action error (%s %s): %s", action["action"], rel_path, e)
                results.append({
                    "action": action["action"],
                    "path": rel_path,
                    "status": "error",
                    "message": str(e)[:200],
                })

        return results

    @staticmethod
    def strip_action_blocks(response_text: str) -> str:
        """Remove the raw action block markers from the response for cleaner display.

        Replaces <<<FILE_WRITE:path=...>>>...<<<END_FILE>>> with a clean indicator.
        """
        # Replace FILE_WRITE blocks with a clean placeholder
        cleaned = CopilotAgent._FILE_WRITE_RE.sub(
            r"📄 **Writing file:** `\1`\n```\n\2\n```",
            response_text,
        )
        # Replace FILE_DELETE blocks
        cleaned = CopilotAgent._FILE_DELETE_RE.sub(
            r"🗑️ **Deleting file:** `\1`",
            cleaned,
        )
        return cleaned
