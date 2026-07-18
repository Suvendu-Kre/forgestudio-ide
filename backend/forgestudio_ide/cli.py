"""CLI entry point for forgestudio-ide-server."""
import os
import uvicorn


def main():
    """Run the ForgeStudio IDE server."""
    uvicorn.run(
        "forgestudio_ide.app:create_app",
        factory=True,
        host="0.0.0.0",
        port=int(os.environ.get("PORT", 8000)),
        reload=True,
        log_level="info",
    )


if __name__ == "__main__":
    main()
