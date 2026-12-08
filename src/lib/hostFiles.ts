/**
 * Real host folders for the NOVA Files app, via the browser's File System
 * Access API. The API is Chromium-only and entirely permission-gated: the
 * user must explicitly pick a folder, and every read/write goes through the
 * browser's own permission prompts. Nothing here reaches the network, works
 * in the background, or touches disk outside the picked folder — the public
 * web deployment gains real host folders without any change to its sandbox
 * posture, and browsers without the API hide the feature completely.
 *
 * Design notes:
 * - The picked root handle can optionally be persisted in IndexedDB
 *   (`handles` store). Handles are structured-cloneable in Chromium; in
 *   browsers where they are not, persistence is skipped silently.
 * - Permission can be revoked at any time. Every operation maps
 *   NotAllowedError to a permission problem the UI surfaces as a reconnect
 *   prompt — never as an unhandled exception.
 * - Sizes/listings stat every file (getFile() is metadata-only). Directories
 *   with pathological entry counts are capped before display.
 */

export type HostEntryKind = 'file' | 'directory';

export interface HostEntry {
  name: string;
  kind: HostEntryKind;
  size: number | null;
  modifiedAt: string | null;
  handle: FileSystemHandle;
}

/** Maximum number of entries rendered in one directory (after sorting). */
export const HOST_LIST_LIMIT = 300;
/** Files larger than this open as "not previewable" instead of loading. */
export const HOST_TEXT_MAX_BYTES = 2 * 1024 * 1024;
/** Uploads into a host folder buffer in memory — cap them. */
export const HOST_UPLOAD_MAX_BYTES = 25 * 1024 * 1024;

export function isHostFolderSupported(): boolean {
  return typeof window !== 'undefined' && typeof window.showDirectoryPicker === 'function';
}

const TEXT_EXTENSIONS = new Set([
  'txt', 'md', 'markdown', 'csv', 'json', 'log', 'xml', 'yml', 'yaml', 'ini', 'conf', 'cfg',
  'html', 'htm', 'css', 'js', 'mjs', 'cjs', 'ts', 'tsx', 'jsx', 'svg', 'sh', 'py', 'rs', 'go',
  'java', 'c', 'h', 'cpp', 'hpp', 'cs', 'rb', 'php', 'sql', 'env', 'gitignore', 'dockerfile',
  'toml', 'properties', 'gradle', 'ps1', 'bat', 'cmd', 'editorconfig',
]);

const TEXT_MIME_PREFIXES = ['text/', 'application/json', 'application/xml', 'application/javascript', 'application/x-javascript', 'application/x-sh'];

/** True when a file with this name/mime type is plausibly plain text. */
export function isTextLikeName(name: string, mimeType = ''): boolean {
  const base = name.toLowerCase().split('/').pop() ?? '';
  if (base === 'dockerfile' || base === 'makefile' || base === 'license' || base === 'readme') return true;
  const dot = base.lastIndexOf('.');
  const extension = dot > 0 ? base.slice(dot + 1) : '';
  if (extension && TEXT_EXTENSIONS.has(extension)) return true;
  const mime = mimeType.toLowerCase();
  if (!mime || mime === 'application/octet-stream') return false;
  return TEXT_MIME_PREFIXES.some((prefix) => mime.startsWith(prefix));
}

/** True when a host file can be opened in the NOVA text editor. */
export function canPreviewAsText(name: string, size: number, mimeType = ''): boolean {
  return size <= HOST_TEXT_MAX_BYTES && isTextLikeName(name, mimeType);
}

/** Folders first, then case-insensitive name order. Stable for equal names. */
export function sortHostEntries<T extends { name: string; kind: HostEntryKind }>(entries: T[]): T[] {
  return [...entries].sort((a, b) => {
    if (a.kind !== b.kind) return a.kind === 'directory' ? -1 : 1;
    return a.name.toLowerCase().localeCompare(b.name.toLowerCase()) || a.name.localeCompare(b.name);
  });
}

export async function queryHostPermission(handle: FileSystemHandle, mode: 'read' | 'readwrite' = 'readwrite'): Promise<PermissionState> {
  try {
    return await handle.queryPermission({ mode });
  } catch {
    return 'denied';
  }
}

export async function requestHostPermission(handle: FileSystemHandle, mode: 'read' | 'readwrite' = 'readwrite'): Promise<PermissionState> {
  try {
    return await handle.requestPermission({ mode });
  } catch {
    return 'denied';
  }
}

/**
 * Lists a directory, newest work first: directories and files mixed, sorted
 * by the shared comparator. Individual stat failures degrade to size/date
 * being null rather than failing the whole listing. Caller decides how many
 * entries to display; the returned list is fully sorted.
 */
export async function listHostDirectory(directory: FileSystemDirectoryHandle): Promise<HostEntry[]> {
  const entries: HostEntry[] = [];
  for await (const handle of directory.values()) {
    if (handle.kind === 'directory') {
      entries.push({ name: handle.name, kind: 'directory', size: null, modifiedAt: null, handle });
      continue;
    }
    try {
      const file = await (handle as FileSystemFileHandle).getFile();
      entries.push({
        name: handle.name,
        kind: 'file',
        size: file.size,
        modifiedAt: Number.isFinite(file.lastModified) && file.lastModified > 0 ? new Date(file.lastModified).toISOString() : null,
        handle,
      });
    } catch {
      entries.push({ name: handle.name, kind: 'file', size: null, modifiedAt: null, handle });
    }
  }
  return sortHostEntries(entries);
}

/** Reads a text file; refuses files above HOST_TEXT_MAX_BYTES. */
export async function readHostTextFile(fileHandle: FileSystemFileHandle): Promise<string> {
  const file = await fileHandle.getFile();
  if (file.size > HOST_TEXT_MAX_BYTES) {
    throw new Error(`This file is ${(file.size / (1024 * 1024)).toFixed(1)} MB — the built-in editor handles files up to ${HOST_TEXT_MAX_BYTES / (1024 * 1024)} MB. Download a copy instead.`);
  }
  const buffer = await file.arrayBuffer();
  return new TextDecoder('utf-8', { fatal: false }).decode(buffer);
}

/** Writes text back to a real file on disk. Caller confirms intent first. */
export async function writeHostTextFile(fileHandle: FileSystemFileHandle, content: string): Promise<void> {
  const writable = await fileHandle.createWritable();
  try {
    await writable.write(content);
  } finally {
    await writable.close();
  }
}

/** Writes a binary payload (used by host-folder upload). */
export async function writeHostBytes(fileHandle: FileSystemFileHandle, data: ArrayBuffer): Promise<void> {
  const writable = await fileHandle.createWritable();
  try {
    await writable.write(data);
  } finally {
    await writable.close();
  }
}

export function isHostAbortError(error: unknown): boolean {
  return error instanceof DOMException && error.name === 'AbortError';
}

export function isHostPermissionError(error: unknown): boolean {
  return error instanceof DOMException && (error.name === 'NotAllowedError' || error.name === 'SecurityError');
}

export function isHostNotFoundError(error: unknown): boolean {
  return error instanceof DOMException && (error.name === 'NotFoundError' || error.name === 'InvalidStateError');
}

/**
 * Maps an unknown error thrown by the host layer to a user-facing message.
 * Returns null for user-cancelled operations (AbortError) — callers should
 * stay silent in that case.
 */
export function hostErrorMessage(error: unknown, fallback = 'The host folder operation failed.'): string | null {
  if (isHostAbortError(error)) return null;
  if (isHostPermissionError(error)) return 'Permission for this folder was denied or revoked. Reconnect it to continue.';
  if (isHostNotFoundError(error)) return 'That file or folder no longer exists on disk. The listing was refreshed.';
  if (error instanceof DOMException && error.name === 'NotReadableError') return 'The file could not be read — it may be open in another app or on a removed drive.';
  if (error instanceof DOMException && error.name === 'NoModificationAllowedError') return 'The folder is read-only (or the file is write-protected) — NOVA cannot save changes to it.';
  if (error instanceof TypeError) return 'The browser refused the operation — the file system may be busy or the file is locked by another app.';
  if (error instanceof Error) return error.message;
  return fallback;
}
