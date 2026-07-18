"""
Git Service — wraps git CLI commands via asyncio subprocess.
Provides structured responses for all git operations in the IDE.
"""
from __future__ import annotations

import asyncio
import json
import logging
import os
import re
from dataclasses import dataclass, field
from pathlib import Path
from typing import Optional

logger = logging.getLogger(__name__)


@dataclass
class GitFileStatus:
    """Represents a single file's git status."""
    path: str
    status: str  # M, A, D, R, U, ?, !
    staged: bool = False


@dataclass
class GitStatus:
    """Full git status response."""
    branch: str = ""
    staged: list[GitFileStatus] = field(default_factory=list)
    unstaged: list[GitFileStatus] = field(default_factory=list)
    untracked: list[GitFileStatus] = field(default_factory=list)
    is_repo: bool = True
    ahead: int = 0
    behind: int = 0


@dataclass
class CommitInfo:
    """A single commit entry."""
    hash: str
    short_hash: str
    author: str
    email: str
    date: str
    message: str


@dataclass
class BranchInfo:
    """A single branch entry."""
    name: str
    is_current: bool = False
    is_remote: bool = False
    tracking: str = ""


@dataclass
class RemoteInfo:
    """A git remote entry."""
    name: str
    url: str
    type: str  # fetch or push


class GitService:
    """Executes git CLI commands asynchronously in a workspace directory."""

    def __init__(self):
        logger.info("GitService initialised")

    async def _run_git(
        self,
        args: list[str],
        cwd: str,
        env_extra: dict | None = None,
        timeout: float = 120.0,
    ) -> tuple[str, str, int]:
        """Run a git command and return (stdout, stderr, returncode).

        Uses asyncio.create_subprocess_exec when available, falls back to
        subprocess.run in a thread for Python 3.14+ on Windows where the
        event loop may not support async subprocesses.
        """
        import subprocess

        env = os.environ.copy()
        if env_extra:
            env.update(env_extra)

        cmd = ["git"] + args
        logger.debug("git command: %s (cwd=%s)", " ".join(cmd), cwd)

        try:
            proc = await asyncio.create_subprocess_exec(
                *cmd,
                stdout=asyncio.subprocess.PIPE,
                stderr=asyncio.subprocess.PIPE,
                cwd=cwd,
                env=env,
            )
            stdout, stderr = await asyncio.wait_for(
                proc.communicate(), timeout=timeout
            )
            stdout_str = stdout.decode("utf-8", errors="replace").strip()
            stderr_str = stderr.decode("utf-8", errors="replace").strip()

            if proc.returncode != 0:
                logger.warning(
                    "git %s failed (rc=%d): %s",
                    args[0], proc.returncode, stderr_str
                )

            return stdout_str, stderr_str, proc.returncode
        except NotImplementedError:
            # Fallback for Windows event loops that don't support async subprocesses
            # (e.g. Python 3.14 with uvicorn's default loop)
            logger.debug("Async subprocess not supported, falling back to thread pool")

            def _run_sync():
                try:
                    result = subprocess.run(
                        cmd,
                        cwd=cwd,
                        env=env,
                        capture_output=True,
                        timeout=timeout,
                    )
                    return (
                        result.stdout.decode("utf-8", errors="replace").strip(),
                        result.stderr.decode("utf-8", errors="replace").strip(),
                        result.returncode,
                    )
                except subprocess.TimeoutExpired:
                    return "", "Command timed out", -1
                except FileNotFoundError:
                    return "", "git is not installed or not in PATH", -1

            return await asyncio.to_thread(_run_sync)
        except asyncio.TimeoutError:
            logger.error("git %s timed out after %.0fs", args[0], timeout)
            return "", "Command timed out", -1
        except FileNotFoundError:
            logger.error("git executable not found")
            return "", "git is not installed or not in PATH", -1

    # ── Status ───────────────────────────────────────────────────────────

    async def status(self, workspace: str) -> GitStatus:
        """Get structured git status."""
        result = GitStatus()

        # Check if it's a git repo
        out, err, rc = await self._run_git(
            ["rev-parse", "--is-inside-work-tree"], workspace
        )
        if rc != 0:
            result.is_repo = False
            return result

        # Get current branch
        out, _, _ = await self._run_git(
            ["branch", "--show-current"], workspace
        )
        result.branch = out or "HEAD (detached)"

        # Get porcelain status
        out, _, rc = await self._run_git(
            ["status", "--porcelain=v1", "-uall"], workspace
        )
        if rc == 0 and out:
            for line in out.splitlines():
                if len(line) < 4:
                    continue
                index_status = line[0]
                work_status = line[1]
                filepath = line[3:]

                # Handle renames (old -> new)
                if " -> " in filepath:
                    filepath = filepath.split(" -> ")[-1]

                # Staged changes
                if index_status in ("M", "A", "D", "R", "C"):
                    result.staged.append(
                        GitFileStatus(path=filepath, status=index_status, staged=True)
                    )

                # Unstaged changes
                if work_status in ("M", "D"):
                    result.unstaged.append(
                        GitFileStatus(path=filepath, status=work_status, staged=False)
                    )

                # Untracked
                if index_status == "?" and work_status == "?":
                    result.untracked.append(
                        GitFileStatus(path=filepath, status="U", staged=False)
                    )

        # Get ahead/behind
        try:
            ahead, behind = await self.ahead_behind(workspace)
            result.ahead = ahead
            result.behind = behind
        except Exception:
            pass

        return result

    # ── Init ─────────────────────────────────────────────────────────────

    async def init(self, workspace: str) -> dict:
        """Initialize a new git repo."""
        out, err, rc = await self._run_git(["init"], workspace)
        if rc != 0:
            return {"success": False, "message": err}
        return {"success": True, "message": out or "Initialized empty repository"}

    # ── Clone ────────────────────────────────────────────────────────────

    async def clone(
        self, url: str, workspace: str, token: str | None = None
    ) -> dict:
        """Clone a repository into workspace."""
        # Inject token for HTTPS URLs if provided
        clone_url = url
        if token and "github.com" in url:
            clone_url = url.replace(
                "https://github.com/",
                f"https://x-access-token:{token}@github.com/"
            )
            clone_url = clone_url.replace(
                "https://www.github.com/",
                f"https://x-access-token:{token}@github.com/"
            )

        # Clone into workspace directory
        out, err, rc = await self._run_git(
            ["clone", clone_url, "."], workspace, timeout=300.0
        )
        if rc != 0:
            return {"success": False, "message": err}
        return {"success": True, "message": out or "Repository cloned successfully"}

    # ── Add / Stage ──────────────────────────────────────────────────────

    async def add(self, workspace: str, files: list[str]) -> dict:
        """Stage files."""
        args = ["add"] + (files if files else ["."])
        out, err, rc = await self._run_git(args, workspace)
        if rc != 0:
            return {"success": False, "message": err}
        return {"success": True, "message": "Files staged"}

    # ── Unstage ──────────────────────────────────────────────────────────

    async def unstage(self, workspace: str, files: list[str]) -> dict:
        """Unstage files."""
        args = ["reset", "HEAD", "--"] + files
        out, err, rc = await self._run_git(args, workspace)
        if rc != 0:
            return {"success": False, "message": err}
        return {"success": True, "message": "Files unstaged"}

    # ── Commit ───────────────────────────────────────────────────────────

    async def commit(self, workspace: str, message: str) -> dict:
        """Commit staged changes."""
        out, err, rc = await self._run_git(
            ["commit", "-m", message], workspace
        )
        if rc != 0:
            return {"success": False, "message": err}

        # Extract commit hash
        hash_match = re.search(r"\[[\w/]+ ([a-f0-9]+)\]", out)
        commit_hash = hash_match.group(1) if hash_match else ""

        return {
            "success": True,
            "message": out,
            "commit_hash": commit_hash,
        }

    # ── Push ─────────────────────────────────────────────────────────────

    async def push(
        self,
        workspace: str,
        remote: str = "origin",
        branch: str | None = None,
        token: str | None = None,
    ) -> dict:
        """Push to remote."""
        env_extra = {}
        if token:
            # Create a helper script for GIT_ASKPASS
            env_extra["GIT_TERMINAL_PROMPT"] = "0"

        args = ["push", remote]
        if branch:
            args.append(branch)

        out, err, rc = await self._run_git(args, workspace, env_extra=env_extra)
        if rc != 0:
            return {"success": False, "message": err}
        return {"success": True, "message": err or out or "Push successful"}

    # ── Pull ─────────────────────────────────────────────────────────────

    async def pull(
        self,
        workspace: str,
        remote: str = "origin",
        branch: str | None = None,
    ) -> dict:
        """Pull from remote. Returns changed files list."""
        args = ["pull", remote]
        if branch:
            args.append(branch)

        out, err, rc = await self._run_git(args, workspace)
        if rc != 0:
            return {"success": False, "message": err, "changed_files": []}

        # Parse changed files from output
        changed_files = []
        for line in (out + "\n" + err).splitlines():
            # Look for file change lines like "file.txt | 2 +-"
            match = re.match(r"\s*(.+?)\s*\|", line)
            if match:
                changed_files.append(match.group(1).strip())

        return {
            "success": True,
            "message": out or "Already up to date.",
            "changed_files": changed_files,
        }

    # ── Fetch ────────────────────────────────────────────────────────────

    async def fetch(self, workspace: str, remote: str = "origin") -> dict:
        """Fetch from remote without merging."""
        out, err, rc = await self._run_git(["fetch", remote], workspace)
        if rc != 0:
            return {"success": False, "message": err}
        return {"success": True, "message": err or out or "Fetch complete"}

    # ── Branches ─────────────────────────────────────────────────────────

    async def branches(self, workspace: str) -> list[BranchInfo]:
        """List all branches."""
        result = []

        # Local branches
        out, _, rc = await self._run_git(
            ["branch", "-vv", "--no-color"], workspace
        )
        if rc == 0 and out:
            for line in out.splitlines():
                is_current = line.startswith("*")
                name = line.lstrip("* ").split()[0]
                tracking = ""
                track_match = re.search(r"\[(.+?)\]", line)
                if track_match:
                    tracking = track_match.group(1).split(":")[0]
                result.append(BranchInfo(
                    name=name,
                    is_current=is_current,
                    is_remote=False,
                    tracking=tracking,
                ))

        # Remote branches
        out, _, rc = await self._run_git(
            ["branch", "-r", "--no-color"], workspace
        )
        if rc == 0 and out:
            for line in out.splitlines():
                name = line.strip()
                if " -> " in name:
                    continue  # Skip HEAD -> origin/main
                result.append(BranchInfo(
                    name=name,
                    is_current=False,
                    is_remote=True,
                ))

        return result

    # ── Checkout ─────────────────────────────────────────────────────────

    async def checkout(
        self, workspace: str, branch: str, create: bool = False
    ) -> dict:
        """Switch or create branch."""
        args = ["checkout"]
        if create:
            args.append("-b")
        args.append(branch)

        out, err, rc = await self._run_git(args, workspace)
        if rc != 0:
            return {"success": False, "message": err}
        return {"success": True, "message": err or out or f"Switched to {branch}"}

    # ── Delete Branch ────────────────────────────────────────────────────

    async def delete_branch(self, workspace: str, branch: str, force: bool = False) -> dict:
        """Delete a branch."""
        flag = "-D" if force else "-d"
        out, err, rc = await self._run_git(
            ["branch", flag, branch], workspace
        )
        if rc != 0:
            return {"success": False, "message": err}
        return {"success": True, "message": out or f"Deleted branch {branch}"}

    # ── Log ──────────────────────────────────────────────────────────────

    async def log(self, workspace: str, limit: int = 50) -> list[CommitInfo]:
        """Get commit history."""
        fmt = "--format=%H|%h|%an|%ae|%aI|%s"
        out, _, rc = await self._run_git(
            ["log", fmt, f"-{limit}", "--no-color"], workspace
        )
        if rc != 0:
            return []

        commits = []
        for line in out.splitlines():
            parts = line.split("|", 5)
            if len(parts) >= 6:
                commits.append(CommitInfo(
                    hash=parts[0],
                    short_hash=parts[1],
                    author=parts[2],
                    email=parts[3],
                    date=parts[4],
                    message=parts[5],
                ))
        return commits

    # ── Diff ─────────────────────────────────────────────────────────────

    async def diff(self, workspace: str, file: str | None = None, staged: bool = False) -> str:
        """Get diff of working tree or specific file."""
        args = ["diff", "--no-color"]
        if staged:
            args.append("--cached")
        if file:
            args.extend(["--", file])

        out, _, rc = await self._run_git(args, workspace)
        return out if rc == 0 else ""

    async def diff_commit(self, workspace: str, commit: str) -> str:
        """Get diff for a specific commit."""
        out, _, rc = await self._run_git(
            ["show", "--no-color", "--format=", commit], workspace
        )
        return out if rc == 0 else ""

    # ── Discard ──────────────────────────────────────────────────────────

    async def discard(self, workspace: str, files: list[str]) -> dict:
        """Discard changes to files."""
        args = ["checkout", "--"] + files
        out, err, rc = await self._run_git(args, workspace)
        if rc != 0:
            return {"success": False, "message": err}
        return {"success": True, "message": "Changes discarded"}

    # ── Ahead/Behind ─────────────────────────────────────────────────────

    async def ahead_behind(self, workspace: str) -> tuple[int, int]:
        """Get ahead/behind count vs remote tracking branch."""
        out, _, rc = await self._run_git(
            ["rev-list", "--left-right", "--count", "@{upstream}...HEAD"],
            workspace,
        )
        if rc != 0:
            return (0, 0)
        parts = out.split()
        if len(parts) >= 2:
            return (int(parts[1]), int(parts[0]))  # (ahead, behind)
        return (0, 0)

    # ── Remote ───────────────────────────────────────────────────────────

    async def remote_list(self, workspace: str) -> list[RemoteInfo]:
        """List git remotes."""
        out, _, rc = await self._run_git(["remote", "-v"], workspace)
        if rc != 0:
            return []

        remotes = []
        seen = set()
        for line in out.splitlines():
            parts = line.split()
            if len(parts) >= 3:
                key = f"{parts[0]}_{parts[2]}"
                if key not in seen:
                    seen.add(key)
                    remotes.append(RemoteInfo(
                        name=parts[0],
                        url=parts[1],
                        type=parts[2].strip("()"),
                    ))
        return remotes

    async def remote_add(self, workspace: str, name: str, url: str) -> dict:
        """Add a remote."""
        out, err, rc = await self._run_git(
            ["remote", "add", name, url], workspace
        )
        if rc != 0:
            return {"success": False, "message": err}
        return {"success": True, "message": f"Remote '{name}' added"}
