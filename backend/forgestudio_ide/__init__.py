"""
ForgeStudio IDE Server — Python package.

Provides a full-featured IDE backend with:
- File system CRUD
- Git operations
- Interactive terminal (ConPTY on Windows)
- AI Copilot with multi-provider support
"""

__version__ = "1.0.0"

from .app import create_app

__all__ = ["create_app", "__version__"]
