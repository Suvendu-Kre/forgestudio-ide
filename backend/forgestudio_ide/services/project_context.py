"""
Project Context Service — builds a compact project summary for the Copilot.

Scans the workspace directory and produces a token-efficient context string
containing:
  1. File tree (paths only)
  2. File summaries (imports + class/function signatures)
  3. Dependency info (package.json, requirements.txt, etc.)

The context is cached in memory and invalidated when the workspace changes.
"""
from __future__ import annotations

import logging
import os
import re
import time
from pathlib import Path
from typing import Optional

logger = logging.getLogger(__name__)

# ── Skip lists ───────────────────────────────────────────────────────────────
SKIP_DIRS = {
    "__pycache__", "node_modules", ".venv", "venv", ".git", ".hg", ".svn",
    "dist", "build", ".next", ".nuxt", ".output", "coverage", ".nyc_output",
    ".tox", ".mypy_cache", ".pytest_cache", ".ruff_cache", "egg-info",
    ".eggs", ".cache", ".parcel-cache", "target", "bin", "obj",
    ".idea", ".vscode", ".vs",
}

SKIP_EXTENSIONS = {
    ".pyc", ".pyo", ".class", ".o", ".so", ".dll", ".dylib", ".exe",
    ".ico", ".png", ".jpg", ".jpeg", ".gif", ".svg", ".bmp", ".webp",
    ".mp3", ".mp4", ".avi", ".mov", ".wav", ".flac",
    ".zip", ".tar", ".gz", ".bz2", ".7z", ".rar",
    ".woff", ".woff2", ".ttf", ".eot",
    ".lock", ".map",
    ".db", ".sqlite", ".sqlite3",
    ".pdf", ".doc", ".docx", ".xls", ".xlsx",
}

CODE_EXTENSIONS = {
    ".py", ".js", ".jsx", ".ts", ".tsx", ".go", ".rs", ".java",
    ".c", ".cpp", ".h", ".hpp", ".cs", ".rb", ".php", ".swift",
    ".kt", ".scala", ".r", ".lua", ".sh", ".bash", ".zsh",
    ".html", ".css", ".scss", ".sass", ".less",
    ".sql", ".graphql", ".gql",
    ".yaml", ".yml", ".toml", ".ini", ".cfg",
    ".json", ".xml", ".env", ".md", ".txt",
    ".dockerfile",
}

DEPENDENCY_FILES = {
    "package.json", "requirements.txt", "Pipfile", "pyproject.toml",
    "Cargo.toml", "go.mod", "Gemfile", "composer.json",
    "pom.xml", "build.gradle", "build.gradle.kts",
}

# Regex patterns to extract signatures from code
_PYTHON_SIG = re.compile(r"^(?:class |def |async def |import |from .+ import )", re.MULTILINE)
_JS_SIG = re.compile(
    r"^(?:import |export |const |let |var |function |class |interface |type |enum )",
    re.MULTILINE,
)
_GO_SIG = re.compile(r"^(?:package |import |func |type |var |const )", re.MULTILINE)
_RUST_SIG = re.compile(r"^(?:use |mod |pub |fn |struct |enum |trait |impl |type )", re.MULTILINE)
_JAVA_SIG = re.compile(
    r"^(?:package |import |public |private |protected |class |interface |enum |@)",
    re.MULTILINE,
)

# Map of extension → regex for signature extraction
SIG_PATTERNS: dict[str, re.Pattern] = {
    ".py": _PYTHON_SIG,
    ".js": _JS_SIG,
    ".jsx": _JS_SIG,
    ".ts": _JS_SIG,
    ".tsx": _JS_SIG,
    ".go": _GO_SIG,
    ".rs": _RUST_SIG,
    ".java": _JAVA_SIG,
    ".kt": _JAVA_SIG,
    ".scala": _JAVA_SIG,
}

# Token budget (rough: 1 token ≈ 4 chars)
MAX_CONTEXT_CHARS = 12_000  # ~3000 tokens


class ProjectContextService:
    """Builds and caches a compact project context for the AI Copilot."""

    def __init__(self):
        self._cache: dict[str, str] = {}  # workspace_path → context string
        self._cache_time: dict[str, float] = {}
        self._cache_ttl = 300  # Refresh every 5 minutes

    def invalidate(self, workspace: str | None = None):
        """Invalidate the cached context for a workspace (or all)."""
        if workspace:
            self._cache.pop(workspace, None)
            self._cache_time.pop(workspace, None)
            logger.info("Project context cache invalidated for: %s", workspace)
        else:
            self._cache.clear()
            self._cache_time.clear()
            logger.info("Project context cache fully cleared")

    def get_context(self, workspace: str) -> str:
        """Get the cached project context, rebuilding if needed."""
        now = time.time()
        cached_at = self._cache_time.get(workspace, 0)

        if workspace in self._cache and (now - cached_at) < self._cache_ttl:
            return self._cache[workspace]

        # Rebuild
        context = self._build_context(workspace)
        self._cache[workspace] = context
        self._cache_time[workspace] = now
        logger.info(
            "Project context built for %s (%d chars, ~%d tokens)",
            workspace,
            len(context),
            len(context) // 4,
        )
        return context

    def _build_context(self, workspace: str) -> str:
        """Build the full project context string."""
        root = Path(workspace).resolve()
        if not root.exists():
            return ""

        parts: list[str] = []

        # 1. Project name
        parts.append(f"## Project: {root.name}")
        parts.append(f"Root: {root}\n")

        # 2. Dependency info (read first — small and very useful)
        deps = self._read_dependencies(root)
        if deps:
            parts.append("## Dependencies\n")
            parts.append(deps)
            parts.append("")

        # 3. File tree
        tree_lines = self._build_file_tree(root, root)
        parts.append("## File Tree\n```")
        parts.append("\n".join(tree_lines))
        parts.append("```\n")

        # 4. File summaries (imports + signatures)
        summaries = self._build_file_summaries(root, root)
        if summaries:
            parts.append("## File Summaries (imports & signatures)\n")
            parts.append(summaries)

        context = "\n".join(parts)

        # Truncate if over budget
        if len(context) > MAX_CONTEXT_CHARS:
            context = context[:MAX_CONTEXT_CHARS] + "\n... (truncated)"

        return context

    def _build_file_tree(
        self, directory: Path, root: Path, depth: int = 0, max_depth: int = 6
    ) -> list[str]:
        """Build a compact file tree listing."""
        if depth > max_depth:
            return ["  " * depth + "..."]

        lines: list[str] = []
        try:
            entries = sorted(
                directory.iterdir(),
                key=lambda e: (not e.is_dir(), e.name.lower()),
            )
        except (PermissionError, OSError):
            return []

        for entry in entries:
            name = entry.name

            # Skip hidden (except .env, .gitignore)
            if name.startswith(".") and name not in (".env", ".gitignore", ".dockerignore"):
                continue

            if entry.is_dir():
                if name in SKIP_DIRS:
                    continue
                indent = "  " * depth
                lines.append(f"{indent}{name}/")
                lines.extend(self._build_file_tree(entry, root, depth + 1, max_depth))
            else:
                ext = entry.suffix.lower()
                if ext in SKIP_EXTENSIONS:
                    continue
                indent = "  " * depth
                lines.append(f"{indent}{name}")

        return lines

    def _read_dependencies(self, root: Path) -> str:
        """Read and summarize dependency files."""
        parts: list[str] = []

        for dep_file in DEPENDENCY_FILES:
            dep_path = root / dep_file
            if not dep_path.exists():
                continue

            try:
                content = dep_path.read_text(encoding="utf-8", errors="replace")
            except (PermissionError, OSError):
                continue

            if dep_file == "package.json":
                parts.append(self._summarize_package_json(content))
            elif dep_file == "requirements.txt":
                # Show all requirements (usually small)
                lines = [
                    l.strip() for l in content.splitlines()
                    if l.strip() and not l.strip().startswith("#")
                ]
                if lines:
                    parts.append(f"**{dep_file}**: {', '.join(lines[:30])}")
            elif dep_file == "pyproject.toml":
                parts.append(self._summarize_pyproject(content))
            else:
                # Generic: show first 10 non-empty lines
                lines = [l.strip() for l in content.splitlines() if l.strip()][:10]
                if lines:
                    parts.append(f"**{dep_file}**:\n```\n" + "\n".join(lines) + "\n```")

        return "\n".join(parts)

    def _summarize_package_json(self, content: str) -> str:
        """Extract key info from package.json."""
        import json
        try:
            pkg = json.loads(content)
        except json.JSONDecodeError:
            return ""

        parts = []
        if pkg.get("name"):
            parts.append(f"**package.json** — `{pkg['name']}`")
        if pkg.get("description"):
            parts.append(f"  Description: {pkg['description']}")

        # Scripts
        scripts = pkg.get("scripts", {})
        if scripts:
            script_list = ", ".join(f"`{k}`" for k in list(scripts.keys())[:10])
            parts.append(f"  Scripts: {script_list}")

        # Dependencies
        deps = list(pkg.get("dependencies", {}).keys())
        if deps:
            parts.append(f"  Dependencies: {', '.join(deps[:20])}")

        dev_deps = list(pkg.get("devDependencies", {}).keys())
        if dev_deps:
            parts.append(f"  DevDependencies: {', '.join(dev_deps[:15])}")

        return "\n".join(parts)

    def _summarize_pyproject(self, content: str) -> str:
        """Extract key info from pyproject.toml."""
        lines = content.splitlines()
        key_lines = []
        for line in lines[:50]:
            stripped = line.strip()
            if stripped and not stripped.startswith("#"):
                key_lines.append(stripped)
        if key_lines:
            return f"**pyproject.toml** (first 50 lines):\n```toml\n" + "\n".join(key_lines[:30]) + "\n```"
        return ""

    def _build_file_summaries(self, directory: Path, root: Path) -> str:
        """Build compact summaries of code files (imports + signatures)."""
        summaries: list[str] = []
        budget_remaining = MAX_CONTEXT_CHARS // 2  # Reserve half the budget

        files = self._collect_code_files(directory, root)

        for rel_path, abs_path in files:
            if budget_remaining <= 0:
                summaries.append("... (more files omitted due to context limit)")
                break

            summary = self._summarize_file(abs_path)
            if summary:
                entry = f"### {rel_path}\n```\n{summary}\n```\n"
                budget_remaining -= len(entry)
                summaries.append(entry)

        return "\n".join(summaries)

    def _collect_code_files(
        self, directory: Path, root: Path, depth: int = 0, max_depth: int = 5
    ) -> list[tuple[str, Path]]:
        """Collect all code files as (relative_path, absolute_path) pairs."""
        if depth > max_depth:
            return []

        files: list[tuple[str, Path]] = []
        try:
            entries = sorted(
                directory.iterdir(),
                key=lambda e: (not e.is_dir(), e.name.lower()),
            )
        except (PermissionError, OSError):
            return []

        for entry in entries:
            name = entry.name

            if name.startswith(".") and name not in (".env", ".gitignore"):
                continue

            if entry.is_dir():
                if name in SKIP_DIRS:
                    continue
                files.extend(self._collect_code_files(entry, root, depth + 1, max_depth))
            else:
                ext = entry.suffix.lower()
                if ext in SKIP_EXTENSIONS:
                    continue
                if ext in CODE_EXTENSIONS or name in DEPENDENCY_FILES:
                    rel = str(entry.relative_to(root)).replace("\\", "/")
                    files.append((rel, entry))

        return files

    def _summarize_file(self, file_path: Path) -> str:
        """Extract imports and function/class signatures from a file."""
        try:
            # Skip large files (> 500KB)
            if file_path.stat().st_size > 500_000:
                return ""

            content = file_path.read_text(encoding="utf-8", errors="replace")
        except (PermissionError, OSError):
            return ""

        ext = file_path.suffix.lower()
        pattern = SIG_PATTERNS.get(ext)

        if pattern:
            # Extract matching lines (imports + signatures)
            matches = pattern.findall(content)
            if matches:
                # Take up to 25 signature lines
                lines = []
                for m in matches[:25]:
                    line = m.strip()
                    # Truncate very long lines
                    if len(line) > 120:
                        line = line[:117] + "..."
                    lines.append(line)
                return "\n".join(lines)
        else:
            # For non-pattern files (CSS, HTML, JSON, etc.), show first 10 lines
            lines = content.splitlines()[:10]
            if lines:
                return "\n".join(l[:120] for l in lines)

        return ""


# ── Singleton ────────────────────────────────────────────────────────────────
_instance: Optional[ProjectContextService] = None


def get_project_context_service() -> ProjectContextService:
    """Get or create the singleton ProjectContextService."""
    global _instance
    if _instance is None:
        _instance = ProjectContextService()
    return _instance
