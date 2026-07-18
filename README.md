# ForgeStudio IDE

A standalone, full-featured web IDE with AI Copilot, Git integration, and terminal — packaged for reuse in any project.

## Features

- 📁 **File Explorer** — Tree view with create, rename, delete
- ✏️ **Monaco Editor** — Syntax highlighting, multi-tab editing
- 🤖 **AI Copilot** — Multi-provider AI assistant (Groq, Google, Anthropic)
- 🖥️ **Terminal** — Full interactive terminal (ConPTY on Windows)
- 🔀 **Git Integration** — Stage, commit, push, pull, branch management
- 🔍 **Quick Open** — Ctrl+P file search palette
- 📂 **Folder Picker** — Open a folder on **your own machine** (like Cursor/VS Code desktop) or browse the server filesystem

## Open Folder modes

"Open Folder" supports two modes automatically:

| Mode | When it's used | What you browse | Backend needed |
|------|----------------|-----------------|----------------|
| **Local** (default in Chromium) | Chromium browser (Chrome/Edge/Brave) over HTTPS or `localhost` | A folder on **the machine running the browser** — files never leave your computer | No (file ops run in the browser) |
| **Server** (fallback) | Firefox/Safari, or non-secure origins | The server/pod filesystem where the app is deployed | Yes |

### Local mode (like Cursor desktop)

When you click **Open Folder** in a supported browser, the native OS folder picker appears and you edit files directly on your local disk via the browser [File System Access API](https://developer.mozilla.org/en-US/docs/Web/API/File_System_API). This is what you want when the IDE is deployed remotely (e.g. on Kubernetes) but you're opening the URL from your own laptop and want to edit *your* files — not the pod's.

Local mode requirements and limits:

- **Chromium-based browser** (Chrome, Edge, Brave). Firefox/Safari fall back to server mode.
- **Secure context**: served over **HTTPS** (or `http://localhost`). Otherwise the browser blocks folder access and the app falls back to server mode. When deploying behind a Kubernetes Ingress, terminate TLS so the app is served over HTTPS.
- **AI Copilot** works on local files — file edits the AI proposes are applied to your local folder.
- **Terminal** and **Git** are hidden in local mode: they run inside the server/pod and cannot operate on files on your machine.
- The last-opened folder is remembered (via IndexedDB); on reload you'll be asked to re-grant permission.

## Quick Start

### Backend (Python)

```bash
cd backend
pip install -r requirements.txt
# Create .env with your API keys (see .env.example)
python main.py
```

### Frontend (React)

```bash
cd frontend
npm install
npm run dev
```

Open `http://localhost:3000` — the IDE connects to the backend at `http://127.0.0.1:8000`.

## Using as a Package

### Frontend (npm)

```bash
npm install forgestudio-ide
```

```jsx
import { IDEPage } from 'forgestudio-ide';

function App() {
  return <IDEPage onBack={() => navigate('/')} />;
}
```

### Backend (pip)

```bash
pip install forgestudio-ide-server
```

```python
from forgestudio_ide import create_app

app = create_app(workspace="/path/to/workspace")
# Run with: uvicorn main:app
```

## Environment Variables

| Variable | Description | Required |
|----------|-------------|----------|
| `GROQ_API_KEY` | Groq API key (free tier) for Llama/Mixtral models | For Copilot |
| `GOOGLE_API_KEY` | Google AI API key for Gemini models | For Copilot |
| `ANTHROPIC_API_KEY` | Anthropic API key for Claude models | For Copilot |
| `IDE_WORKSPACE_ROOT` | Default workspace directory | No (defaults to `./workspace`) |

## License

MIT
