"""
Git Operations API — REST endpoints for full git integration in the IDE.

Uses GitService to execute git CLI commands asynchronously.
Broadcasts WebSocket events after filesystem-changing operations.
"""
from __future__ import annotations

import logging
from typing import Optional

from fastapi import APIRouter, HTTPException, Query
from pydantic import BaseModel

from forgestudio_ide.routes.ide import get_workspace
from forgestudio_ide.routes.ide_ws import (
    notify_git_fs_changed,
    notify_git_clone_complete,
    notify_git_status_changed,
)
from forgestudio_ide.services.git_service import GitService

logger = logging.getLogger(__name__)

router = APIRouter(prefix="/api/ide/git", tags=["IDE Git"])

# Singleton service
_git_service = GitService()


# ── Request Models ───────────────────────────────────────────────────────────

class GitAddRequest(BaseModel):
    files: list[str] = []  # Empty = stage all

class GitUnstageRequest(BaseModel):
    files: list[str]

class GitCommitRequest(BaseModel):
    message: str

class GitPushRequest(BaseModel):
    remote: str = "origin"
    branch: Optional[str] = None

class GitPullRequest(BaseModel):
    remote: str = "origin"
    branch: Optional[str] = None

class GitCloneRequest(BaseModel):
    url: str
    token: Optional[str] = None

class GitCheckoutRequest(BaseModel):
    branch: str
    create: bool = False

class GitDeleteBranchRequest(BaseModel):
    branch: str
    force: bool = False

class GitDiscardRequest(BaseModel):
    files: list[str]

class GitRemoteAddRequest(BaseModel):
    name: str = "origin"
    url: str

class GitInitRequest(BaseModel):
    pass


# ── Endpoints ────────────────────────────────────────────────────────────────

@router.get("/status")
async def git_status():
    """Get git status (staged, unstaged, untracked files)."""
    workspace = get_workspace()
    status = await _git_service.status(workspace)
    return {
        "is_repo": status.is_repo,
        "branch": status.branch,
        "staged": [{"path": f.path, "status": f.status} for f in status.staged],
        "unstaged": [{"path": f.path, "status": f.status} for f in status.unstaged],
        "untracked": [{"path": f.path, "status": f.status} for f in status.untracked],
        "ahead": status.ahead,
        "behind": status.behind,
    }


@router.post("/init")
async def git_init():
    """Initialize a new git repo in workspace."""
    workspace = get_workspace()
    result = await _git_service.init(workspace)
    if not result["success"]:
        raise HTTPException(status_code=400, detail=result["message"])
    await notify_git_status_changed()
    return result


@router.post("/clone")
async def git_clone(req: GitCloneRequest):
    """Clone a GitHub repo URL to workspace."""
    workspace = get_workspace()
    result = await _git_service.clone(req.url, workspace, token=req.token)
    if not result["success"]:
        raise HTTPException(status_code=400, detail=result["message"])

    # Notify clients
    await notify_git_clone_complete(workspace, req.url)
    await notify_git_fs_changed([], "clone")
    return result


@router.post("/add")
async def git_add(req: GitAddRequest):
    """Stage files (git add)."""
    workspace = get_workspace()
    result = await _git_service.add(workspace, req.files)
    if not result["success"]:
        raise HTTPException(status_code=400, detail=result["message"])
    await notify_git_status_changed()
    return result


@router.post("/unstage")
async def git_unstage(req: GitUnstageRequest):
    """Unstage files (git reset HEAD)."""
    workspace = get_workspace()
    result = await _git_service.unstage(workspace, req.files)
    if not result["success"]:
        raise HTTPException(status_code=400, detail=result["message"])
    await notify_git_status_changed()
    return result


@router.post("/commit")
async def git_commit(req: GitCommitRequest):
    """Commit staged changes with message."""
    workspace = get_workspace()
    result = await _git_service.commit(workspace, req.message)
    if not result["success"]:
        raise HTTPException(status_code=400, detail=result["message"])
    await notify_git_status_changed()
    return result


@router.post("/push")
async def git_push(req: GitPushRequest):
    """Push to remote."""
    workspace = get_workspace()
    result = await _git_service.push(workspace, remote=req.remote, branch=req.branch)
    if not result["success"]:
        raise HTTPException(status_code=400, detail=result["message"])
    return result


@router.post("/pull")
async def git_pull(req: GitPullRequest):
    """Pull from remote — emits WebSocket event after completion."""
    workspace = get_workspace()
    result = await _git_service.pull(workspace, remote=req.remote, branch=req.branch)
    if not result["success"]:
        raise HTTPException(status_code=400, detail=result["message"])

    # Broadcast filesystem change
    changed_files = result.get("changed_files", [])
    await notify_git_fs_changed(changed_files, "pull")
    return result


@router.post("/fetch")
async def git_fetch(remote: str = "origin"):
    """Fetch from remote without merging."""
    workspace = get_workspace()
    result = await _git_service.fetch(workspace, remote=remote)
    if not result["success"]:
        raise HTTPException(status_code=400, detail=result["message"])
    return result


@router.get("/branches")
async def git_branches():
    """List all branches (local + remote)."""
    workspace = get_workspace()
    branches = await _git_service.branches(workspace)
    return {
        "branches": [
            {
                "name": b.name,
                "is_current": b.is_current,
                "is_remote": b.is_remote,
                "tracking": b.tracking,
            }
            for b in branches
        ]
    }


@router.post("/checkout")
async def git_checkout(req: GitCheckoutRequest):
    """Switch branch or create new branch."""
    workspace = get_workspace()
    result = await _git_service.checkout(workspace, req.branch, create=req.create)
    if not result["success"]:
        raise HTTPException(status_code=400, detail=result["message"])
    await notify_git_fs_changed([], "checkout")
    return result


@router.delete("/branch")
async def git_delete_branch(req: GitDeleteBranchRequest):
    """Delete a branch."""
    workspace = get_workspace()
    result = await _git_service.delete_branch(workspace, req.branch, force=req.force)
    if not result["success"]:
        raise HTTPException(status_code=400, detail=result["message"])
    return result


@router.get("/log")
async def git_log(limit: int = Query(50, ge=1, le=500)):
    """Get commit history (paginated)."""
    workspace = get_workspace()
    commits = await _git_service.log(workspace, limit=limit)
    return {
        "commits": [
            {
                "hash": c.hash,
                "short_hash": c.short_hash,
                "author": c.author,
                "email": c.email,
                "date": c.date,
                "message": c.message,
            }
            for c in commits
        ]
    }


@router.get("/diff")
async def git_diff(
    file: Optional[str] = Query(None, description="Specific file to diff"),
    staged: bool = Query(False, description="Show staged changes"),
):
    """Get diff of working tree or specific file."""
    workspace = get_workspace()
    diff_text = await _git_service.diff(workspace, file=file, staged=staged)
    return {"diff": diff_text}


@router.get("/diff/{commit}")
async def git_diff_commit(commit: str):
    """Get diff for a specific commit."""
    workspace = get_workspace()
    diff_text = await _git_service.diff_commit(workspace, commit)
    return {"diff": diff_text, "commit": commit}


@router.post("/discard")
async def git_discard(req: GitDiscardRequest):
    """Discard changes to files (git checkout -- file)."""
    workspace = get_workspace()
    result = await _git_service.discard(workspace, req.files)
    if not result["success"]:
        raise HTTPException(status_code=400, detail=result["message"])
    await notify_git_status_changed()
    await notify_git_fs_changed(req.files, "discard")
    return result


@router.post("/remote/add")
async def git_remote_add(req: GitRemoteAddRequest):
    """Add a remote."""
    workspace = get_workspace()
    result = await _git_service.remote_add(workspace, req.name, req.url)
    if not result["success"]:
        raise HTTPException(status_code=400, detail=result["message"])
    return result


@router.get("/remote")
async def git_remote_list():
    """List remotes."""
    workspace = get_workspace()
    remotes = await _git_service.remote_list(workspace)
    return {
        "remotes": [
            {"name": r.name, "url": r.url, "type": r.type}
            for r in remotes
        ]
    }


@router.get("/ahead-behind")
async def git_ahead_behind():
    """Get ahead/behind count vs remote."""
    workspace = get_workspace()
    ahead, behind = await _git_service.ahead_behind(workspace)
    return {"ahead": ahead, "behind": behind}
