/**
 * localFs — client-side file system access using the browser
 * File System Access API (window.showDirectoryPicker).
 *
 * This lets the IDE open and edit a folder on the *user's own machine*
 * (like Cursor/VS Code desktop) instead of the server/pod filesystem.
 *
 * The API surface here mirrors the server file endpoints (build tree,
 * read, write, create, rename, delete) so IDEPage can branch on mode
 * with minimal changes. Node shapes and language detection match the
 * backend (`_build_tree` and the read_file ext_map) so downstream
 * components (FileExplorer, EditorPanel, QuickOpenPalette) work unchanged.
 */

// Directories that clutter the tree — kept in sync with backend _build_tree.
const SKIP_DIRS = new Set([
  '__pycache__', 'node_modules', '.venv', '.git', 'venv', 'dist', 'build',
]);

// Extension → Monaco language id. Kept in sync with backend read_file ext_map.
const EXT_LANG = {
  py: 'python', js: 'javascript', jsx: 'javascriptreact',
  ts: 'typescript', tsx: 'typescriptreact', json: 'json',
  yaml: 'yaml', yml: 'yaml', md: 'markdown', css: 'css',
  html: 'html', xml: 'xml', sh: 'shell', bash: 'shell',
  sql: 'sql', go: 'go', rs: 'rust', java: 'java',
  c: 'c', cpp: 'cpp', h: 'c', hpp: 'cpp',
  rb: 'ruby', php: 'php', swift: 'swift',
  kt: 'kotlin', scala: 'scala', r: 'r',
  toml: 'toml', ini: 'ini', cfg: 'ini',
  dockerfile: 'dockerfile', env: 'dotenv',
  gitignore: 'plaintext', txt: 'plaintext',
};

const MAX_DEPTH = 10;
const MAX_FILE_SIZE = 5 * 1024 * 1024; // 5MB, mirrors backend limit

/** True if the browser supports the File System Access API. */
export function isSupported() {
  return typeof window !== 'undefined' && typeof window.showDirectoryPicker === 'function';
}

function detectLanguage(name) {
  if (name === 'Dockerfile') return 'dockerfile';
  const ext = name.includes('.') ? name.split('.').pop().toLowerCase() : '';
  return EXT_LANG[ext] || 'plaintext';
}

/**
 * Prompt the user to pick a directory from their local machine.
 * Returns a FileSystemDirectoryHandle, or null if the user cancels.
 */
export async function pickDirectory() {
  if (!isSupported()) {
    throw new Error('File System Access API is not supported in this browser.');
  }
  try {
    return await window.showDirectoryPicker({ mode: 'readwrite' });
  } catch (err) {
    // AbortError = user dismissed the picker
    if (err && err.name === 'AbortError') return null;
    throw err;
  }
}

/**
 * Ensure we have permission on a handle. Returns true if granted.
 * @param {FileSystemHandle} handle
 * @param {boolean} readwrite
 */
export async function verifyPermission(handle, readwrite = true) {
  if (!handle) return false;
  const opts = { mode: readwrite ? 'readwrite' : 'read' };
  if ((await handle.queryPermission(opts)) === 'granted') return true;
  if ((await handle.requestPermission(opts)) === 'granted') return true;
  return false;
}

/**
 * Recursively build a file tree from a directory handle.
 * Produces the same node shape as the backend:
 *   directory: { name, path, type: 'directory', children }
 *   file:      { name, path, type: 'file' }
 * Paths are forward-slash relative to the root.
 */
export async function buildTree(dirHandle, base = '', depth = 0) {
  if (depth > MAX_DEPTH) return [];

  const dirs = [];
  const files = [];

  for await (const [name, handle] of dirHandle.entries()) {
    const rel = base ? `${base}/${name}` : name;
    if (handle.kind === 'directory') {
      if (SKIP_DIRS.has(name)) continue;
      const children = await buildTree(handle, rel, depth + 1);
      dirs.push({ name, path: rel, type: 'directory', children });
    } else {
      files.push({ name, path: rel, type: 'file' });
    }
  }

  const byName = (a, b) => a.name.toLowerCase().localeCompare(b.name.toLowerCase());
  dirs.sort(byName);
  files.sort(byName);
  return [...dirs, ...files];
}

/**
 * Resolve a relative path to its parent directory handle + final segment.
 * @param {FileSystemDirectoryHandle} rootHandle
 * @param {string} relPath forward-slash separated
 * @param {boolean} create create intermediate directories if missing
 */
async function resolveParent(rootHandle, relPath, create = false) {
  const parts = relPath.split('/').filter(Boolean);
  const name = parts.pop();
  let dir = rootHandle;
  for (const part of parts) {
    dir = await dir.getDirectoryHandle(part, { create });
  }
  return { dir, name };
}

async function getFileHandle(rootHandle, relPath, create = false) {
  const { dir, name } = await resolveParent(rootHandle, relPath, create);
  return dir.getFileHandle(name, { create });
}

/** Read a file's text content. Returns { path, content, language }. */
export async function readFile(rootHandle, relPath) {
  const fileHandle = await getFileHandle(rootHandle, relPath, false);
  const file = await fileHandle.getFile();
  if (file.size > MAX_FILE_SIZE) {
    throw new Error('File too large (max 5MB)');
  }
  const content = await file.text();
  return {
    path: relPath,
    content,
    language: detectLanguage(relPath.split('/').pop() || ''),
  };
}

/** Write text content to a file, creating it (and parents) if needed. */
export async function writeFile(rootHandle, relPath, content) {
  const fileHandle = await getFileHandle(rootHandle, relPath, true);
  const writable = await fileHandle.createWritable();
  await writable.write(content ?? '');
  await writable.close();
  return { success: true, path: relPath };
}

/** Create a new file or directory (with intermediate directories). */
export async function createEntry(rootHandle, relPath, isDir) {
  const { dir, name } = await resolveParent(rootHandle, relPath, true);
  if (isDir) {
    await dir.getDirectoryHandle(name, { create: true });
  } else {
    await dir.getFileHandle(name, { create: true });
  }
  return { success: true, path: relPath };
}

/** Delete a file or directory (recursively). */
export async function deleteEntry(rootHandle, relPath) {
  const { dir, name } = await resolveParent(rootHandle, relPath, false);
  await dir.removeEntry(name, { recursive: true });
  return { success: true, path: relPath };
}

/**
 * Recursively copy a directory handle's contents into a destination handle.
 */
async function copyDirectory(srcDirHandle, destDirHandle) {
  for await (const [name, handle] of srcDirHandle.entries()) {
    if (handle.kind === 'directory') {
      const childDest = await destDirHandle.getDirectoryHandle(name, { create: true });
      await copyDirectory(handle, childDest);
    } else {
      const file = await handle.getFile();
      const destFile = await destDirHandle.getFileHandle(name, { create: true });
      const writable = await destFile.createWritable();
      await writable.write(await file.arrayBuffer());
      await writable.close();
    }
  }
}

/**
 * Rename/move an entry. The File System Access API has no native rename,
 * so this copies to the new location then deletes the original.
 */
export async function renameEntry(rootHandle, oldPath, newPath) {
  const srcParent = await resolveParent(rootHandle, oldPath, false);
  const destParent = await resolveParent(rootHandle, newPath, true);

  // Determine whether the source is a file or directory.
  let isDir = false;
  try {
    await srcParent.dir.getFileHandle(srcParent.name, { create: false });
  } catch {
    isDir = true;
  }

  if (isDir) {
    const srcDir = await srcParent.dir.getDirectoryHandle(srcParent.name, { create: false });
    const destDir = await destParent.dir.getDirectoryHandle(destParent.name, { create: true });
    await copyDirectory(srcDir, destDir);
  } else {
    const srcFile = await srcParent.dir.getFileHandle(srcParent.name, { create: false });
    const file = await srcFile.getFile();
    const destFile = await destParent.dir.getFileHandle(destParent.name, { create: true });
    const writable = await destFile.createWritable();
    await writable.write(await file.arrayBuffer());
    await writable.close();
  }

  await srcParent.dir.removeEntry(srcParent.name, { recursive: true });
  return { success: true, oldPath, newPath };
}

/* ── Handle persistence (IndexedDB) ─────────────────────────────────────
 * Directory handles are serializable via IndexedDB (not localStorage), so
 * the last-opened folder can be restored across reloads. A permission
 * re-prompt is still required on restore for security.
 */

const DB_NAME = 'forgestudio-ide';
const STORE_NAME = 'handles';
const HANDLE_KEY = 'lastDirHandle';

function openDb() {
  return new Promise((resolve, reject) => {
    if (typeof indexedDB === 'undefined') {
      reject(new Error('IndexedDB not available'));
      return;
    }
    const req = indexedDB.open(DB_NAME, 1);
    req.onupgradeneeded = () => {
      req.result.createObjectStore(STORE_NAME);
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
}

/** Persist the last-opened directory handle. */
export async function saveHandle(handle) {
  try {
    const db = await openDb();
    await new Promise((resolve, reject) => {
      const tx = db.transaction(STORE_NAME, 'readwrite');
      tx.objectStore(STORE_NAME).put(handle, HANDLE_KEY);
      tx.oncomplete = () => resolve();
      tx.onerror = () => reject(tx.error);
    });
    db.close();
  } catch {
    // Non-fatal: persistence is a convenience only.
  }
}

/** Load the last-opened directory handle (or null). */
export async function loadHandle() {
  try {
    const db = await openDb();
    const handle = await new Promise((resolve, reject) => {
      const tx = db.transaction(STORE_NAME, 'readonly');
      const req = tx.objectStore(STORE_NAME).get(HANDLE_KEY);
      req.onsuccess = () => resolve(req.result || null);
      req.onerror = () => reject(req.error);
    });
    db.close();
    return handle;
  } catch {
    return null;
  }
}

/** Clear the persisted directory handle. */
export async function clearHandle() {
  try {
    const db = await openDb();
    await new Promise((resolve, reject) => {
      const tx = db.transaction(STORE_NAME, 'readwrite');
      tx.objectStore(STORE_NAME).delete(HANDLE_KEY);
      tx.oncomplete = () => resolve();
      tx.onerror = () => reject(tx.error);
    });
    db.close();
  } catch {
    // Non-fatal.
  }
}

export default {
  isSupported,
  pickDirectory,
  verifyPermission,
  buildTree,
  readFile,
  writeFile,
  createEntry,
  deleteEntry,
  renameEntry,
  saveHandle,
  loadHandle,
  clearHandle,
};
