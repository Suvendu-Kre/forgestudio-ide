"""
IDE File System API — REST endpoints for file/folder CRUD.

All paths are validated against the workspace root to prevent
path traversal attacks.
"""
from __future__ import annotations

import logging
import os
import shutil
from pathlib import Path

from fastapi import APIRouter, HTTPException, Query
from pydantic import BaseModel

logger = logging.getLogger(__name__)

router = APIRouter(prefix="/api/ide", tags=["IDE"])

# ── Workspace ────────────────────────────────────────────────────────────────
# Default workspace root — can be changed at runtime
_workspace_root: str = str(Path(__file__).resolve().parent.parent.parent.parent / "workspace")


def get_workspace() -> str:
    return _workspace_root


def set_workspace(path: str):
    global _workspace_root
    _workspace_root = path


def _safe_path(relative: str) -> Path:
    """Resolve a relative path against the workspace root, preventing traversal."""
    workspace = Path(get_workspace()).resolve()
    target = (workspace / relative).resolve()
    if not str(target).startswith(str(workspace)):
        raise HTTPException(status_code=403, detail="Path traversal not allowed")
    return target


# ── Models ───────────────────────────────────────────────────────────────────

class FileWriteRequest(BaseModel):
    path: str
    content: str

class FileCreateRequest(BaseModel):
    path: str
    is_directory: bool = False

class FileRenameRequest(BaseModel):
    old_path: str
    new_path: str

class FileDeleteRequest(BaseModel):
    path: str

class WorkspaceSetRequest(BaseModel):
    path: str


# ── Helpers ──────────────────────────────────────────────────────────────────

def _build_tree(root: Path, base: Path, max_depth: int = 10, depth: int = 0) -> list[dict]:
    """Recursively build a file tree."""
    if depth > max_depth:
        return []

    items = []
    try:
        entries = sorted(root.iterdir(), key=lambda e: (not e.is_dir(), e.name.lower()))
    except PermissionError:
        return []

    for entry in entries:
        # Skip heavy/system dirs that clutter the tree
        if entry.name in ('__pycache__', 'node_modules', '.venv', '.git', 'venv', 'dist', 'build'):
            continue

        rel = str(entry.relative_to(base)).replace('\\', '/')
        if entry.is_dir():
            children = _build_tree(entry, base, max_depth, depth + 1)
            items.append({
                "name": entry.name,
                "path": rel,
                "type": "directory",
                "children": children,
            })
        else:
            items.append({
                "name": entry.name,
                "path": rel,
                "type": "file",
                "size": entry.stat().st_size if entry.exists() else 0,
            })
    return items


# ── Endpoints ────────────────────────────────────────────────────────────────

@router.get("/workspace")
async def get_workspace_root():
    """Get current workspace root path."""
    ws = get_workspace()
    return {"workspace": ws, "exists": Path(ws).exists()}


@router.put("/workspace")
async def set_workspace_root(req: WorkspaceSetRequest):
    """Set workspace root path."""
    old_workspace = get_workspace()
    p = Path(req.path).resolve()
    if not p.exists():
        p.mkdir(parents=True, exist_ok=True)
    set_workspace(str(p))
    logger.info("Workspace root set to: %s", p)

    # Invalidate project context cache so the copilot rebuilds for the new workspace
    try:
        from forgestudio_ide.services.project_context import get_project_context_service
        ctx_service = get_project_context_service()
        if old_workspace:
            ctx_service.invalidate(old_workspace)
        ctx_service.invalidate(str(p))
    except Exception as e:
        logger.debug("Failed to invalidate project context: %s", e)

    return {"workspace": str(p), "exists": True}


@router.get("/pick-folder")
async def pick_folder():
    """Open native OS folder picker dialog and return the selected path."""
    import asyncio
    import subprocess
    import sys
    import platform

    if platform.system() == "Windows":
        ps_script = (
            "[System.Reflection.Assembly]::LoadWithPartialName('System.Windows.Forms') | Out-Null; "
            "$dialog = New-Object System.Windows.Forms.FolderBrowserDialog; "
            "$dialog.Description = 'Select Folder to Open in ForgeStudio IDE'; "
            "$dialog.ShowNewFolderButton = $true; "
            "$dialog.RootFolder = 'MyComputer'; "
            "$result = $dialog.ShowDialog(); "
            "if ($result -eq 'OK') { Write-Output $dialog.SelectedPath } "
            "else { Write-Output '' }"
        )

        def _run_picker():
            # Returns the selected path, "" for cancel, or None if the native
            # dialog could not be launched (e.g. headless/remote server).
            try:
                result = subprocess.run(
                    ["powershell.exe", "-NoProfile", "-STA", "-Command", ps_script],
                    capture_output=True,
                    timeout=120,
                )
                selected = result.stdout.decode().strip()
                if result.stderr:
                    logger.debug("Folder picker stderr: %s", result.stderr.decode().strip())
                return selected
            except subprocess.TimeoutExpired:
                logger.warning("Folder picker timed out")
                return ""
            except Exception as e:
                logger.error("Failed to open folder picker: %s", e)
                return None

        try:
            selected = await asyncio.to_thread(_run_picker)
        except Exception as e:
            logger.error("Failed to open folder picker: %s", e)
            return {"path": "", "cancelled": False, "available": False}
    else:
        script = (
            "import tkinter as tk\n"
            "from tkinter import filedialog\n"
            "root = tk.Tk()\n"
            "root.withdraw()\n"
            "root.wm_attributes('-topmost', 1)\n"
            "folder = filedialog.askdirectory(title='Select Folder to Open in IDE', mustexist=True)\n"
            "root.destroy()\n"
            "print(folder or '')\n"
        )

        def _run_picker_unix():
            # Returns the selected path, "" for cancel, or None if the native
            # dialog could not be launched (e.g. headless/remote server).
            try:
                result = subprocess.run(
                    [sys.executable, "-c", script],
                    capture_output=True,
                    timeout=120,
                )
                if result.returncode != 0:
                    # tkinter unavailable / no display → not launchable
                    logger.debug("Folder picker exited %s: %s", result.returncode, result.stderr.decode().strip())
                    return None
                return result.stdout.decode().strip()
            except subprocess.TimeoutExpired:
                logger.warning("Folder picker timed out")
                return ""
            except Exception as e:
                logger.error("Failed to open folder picker: %s", e)
                return None

        try:
            selected = await asyncio.to_thread(_run_picker_unix)
        except Exception as e:
            logger.error("Failed to open folder picker: %s", e)
            return {"path": "", "cancelled": False, "available": False}

    # None → native dialog couldn't run (remote/headless); "" → user cancelled.
    if selected is None:
        return {"path": "", "cancelled": False, "available": False}
    if not selected:
        return {"path": "", "cancelled": True, "available": True}

    resolved = str(Path(selected).resolve())
    return {"path": resolved, "cancelled": False, "available": True}


@router.get("/browse")
async def browse_directories(path: str = Query("", description="Absolute path to browse")):
    """Browse directories on the filesystem for the folder picker.
    
    Returns subdirectories of the given path.
    If no path given, returns system drives (Windows) or root (Unix).
    """
    import platform

    if not path:
        # Return system roots
        if platform.system() == "Windows":
            import string
            drives = []
            for letter in string.ascii_uppercase:
                drive = f"{letter}:\\"
                if Path(drive).exists():
                    drives.append({
                        "name": f"{letter}:",
                        "path": drive,
                        "type": "drive",
                    })
            return {"path": "", "parent": "", "items": drives}
        else:
            path = "/"

    target = Path(path).resolve()
    if not target.exists():
        raise HTTPException(status_code=404, detail="Path not found")
    if not target.is_dir():
        raise HTTPException(status_code=400, detail="Path is not a directory")

    items = []
    try:
        for entry in sorted(target.iterdir(), key=lambda e: e.name.lower()):
            if not entry.is_dir():
                continue
            # Skip hidden dirs (starting with .)
            if entry.name.startswith('.'):
                continue
            # Skip common non-project dirs
            if entry.name in ('__pycache__', 'node_modules', '$Recycle.Bin', 'System Volume Information', 'Recovery', 'PerfLogs'):
                continue
            try:
                # Check if accessible
                has_children = any(True for c in entry.iterdir() if c.is_dir() and not c.name.startswith('.'))
            except PermissionError:
                has_children = False
            items.append({
                "name": entry.name,
                "path": str(entry),
                "type": "directory",
                "hasChildren": has_children,
            })
    except PermissionError:
        raise HTTPException(status_code=403, detail="Permission denied")

    parent = str(target.parent) if target.parent != target else ""
    return {"path": str(target), "parent": parent, "items": items}



@router.get("/files")
async def list_files(path: str = Query("", description="Relative path within workspace")):
    """List directory tree recursively."""
    workspace = Path(get_workspace()).resolve()
    if not workspace.exists():
        workspace.mkdir(parents=True, exist_ok=True)

    if path:
        target = _safe_path(path)
    else:
        target = workspace

    if not target.exists():
        raise HTTPException(status_code=404, detail="Path not found")
    if not target.is_dir():
        raise HTTPException(status_code=400, detail="Path is not a directory")

    tree = _build_tree(target, workspace)
    return {
        "workspace": str(workspace),
        "tree": tree,
    }


@router.get("/files/read")
async def read_file(path: str = Query(..., description="Relative path to file")):
    """Read file content."""
    target = _safe_path(path)
    if not target.exists():
        raise HTTPException(status_code=404, detail="File not found")
    if not target.is_file():
        raise HTTPException(status_code=400, detail="Path is not a file")

    # Check file size (limit to 5MB)
    if target.stat().st_size > 5 * 1024 * 1024:
        raise HTTPException(status_code=413, detail="File too large (max 5MB)")

    try:
        content = target.read_text(encoding="utf-8", errors="replace")
    except Exception as e:
        raise HTTPException(status_code=500, detail=f"Failed to read file: {e}")

    # Detect language from extension
    ext_map = {
        '.py': 'python', '.js': 'javascript', '.jsx': 'javascriptreact',
        '.ts': 'typescript', '.tsx': 'typescriptreact', '.json': 'json',
        '.yaml': 'yaml', '.yml': 'yaml', '.md': 'markdown', '.css': 'css',
        '.html': 'html', '.xml': 'xml', '.sh': 'shell', '.bash': 'shell',
        '.sql': 'sql', '.go': 'go', '.rs': 'rust', '.java': 'java',
        '.c': 'c', '.cpp': 'cpp', '.h': 'c', '.hpp': 'cpp',
        '.rb': 'ruby', '.php': 'php', '.swift': 'swift',
        '.kt': 'kotlin', '.scala': 'scala', '.r': 'r',
        '.toml': 'toml', '.ini': 'ini', '.cfg': 'ini',
        '.dockerfile': 'dockerfile', '.env': 'dotenv',
        '.gitignore': 'plaintext', '.txt': 'plaintext',
    }
    ext = target.suffix.lower()
    language = ext_map.get(ext, 'plaintext')
    if target.name == 'Dockerfile':
        language = 'dockerfile'

    return {
        "path": path,
        "content": content,
        "language": language,
        "size": target.stat().st_size,
    }


@router.post("/files/write")
async def write_file(req: FileWriteRequest):
    """Write/save file content."""
    from forgestudio_ide.routes.ide_ws import notify_file_changed

    target = _safe_path(req.path)
    target.parent.mkdir(parents=True, exist_ok=True)

    try:
        target.write_text(req.content, encoding="utf-8")
    except Exception as e:
        raise HTTPException(status_code=500, detail=f"Failed to write file: {e}")

    # Notify other IDE clients
    try:
        await notify_file_changed(req.path, "modified")
    except Exception:
        pass

    return {"success": True, "path": req.path, "size": target.stat().st_size}


@router.post("/files/create")
async def create_file(req: FileCreateRequest):
    """Create a new file or folder."""
    target = _safe_path(req.path)
    if target.exists():
        raise HTTPException(status_code=409, detail="Path already exists")

    try:
        if req.is_directory:
            target.mkdir(parents=True, exist_ok=True)
        else:
            target.parent.mkdir(parents=True, exist_ok=True)
            target.touch()
    except Exception as e:
        raise HTTPException(status_code=500, detail=f"Failed to create: {e}")

    return {"success": True, "path": req.path, "type": "directory" if req.is_directory else "file"}


@router.put("/files/rename")
async def rename_file(req: FileRenameRequest):
    """Rename a file or folder."""
    source = _safe_path(req.old_path)
    dest = _safe_path(req.new_path)

    if not source.exists():
        raise HTTPException(status_code=404, detail="Source not found")
    if dest.exists():
        raise HTTPException(status_code=409, detail="Destination already exists")

    try:
        dest.parent.mkdir(parents=True, exist_ok=True)
        source.rename(dest)
    except Exception as e:
        raise HTTPException(status_code=500, detail=f"Failed to rename: {e}")

    return {"success": True, "old_path": req.old_path, "new_path": req.new_path}


@router.delete("/files/delete")
async def delete_file(path: str = Query(..., description="Relative path to delete")):
    """Delete a file or folder."""
    target = _safe_path(path)
    if not target.exists():
        raise HTTPException(status_code=404, detail="Path not found")

    try:
        if target.is_dir():
            shutil.rmtree(target)
        else:
            target.unlink()
    except Exception as e:
        raise HTTPException(status_code=500, detail=f"Failed to delete: {e}")

    return {"success": True, "path": path}
