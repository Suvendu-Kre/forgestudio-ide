"""
ForgeStudio IDE — FastAPI Application Factory.

Creates and configures the FastAPI app with all IDE routes, CORS, and workspace setup.
"""
from __future__ import annotations

import logging
import os
import sys
from contextlib import asynccontextmanager
from pathlib import Path

from fastapi import FastAPI
from fastapi.middleware.cors import CORSMiddleware

# ── Logging ──────────────────────────────────────────────────────────────────
logging.basicConfig(
    level=logging.INFO,
    format="%(asctime)s | %(levelname)-7s | %(name)-30s | %(message)s",
    datefmt="%H:%M:%S",
    stream=sys.stdout,
)
logger = logging.getLogger("forgestudio-ide")

# Suppress noisy Windows Proactor ConnectionResetError
logging.getLogger("asyncio").setLevel(logging.WARNING)


def create_app(workspace: str | None = None) -> FastAPI:
    """Create and configure the ForgeStudio IDE FastAPI application.

    Args:
        workspace: Optional workspace root path. Defaults to IDE_WORKSPACE_ROOT
                   env var, or ./workspace relative to the backend directory.
    """

    @asynccontextmanager
    async def lifespan(app: FastAPI):
        logger.info("=" * 60)
        logger.info("  ForgeStudio IDE Server v1.0.0 starting up")
        logger.info("=" * 60)

        # ── Workspace Setup ────────────────────────────────────────
        from forgestudio_ide.routes.ide import set_workspace

        ws_path_str = workspace or os.environ.get("IDE_WORKSPACE_ROOT", "")
        if not ws_path_str:
            ws_path_str = str(Path(__file__).resolve().parent.parent / "workspace")

        ws_path = Path(ws_path_str)
        if not ws_path.exists():
            ws_path.mkdir(parents=True, exist_ok=True)
        set_workspace(str(ws_path.resolve()))
        logger.info("IDE workspace root: %s", ws_path.resolve())

        logger.info("=" * 60)
        logger.info("  ForgeStudio IDE ready. All systems online.")
        logger.info("=" * 60)

        yield

        logger.info("ForgeStudio IDE shutting down")

    app = FastAPI(
        title="ForgeStudio IDE",
        version="1.0.0",
        description="Full-featured web IDE backend with AI Copilot, Git, and Terminal",
        lifespan=lifespan,
    )

    # CORS — allow all origins for standalone usage
    app.add_middleware(
        CORSMiddleware,
        allow_origins=["*"],
        allow_credentials=True,
        allow_methods=["*"],
        allow_headers=["*"],
    )

    # Register routers
    from forgestudio_ide.routes.ide import router as ide_router
    from forgestudio_ide.routes.ide_ws import router as ide_ws_router
    from forgestudio_ide.routes.git import router as git_router
    from forgestudio_ide.routes.terminal import router as terminal_router
    from forgestudio_ide.routes.copilot_ws import router as copilot_ws_router

    app.include_router(ide_router)
    app.include_router(ide_ws_router)
    app.include_router(git_router)
    app.include_router(terminal_router)
    app.include_router(copilot_ws_router)

    @app.get("/", tags=["Root"])
    async def root():
        return {
            "app": "ForgeStudio IDE",
            "version": "1.0.0",
            "docs": "/docs",
        }

    @app.get("/api/health", tags=["Health"])
    async def health():
        return {"status": "healthy", "service": "forgestudio-ide-server"}

    return app
