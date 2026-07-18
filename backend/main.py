"""
ForgeStudio IDE Server — Standalone entry point.

Usage:
    python main.py
    # or
    uvicorn main:app --reload --host 0.0.0.0 --port 8000
"""
import os
import uvicorn
from dotenv import load_dotenv

# Load .env from current directory
load_dotenv()

from forgestudio_ide.app import create_app

app = create_app()

if __name__ == "__main__":
    uvicorn.run(
        "main:app",
        host="0.0.0.0",
        port=int(os.environ.get("PORT", 8000)),
        reload=True,
        log_level="info",
    )
