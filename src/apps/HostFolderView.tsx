import { forwardRef, useCallback, useEffect, useImperativeHandle, useRef, useState } from 'react';
import {
  ArrowLeft, ChevronRight, Download, File, FilePlus2, FileText, Folder, FolderOpen, FolderPlus,
  HardDrive, Info, RotateCw, Search, ShieldCheck, Trash2, Upload, X, Files,
} from 'lucide-react';
import { useNotifications } from '../context/NotificationContext';
import { deleteRecord, getRecord, putRecord } from '../lib/db';
import {
  HOST_LIST_LIMIT, HOST_UPLOAD_MAX_BYTES, canPreviewAsText, hostErrorMessage, isHostFolderSupported,
  isHostPermissionError, listHostDirectory, queryHostPermission, readHostTextFile, requestHostPermission,
  writeHostBytes, writeHostTextFile, type HostEntry,
} from '../lib/hostFiles';
import { validateFileName } from '../lib/files';
import { formatBytes, formatDateTime } from '../lib/utils';
import { usePhoneLayout } from '../hooks/useMediaQuery';
import { useModalFocus } from '../hooks/useModalFocus';

const HANDLE_KEY = 'host-root-folder';

type HostView = 'loading' | 'pick' | 'permission' | 'ready';

interface EditorState {
  handle: FileSystemFileHandle;
  name: string;
  original: string;
  content: string;
}

/**
 * "This PC" — browse a real folder on the user's computer through the File
 * System Access API. Never available unless the browser supports the API and
 * the user explicitly granted a folder; everything else hides the feature.
 */
export interface HostFolderHandle { canLeave: () => boolean }
const HostFolderView = forwardRef<HostFolderHandle, { onExit: () => void }>(function HostFolderView({ onExit }, ref) {
  const { notify } = useNotifications();
  const isPhone = usePhoneLayout();
  const [view, setView] = useState<HostView>('loading');
  const [savedName, setSavedName] = useState('');
  const [stack, setStack] = useState<{ name: string; handle: FileSystemDirectoryHandle }[]>([]);
  const [entries, setEntries] = useState<HostEntry[] | null>(null);
  const [listing, setListing] = useState(false);
  const [banner, setBanner] = useState<string | null>(null);
  const [needsReconnect, setNeedsReconnect] = useState(false);
  const [query, setQuery] = useState('');
  const [selectedName, setSelectedName] = useState<string | null>(null);
  const [editor, setEditor] = useState<EditorState | null>(null);
  const [blocked, setBlocked] = useState<{ name: string; handle: FileSystemFileHandle; size: number } | null>(null);
  const [dialog, setDialog] = useState<{ mode: 'new-folder' | 'new-file'; name: string } | null>(null);
  const [busy, setBusy] = useState(false);
  const uploadRef = useRef<HTMLInputElement>(null);
  const dialogRef = useModalFocus<HTMLFormElement>(Boolean(dialog), () => setDialog(null));

  const supported = isHostFolderSupported();
  const currentDir = stack[stack.length - 1]?.handle ?? null;
  const editorDirty = Boolean(editor && editor.content !== editor.original);
  const canLeave = useCallback(() => !editorDirty || window.confirm('Discard unsaved changes to this real file?'), [editorDirty]);
  useImperativeHandle(ref, () => ({ canLeave }), [canLeave]);
  const exit = useCallback(() => {
    if (canLeave()) onExit();
  }, [canLeave, onExit]);

  const persistHandle = useCallback(async (handle: FileSystemDirectoryHandle) => {
    try {
      await putRecord('handles', { key: HANDLE_KEY, handle });
    } catch {
      // Handle persistence is best-effort (not cloneable everywhere). The session still works.
    }
  }, []);

  const loadDirectory = useCallback(async (directory: FileSystemDirectoryHandle) => {
    setListing(true);
    setSelectedName(null);
    setQuery('');
    try {
      const listingEntries = await listHostDirectory(directory);
      setEntries(listingEntries);
      setBanner(null);
      setNeedsReconnect(false);
    } catch (error) {
      if (isHostPermissionError(error)) {
        setNeedsReconnect(true);
        setBanner('Permission for this folder was denied or revoked.');
      } else {
        setBanner(hostErrorMessage(error) ?? 'Could not list this folder.');
      }
      setEntries([]);
    } finally {
      setListing(false);
    }
  }, []);

  const enterRoot = useCallback((handle: FileSystemDirectoryHandle) => {
    setStack([{ name: handle.name, handle }]);
    setView('ready');
    void loadDirectory(handle);
  }, [loadDirectory]);

  // Restore a previously connected folder on mount (Chromium persists the handle in IDB).
  useEffect(() => {
    if (!supported) { setView('pick'); return; }
    let cancelled = false;
    (async () => {
      try {
        const stored = await getRecord<{ key: string; handle: FileSystemDirectoryHandle }>('handles', HANDLE_KEY);
        if (cancelled) return;
        if (!stored?.handle) { setView('pick'); return; }
        setSavedName(stored.handle.name);
        const state = await queryHostPermission(stored.handle, 'readwrite');
        if (cancelled) return;
        if (state === 'granted') enterRoot(stored.handle);
        else { setStack([{ name: stored.handle.name, handle: stored.handle }]); setView('permission'); }
      } catch {
        if (!cancelled) setView('pick');
      }
    })();
    return () => { cancelled = true; };
  }, [supported, enterRoot]);

  // Unsaved host edits block the window close and trigger beforeunload, like the virtual editor.
  useEffect(() => {
    const guardClose = (event: Event) => {
      const detail = (event as CustomEvent<{ appId?: string }>).detail;
      if (detail?.appId === 'files' && editorDirty && !window.confirm('Close Files and discard unsaved changes to the real file?')) event.preventDefault();
    };
    const guardUnload = (event: BeforeUnloadEvent) => {
      if (!editorDirty) return;
      event.preventDefault();
      event.returnValue = '';
    };
    window.addEventListener('nova:before-close-window', guardClose);
    window.addEventListener('beforeunload', guardUnload);
    return () => {
      window.removeEventListener('nova:before-close-window', guardClose);
      window.removeEventListener('beforeunload', guardUnload);
    };
  }, [editorDirty]);

  const reportError = useCallback((error: unknown, fallback = 'The host folder operation failed.') => {
    if (isHostPermissionError(error)) {
      setNeedsReconnect(true);
      setBanner('Permission for this folder was denied or revoked.');
      return;
    }
    const message = hostErrorMessage(error, fallback);
    if (message) setBanner(message);
  }, []);

  const pickFolder = useCallback(async () => {
    if (!window.showDirectoryPicker) return;
    try {
      const handle = await window.showDirectoryPicker({ id: 'nova-host-folder', mode: 'readwrite', startIn: 'documents' });
      await persistHandle(handle);
      notify({ title: 'Folder connected', message: `NOVA can now browse “${handle.name}” — and only that folder.`, tone: 'success' });
      enterRoot(handle);
    } catch (error) {
      const message = hostErrorMessage(error);
      if (message) setBanner(message);
    }
  }, [enterRoot, notify, persistHandle]);

  const reconnect = useCallback(async () => {
    const root = stack[0]?.handle;
    if (!root) { setView('pick'); return; }
    const state = await requestHostPermission(root, 'readwrite');
    if (state === 'granted') enterRoot(root);
    else setBanner('Permission was not granted. NOVA still cannot touch this folder.');
  }, [enterRoot, stack]);

  const disconnect = useCallback(() => {
    const name = stack[0]?.name ?? savedName;
    if (!window.confirm(`Disconnect “${name || 'this folder'}”? NOVA forgets the folder reference; your files stay on disk untouched.`)) return;
    void deleteRecord('handles', HANDLE_KEY).catch(() => undefined);
    setStack([]);
    setEntries(null);
    setEditor(null);
    setBlocked(null);
    setBanner(null);
    setNeedsReconnect(false);
    setView('pick');
  }, [savedName, stack]);

  const openEntry = useCallback((entry: HostEntry) => {
    if (entry.kind === 'directory') {
      if (editorDirty && !window.confirm('Open that folder and discard unsaved changes to the real file?')) return;
      const handle = entry.handle as FileSystemDirectoryHandle;
      setStack((current) => [...current, { name: entry.name, handle }]);
      setEditor(null);
      setBlocked(null);
      void loadDirectory(handle);
      return;
    }
    const handle = entry.handle as FileSystemFileHandle;
    const size = entry.size ?? 0;
    if (canPreviewAsText(entry.name, size)) {
      void readHostTextFile(handle)
        .then((content) => { setEditor({ handle, name: entry.name, original: content, content }); setBlocked(null); })
        .catch((error) => reportError(error, 'Could not read that file.'));
    } else {
      setBlocked({ name: entry.name, handle, size });
      setEditor(null);
    }
  }, [editorDirty, loadDirectory, reportError]);

  const navigateToDepth = useCallback((depth: number) => {
    if (editorDirty && !window.confirm('Go back and discard unsaved changes to the real file?')) return;
    setStack((current) => {
      const next = current.slice(0, depth + 1);
      void loadDirectory(next[next.length - 1].handle);
      return next;
    });
    setEditor(null);
    setBlocked(null);
  }, [editorDirty, loadDirectory]);

  const parentDirectory = useCallback(() => { if (stack.length > 1) navigateToDepth(stack.length - 2); }, [navigateToDepth, stack.length]);

  const visibleEntries = (entries ?? []).filter((entry) => entry.name.toLowerCase().includes(query.trim().toLowerCase()));
  const truncated = visibleEntries.length > HOST_LIST_LIMIT;
  const shownEntries = truncated ? visibleEntries.slice(0, HOST_LIST_LIMIT) : visibleEntries;
  const selected = (entries ?? []).find((entry) => entry.name === selectedName) ?? null;

  const submitDialog = useCallback(async () => {
    if (!dialog || !currentDir) return;
    setBusy(true);
    try {
      const name = validateFileName(dialog.name);
      if ((entries ?? []).some((entry) => entry.name.toLowerCase() === name.toLowerCase())) {
        throw new Error('An item with that name already exists in this folder.');
      }
      if (dialog.mode === 'new-folder') {
        await currentDir.getDirectoryHandle(name, { create: true });
      } else {
        const handle = await currentDir.getFileHandle(name, { create: true });
        await writeHostTextFile(handle, '');
      }
      setDialog(null);
      notify({ title: dialog.mode === 'new-folder' ? 'Folder created' : 'File created', message: `${name} is now on your disk.`, tone: 'success' });
      await loadDirectory(currentDir);
    } catch (error) {
      reportError(error, 'Could not create that item.');
    } finally {
      setBusy(false);
    }
  }, [currentDir, dialog, entries, loadDirectory, notify, reportError]);

  const uploadFile = useCallback(async (file?: File) => {
    if (!file || !currentDir) return;
    setBusy(true);
    try {
      if (file.size > HOST_UPLOAD_MAX_BYTES) {
        throw new Error(`Uploads into a host folder are limited to ${HOST_UPLOAD_MAX_BYTES / (1024 * 1024)} MB — this file is ${(file.size / (1024 * 1024)).toFixed(1)} MB.`);
      }
      if ((entries ?? []).some((entry) => entry.name.toLowerCase() === file.name.toLowerCase())) {
        throw new Error('An item with that name already exists in this folder. Rename the upload first.');
      }
      const handle = await currentDir.getFileHandle(file.name, { create: true });
      await writeHostBytes(handle, await file.arrayBuffer());
      notify({ title: 'File copied', message: `${file.name} is now on your disk (in the connected folder).`, tone: 'success' });
      await loadDirectory(currentDir);
    } catch (error) {
      reportError(error, 'Upload failed.');
    } finally {
      setBusy(false);
    }
  }, [currentDir, entries, loadDirectory, notify, reportError]);

  const downloadEntry = useCallback((entry: HostEntry) => {
    const handle = entry.handle as FileSystemFileHandle;
    void handle.getFile().then((file) => {
      const url = URL.createObjectURL(file);
      const anchor = document.createElement('a');
      anchor.href = url;
      anchor.download = file.name;
      anchor.click();
      URL.revokeObjectURL(url);
    }).catch((error) => reportError(error, 'Download failed.'));
  }, [reportError]);

  const deleteEntry = useCallback((entry: HostEntry) => {
    if (!currentDir) return;
    const prompt = entry.kind === 'directory'
      ? `Permanently delete the folder “${entry.name}” and EVERYTHING inside it from this computer? This cannot be undone.`
      : `Permanently delete “${entry.name}” from this computer? This cannot be undone.`;
    if (!window.confirm(prompt)) return;
    void currentDir.removeEntry(entry.name, { recursive: entry.kind === 'directory' })
      .then(() => {
        notify({ title: 'Deleted from disk', message: `${entry.name} was removed from your real folder.`, tone: 'success' });
        return loadDirectory(currentDir);
      })
      .catch((error) => reportError(error, 'Delete failed.'));
  }, [currentDir, loadDirectory, notify, reportError]);

  const saveEditor = useCallback(() => {
    if (!editor) return;
    void writeHostTextFile(editor.handle, editor.content)
      .then(() => {
        setEditor((current) => (current ? { ...current, original: current.content } : current));
        notify({ title: 'Saved to disk', message: `${editor.name} was written to your real folder.`, tone: 'success' });
        if (currentDir) void loadDirectory(currentDir);
      })
      .catch((error) => reportError(error, 'Save failed.'));
  }, [currentDir, editor, loadDirectory, notify, reportError]);

  const closeEditor = useCallback(() => {
    if (editorDirty && !window.confirm('Discard unsaved changes to this real file?')) return;
    setEditor(null);
  }, [editorDirty]);

  // --- render ---------------------------------------------------------------

  if (!supported) {
    return (
      <div className="flex h-full min-w-0 flex-1 flex-col items-center justify-center bg-black/5 p-6 text-center">
        <HardDrive size={28} className="text-ink/20" />
        <p className="mt-3 text-sm font-medium text-ink/70">Host folders need a Chromium browser</p>
        <p className="mt-1 max-w-sm text-[11px] leading-5 text-muted">Browsing real folders on this computer uses the File System Access API, available in Chrome and Edge. The virtual NOVA file system works everywhere.</p>
      </div>
    );
  }

  if (view === 'loading') {
    return <div className="flex h-full min-w-0 flex-1 items-center justify-center bg-black/5"><div className="h-5 w-5 animate-spin rounded-full border-2 border-ink/15 border-t-nova-cyan" role="status" aria-label="Loading host folder" /></div>;
  }

  if (view === 'pick' || view === 'permission') {
    const reconnectMode = view === 'permission';
    const folderName = reconnectMode ? (stack[0]?.name ?? savedName) : '';
    return (
      <div className="flex h-full min-w-0 flex-1 flex-col items-center justify-center bg-black/5 p-6 text-center">
        <div className="accent-surface flex h-14 w-14 items-center justify-center rounded-2xl"><FolderOpen size={26} /></div>
        <p className="eyebrow mt-5">THIS PC</p>
        <h3 className="mt-1.5 text-lg font-semibold tracking-tight text-ink/85">{reconnectMode ? `Reconnect “${folderName}”` : 'Open a real folder'}</h3>
        <p className="mt-2 max-w-md text-[11px] leading-5 text-muted">{reconnectMode
          ? 'The browser needs your confirmation once more before NOVA can see this folder again. Nothing happens until you click Reconnect.'
          : 'Browse and edit the files inside a folder you pick — outside NOVA’s virtual system. NOVA sees only that folder, uploads nothing, and stops the moment you disconnect. You can withdraw access from the browser at any time.'}</p>
        <div className="mt-5 flex flex-wrap items-center justify-center gap-2">
          {reconnectMode
            ? <button className="nova-button" onClick={() => void reconnect()}><ShieldCheck size={14} />Reconnect “{folderName}”</button>
            : <button className="nova-button" onClick={() => void pickFolder()}><FolderOpen size={14} />Open folder…</button>}
          <button className="nova-button nova-button-secondary" onClick={() => void pickFolder()}><Upload size={14} />{reconnectMode ? 'Pick a different folder' : 'Pick another folder'}</button>
        </div>
        {banner && <p className="mt-4 max-w-md rounded-xl border border-amber-300/20 bg-amber-300/[0.06] px-3 py-2 text-[10px] leading-5 text-amber-100/75">{banner}</p>}
        <p className="mt-6 flex items-center gap-1.5 text-[9px] text-muted"><ShieldCheck size={11} />Permission-gated · no network access · writes only with your confirmation</p>
      </div>
    );
  }

  return (
    <div className="relative flex h-full min-w-0 flex-1 flex-col bg-black/5">
      {/* Toolbar */}
      <div className="flex min-h-12 flex-wrap items-center gap-1 border-b border-ink/[0.06] px-2.5 py-2">
        <button className="icon-button" onClick={parentDirectory} disabled={stack.length <= 1} aria-label="Parent folder"><ArrowLeft size={15} /></button>
        <span className="rounded-lg bg-nova-cyan/10 px-2 py-1 text-[9px] font-semibold uppercase tracking-wider text-nova-cyan/90" title="Changes here are written to your real disk">This PC</span>
        <button className="flex items-center gap-1.5 rounded-lg border border-ink/[0.08] px-2 py-1.5 text-[10px] text-ink/65 transition-colors hover:bg-ink/[0.05] hover:text-ink/80" onClick={exit} title="Back to NOVA virtual files" aria-label="Back to NOVA virtual files"><Files size={12} /><span className="hidden sm:inline">Virtual files</span></button>
        <span className="mx-1 h-5 w-px bg-ink/[0.07]" />
        <button className="icon-button" onClick={() => setDialog({ mode: 'new-folder', name: 'New folder' })} title="New folder on disk" aria-label="New folder"><FolderPlus size={16} /></button>
        <button className="icon-button" onClick={() => setDialog({ mode: 'new-file', name: 'Untitled.txt' })} title="New text file on disk" aria-label="New text file"><FilePlus2 size={16} /></button>
        <button className="icon-button" onClick={() => uploadRef.current?.click()} title="Copy a file into this folder" aria-label="Upload file" disabled={busy}><Upload size={15} /></button>
        <input ref={uploadRef} type="file" className="hidden" onChange={(event) => { void uploadFile(event.target.files?.[0]); event.target.value = ''; }} />
        <button className="icon-button" onClick={() => currentDir && void loadDirectory(currentDir)} title="Refresh listing" aria-label="Refresh" disabled={listing}><RotateCw size={14} className={listing ? 'animate-spin' : undefined} /></button>
        <div className="ml-auto flex items-center gap-0.5">
          <button className="icon-button" onClick={() => selected?.kind === 'file' && downloadEntry(selected)} disabled={selected?.kind !== 'file'} title="Download a copy" aria-label="Download selected file"><Download size={15} /></button>
          <button className="icon-button" onClick={() => selected && deleteEntry(selected)} disabled={!selected} title="Delete permanently (real delete)" aria-label="Delete selected item"><Trash2 size={15} /></button>
          <button className="icon-button" onClick={disconnect} title="Disconnect folder" aria-label="Disconnect folder"><X size={15} /></button>
        </div>
      </div>

      {/* Path breadcrumbs */}
      <div className="flex h-11 shrink-0 items-center gap-1 overflow-x-auto border-b border-ink/[0.05] px-4 text-[11px] app-scroll">
        {stack.map((item, index) => (
          <span key={`${index}-${item.name}`} className="flex shrink-0 items-center gap-1">
            {index > 0 && <ChevronRight size={11} className="text-muted" />}
            <button className={`rounded px-1.5 py-1 hover:bg-ink/[0.05] ${index === stack.length - 1 ? 'text-ink/75' : 'text-muted'}`} onClick={() => navigateToDepth(index)}>{item.name}</button>
          </span>
        ))}
        <label className="relative ml-auto block w-32 shrink-0 sm:w-44"><Search size={12} className="absolute left-2 top-1/2 -translate-y-1/2 text-muted" /><span className="sr-only">Filter this folder</span><input className="nova-input !min-h-7 !py-1 !pl-7 !text-[10px]" value={query} onChange={(event) => setQuery(event.target.value)} placeholder="Filter names" /></label>
      </div>

      {/* Error / reconnect banner */}
      {banner && (
        <div className="flex items-center gap-2 border-b border-amber-300/15 bg-amber-300/[0.06] px-4 py-2 text-[10px] leading-5 text-amber-100/80" role="alert">
          <Info size={13} className="shrink-0" />
          <span className="min-w-0 flex-1">{banner}</span>
          {needsReconnect && <button className="shrink-0 rounded-lg border border-amber-300/30 px-2 py-1 text-[9px] font-semibold uppercase tracking-wide text-amber-100/90 hover:bg-amber-300/10" onClick={() => void reconnect()}>Reconnect</button>}
          <button className="shrink-0 text-amber-100/60 hover:text-amber-100" onClick={() => setBanner(null)} aria-label="Dismiss"><X size={13} /></button>
        </div>
      )}

      {/* Listing + status bar */}
      <div className="relative flex min-h-0 flex-1 flex-col">
        <div className="app-scroll min-h-0 flex-1 overflow-auto p-2">
          <div className="grid grid-cols-[1fr_auto] gap-2 px-3 py-1.5 text-[9px] uppercase tracking-wider text-muted sm:grid-cols-[1fr_150px_80px]"><span>Name</span><span className="hidden sm:block">Modified</span><span className="text-right">Size</span></div>
          {shownEntries.map((entry) => (
            <button
              key={`${entry.kind}:${entry.name}`}
              className={`grid w-full grid-cols-[1fr_auto] items-center gap-2 rounded-lg px-3 py-2 text-left transition-colors sm:grid-cols-[1fr_150px_80px] ${selectedName === entry.name ? 'bg-[rgba(var(--accent-rgb),0.11)]' : 'hover:bg-ink/[0.035]'}`}
              onClick={() => { if (isPhone && selectedName === entry.name) openEntry(entry); else setSelectedName(entry.name); }}
              onDoubleClick={() => { if (!isPhone) openEntry(entry); }}
              onKeyDown={(event) => { if (event.key === 'Enter') openEntry(entry); }}
              aria-label={`${entry.kind === 'directory' ? 'Folder' : 'File'} ${entry.name}. ${isPhone ? 'Tap to select, then tap again to open.' : 'Press Enter to open.'}`}
            >
              <span className="flex min-w-0 items-center gap-2.5">{entry.kind === 'directory' ? <Folder size={17} className="shrink-0 accent-text" /> : <FileText size={16} className="shrink-0 text-muted" />}<span className="truncate text-xs text-ink/70">{entry.name}</span></span>
              <span className="hidden text-[10px] text-muted sm:block">{entry.modifiedAt ? formatDateTime(entry.modifiedAt) : '—'}</span>
              <span className="text-right text-[10px] text-muted">{entry.kind === 'directory' ? '—' : entry.size === null ? '—' : formatBytes(entry.size)}</span>
            </button>
          ))}
          {!listing && shownEntries.length === 0 && (
            <div className="flex h-48 flex-col items-center justify-center text-center"><File size={26} className="text-ink/12" /><p className="mt-3 text-xs text-muted">{query ? 'Nothing matches that filter.' : 'This folder is empty.'}</p><p className="mt-1.5 max-w-xs text-[10px] leading-4 text-muted">Create a text file, make a folder, or upload a file — it lands on your real disk.</p></div>
          )}
          {listing && <div className="flex h-24 items-center justify-center"><div className="h-5 w-5 animate-spin rounded-full border-2 border-ink/15 border-t-nova-cyan" role="status" aria-label="Reading folder" /></div>}
        </div>
        <div className="border-t border-ink/[0.05] bg-black/10 px-4 py-1 text-[8px] text-muted">{(entries?.length ?? 0)} item{(entries?.length ?? 0) === 1 ? '' : 's'} · real folder on this device{truncated ? ` · showing first ${HOST_LIST_LIMIT} — filter to narrow down` : ''}</div>
      </div>

      {/* Real-file editor overlay */}
      {editor && (
        <aside className="absolute inset-0 z-10 flex flex-col bg-[var(--editor-bg)]">
          <div className="flex items-center gap-2 border-b border-ink/[0.07] p-3"><FileText size={15} className="accent-text" /><div className="min-w-0 flex-1"><h3 className="truncate text-xs font-semibold">{editor.name}</h3><p className="mt-0.5 flex items-center gap-1 text-[9px] text-nova-cyan/80"><HardDrive size={9} />Real file — Save writes to your disk</p></div><button className="nova-button h-8 min-h-8 px-3 text-[11px]" onClick={saveEditor} disabled={!editorDirty}>Save</button><button className="icon-button" onClick={() => downloadEntry({ name: editor.name, kind: 'file', size: null, modifiedAt: null, handle: editor.handle })} aria-label="Download a copy"><Download size={14} /></button><button className="icon-button" onClick={closeEditor} aria-label="Close editor"><X size={15} /></button></div>
          <textarea className="app-scroll min-h-0 flex-1 resize-none bg-transparent p-4 font-mono text-xs leading-6 text-ink/70 outline-none" value={editor.content} onChange={(event) => setEditor((current) => current ? { ...current, content: event.target.value } : current)} aria-label={`Contents of ${editor.name}`} spellCheck={false} />
          <div className="border-t border-ink/[0.055] px-4 py-2 text-[9px] text-muted">{editor.content.length.toLocaleString()} characters{editorDirty ? ' · Unsaved changes' : ' · All changes saved to disk'}</div>
        </aside>
      )}

      {/* Unreadable file overlay */}
      {blocked && (
        <aside className="absolute inset-0 z-10 flex flex-col items-center justify-center bg-[var(--editor-bg)] p-6 text-center">
          <File size={30} className="text-ink/25" />
          <h3 className="mt-4 max-w-sm truncate text-sm font-semibold">{blocked.name}</h3>
          <p className="mt-1.5 max-w-sm text-[11px] leading-5 text-muted">{blocked.size > 0 && blocked.size > 2 * 1024 * 1024 ? `This file is ${formatBytes(blocked.size)} — too large for the built-in editor.` : 'This file type is not text-editable in NOVA.'} Download a copy and open it in a desktop app instead.</p>
          <div className="mt-5 flex gap-2"><button className="nova-button" onClick={() => downloadEntry({ name: blocked.name, kind: 'file', size: blocked.size, modifiedAt: null, handle: blocked.handle })}><Download size={14} />Download a copy</button><button className="nova-button nova-button-secondary" onClick={() => setBlocked(null)}>Back</button></div>
        </aside>
      )}

      {/* New file / folder dialog */}
      {dialog && <div className="absolute inset-0 z-30 flex items-center justify-center bg-black/40 p-5" onClick={() => setDialog(null)}><form ref={dialogRef} tabIndex={-1} role="dialog" aria-modal="true" aria-label={dialog.mode === 'new-folder' ? 'Create a folder on disk' : 'Create a text file on disk'} className="glass-panel w-full max-w-sm p-5" onClick={(event) => event.stopPropagation()} onSubmit={(event) => { event.preventDefault(); void submitDialog(); }}><h3 className="text-sm font-semibold">{dialog.mode === 'new-folder' ? 'New folder on disk' : 'New text file on disk'}</h3><p className="mt-1.5 text-[11px] text-muted">Created in the connected folder, right now, on your computer.</p><input className="nova-input mt-4" value={dialog.name} onChange={(event) => setDialog({ ...dialog, name: event.target.value })} maxLength={80} autoFocus onFocus={(event) => event.target.select()} aria-label="Item name" /><div className="mt-5 flex justify-end gap-2"><button type="button" className="nova-button nova-button-secondary" onClick={() => setDialog(null)}>Cancel</button><button type="submit" className="nova-button" disabled={busy}>{busy ? 'Working…' : 'Create'}</button></div></form></div>}
    </div>
  );
});
export default HostFolderView;
