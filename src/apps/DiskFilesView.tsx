import { forwardRef, useEffect, useImperativeHandle, useRef, useState } from 'react';
import { ArrowLeft, Download, FilePlus2, FileText, Folder, FolderPlus, HardDrive, Pencil, RefreshCw, RotateCcw, Trash2, Upload, X } from 'lucide-react';
import { DiskFilesClient, downloadDiskBlob, type DiskEntry, type DiskListing, type DiskRootId, type DiskStatus, type DiskTrash } from '../lib/diskFiles';
import { downloadTextFile, errorMessage, formatBytes } from '../lib/utils';
import { useModalFocus } from '../hooks/useModalFocus';
import { usePhoneLayout } from '../hooks/useMediaQuery';

export interface DiskFilesHandle { canLeave: () => boolean }
type Dialog = { action: 'file' | 'folder' | 'rename'; name: string };
type Editor = { name: string; path: string[]; content: string; original: string; version: string };

const DiskFilesView = forwardRef<DiskFilesHandle, { onExit: () => void }>(function DiskFilesView({ onExit }, ref) {
  const client = useRef(new DiskFilesClient()).current;
  const [status, setStatus] = useState<DiskStatus | null>(null);
  const [connected, setConnected] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [message, setMessage] = useState('');
  const [root, setRoot] = useState<DiskRootId>('documents');
  const [parts, setParts] = useState<string[]>([]);
  const [listing, setListing] = useState<DiskListing>({ entries: [], truncated: false, skipped: 0 });
  const [trash, setTrash] = useState<DiskTrash | null>(null);
  const [selected, setSelected] = useState<string | null>(null);
  const [filter, setFilter] = useState('');
  const [editor, setEditor] = useState<Editor | null>(null);
  const [dialog, setDialog] = useState<Dialog | null>(null);
  const input = useRef<HTMLInputElement>(null);
  const live = useRef(true);
  const working = useRef(false);
  const phone = usePhoneLayout();
  const dirty = !!editor && editor.content !== editor.original;
  const canLeave = () => !dirty || window.confirm('Discard unsaved disk text changes? Download your draft first if you want to keep it.');
  useImperativeHandle(ref, () => ({ canLeave }));
  const dialogRef = useModalFocus<HTMLFormElement>(!!dialog, () => { if (!working.current) setDialog(null); });

  const perform = async (task: () => Promise<void>) => {
    if (working.current) return;
    working.current = true; setBusy(true); setError(''); setMessage('');
    try { await task(); }
    catch (caught) { if (live.current) setError(errorMessage(caught)); }
    finally { working.current = false; if (live.current) setBusy(false); }
  };

  useEffect(() => {
    live.current = true;
    let active = true;
    void client.status().then((value) => { if (active) setStatus(value); }).catch((caught: unknown) => { if (active) setError(errorMessage(caught)); });
    return () => { active = false; live.current = false; void client.disconnect().catch(() => undefined); };
  }, [client]);

  useEffect(() => {
    const close = (event: Event) => {
      if ((event as CustomEvent<{ appId?: string }>).detail?.appId === 'files' && dirty
        && !window.confirm('Close Files and discard unsaved disk text changes?')) event.preventDefault();
    };
    const unload = (event: BeforeUnloadEvent) => { if (dirty) { event.preventDefault(); event.returnValue = ''; } };
    window.addEventListener('nova:before-close-window', close); window.addEventListener('beforeunload', unload);
    return () => { window.removeEventListener('nova:before-close-window', close); window.removeEventListener('beforeunload', unload); };
  }, [dirty]);

  const load = async (target = root, path = parts, trashMode = false) => {
    if (trashMode) {
      const result = await client.trashList(target);
      if (!live.current) return;
      setTrash(result); setParts([]);
    } else {
      const result = await client.list(target, path);
      if (!live.current) return;
      setListing(result); setTrash(null); setParts(path);
    }
    setRoot(target); setSelected(null); setFilter('');
  };
  const navigate = (target: DiskRootId, path: string[], trashMode = false) => {
    if (!canLeave()) return;
    void perform(async () => { await load(target, path, trashMode); setEditor(null); });
  };
  const connect = () => {
    if (!canLeave()) return;
    void perform(async () => {
      const result = await client.status();
      setStatus(result);
      const first = result.roots.find((item) => item.id === root && item.available) ?? result.roots.find((item) => item.available);
      if (!first) throw new Error('No personal folders are available. The image needs its user directories configured.');
      await client.connect();
      if (!live.current) { await client.disconnect(); return; }
      setConnected(true); setEditor(null); await load(first.id, []);
    });
  };
  const open = (entry: DiskEntry) => {
    if (busy || entry.kind === 'blocked') return;
    if (entry.kind === 'folder') { navigate(root, [...parts, entry.name]); return; }
    if (!canLeave()) return;
    void perform(async () => {
      const path = [...parts, entry.name];
      const result = await client.text(root, path);
      if (live.current) setEditor({ name: entry.name, path, ...result, original: result.content });
    });
  };
  const showDialog = (action: Dialog['action']) => {
    if (!canLeave()) return;
    setError(''); setDialog({ action, name: action === 'rename' ? selected ?? '' : action === 'folder' ? 'New folder' : 'Untitled.txt' });
  };
  const submit = () => {
    if (!dialog) return;
    void perform(async () => {
      if (dialog.action === 'rename') await client.rename(root, [...parts, selected!], dialog.name);
      else await client.create(root, parts, dialog.name, dialog.action);
      setDialog(null); setEditor(null); await load(); setMessage('Change saved on disk.');
    });
  };
  const selectedEntry = listing.entries.find((entry) => entry.name === selected);
  const selectedTrash = trash?.entries.find((entry) => entry.id === selected);
  const place = status?.roots.find((item) => item.id === root)?.name ?? root;

  return <section className="relative flex min-w-0 flex-1 flex-col" aria-label="Real personal files">
    <header className="flex flex-wrap items-center gap-2 border-b border-ink/[0.06] p-3">
      <button className="nova-button nova-button-secondary h-8 min-h-8 text-[10px]" onClick={onExit}><ArrowLeft size={13} />Virtual files</button>
      <h2 className="flex items-center gap-2 text-xs font-semibold text-ink/80"><HardDrive size={15} />On this device</h2>
      {connected && <button className="nova-button nova-button-secondary ml-auto h-8 min-h-8 text-[10px]" disabled={busy} onClick={() => {
        if (!canLeave()) return;
        void perform(async () => { await client.disconnect(); setConnected(false); setEditor(null); setListing({ entries: [], skipped: 0, truncated: false }); setTrash(null); });
      }}>Disconnect folders</button>}
    </header>
    <div className="border-b border-ink/[0.05] px-3 py-2 text-[10px] leading-5 text-muted">These are real personal files, separate from NOVA virtual storage. Changes affect disk immediately. Back them up separately; normal live sessions lose changes on reboot without persistence.</div>
    {!connected ? <div className="app-scroll flex-1 overflow-auto p-5">
      <h3 className="text-sm font-semibold text-ink/80">Connect personal folders</h3>
      <p className="mt-3 max-w-xl text-xs leading-6 text-muted">On the NOVA Ubuntu image, allow this Files view to read and change Documents, Downloads, Desktop, Pictures, Music, and Videos. No browser profile, hidden configuration, system folder, or USB volume is exposed. Access stays in memory and expires after an hour of inactivity.</p>
      <p className="mt-2 text-[11px] leading-5 text-muted">The browser-only version cannot use this service. It can still use virtual files and, in supported browsers, the separate permission-based “This PC” picker.</p>
      {!status && !error && <p className="mt-4 text-xs text-muted" role="status">Checking personal-folder support…</p>}
      {status && !status.roots.some((item) => item.available) && <p className="mt-4 text-xs text-amber-200">The service is present but its personal folders are missing or blocked. Configure the image’s user directories before connecting.</p>}
      {status && <button className="nova-button mt-4" disabled={busy || !status.roots.some((item) => item.available)} onClick={connect}>Allow access to personal folders</button>}
      {!status && error && <button className="nova-button mt-4" disabled={busy} onClick={() => void perform(async () => setStatus(await client.status()))}>Retry file service</button>}
    </div> : <>
      <nav className="app-scroll flex shrink-0 gap-1 overflow-x-auto border-b border-ink/[0.05] p-2" aria-label="Personal folders">
        {status?.roots.map((item) => <button key={item.id} className="nova-button nova-button-secondary h-8 min-h-8 shrink-0 text-[10px]" disabled={busy || !item.available} aria-pressed={item.id === root} onClick={() => navigate(item.id, [])}>{item.name}</button>)}
      </nav>
      <div className="flex flex-wrap items-center gap-1 border-b border-ink/[0.05] p-2">
        <button className="icon-button" aria-label="Parent disk folder" disabled={busy || !!trash || parts.length === 0} onClick={() => navigate(root, parts.slice(0, -1))}><ArrowLeft size={15} /></button>
        <button className="icon-button" aria-label="Refresh disk listing" disabled={busy} onClick={() => void perform(() => load(root, parts, !!trash))}><RefreshCw size={15} /></button>
        {!trash && <>
          <button className="icon-button" aria-label="New folder on disk" disabled={busy} onClick={() => showDialog('folder')}><FolderPlus size={15} /></button>
          <button className="icon-button" aria-label="New text file on disk" disabled={busy} onClick={() => showDialog('file')}><FilePlus2 size={15} /></button>
          <button className="icon-button" aria-label="Upload file to disk" disabled={busy} onClick={() => input.current?.click()}><Upload size={15} /></button>
          <input ref={input} type="file" className="hidden" aria-label="File to upload to disk" onChange={(event) => {
            const file = event.target.files?.[0]; event.target.value = '';
            if (!file) return;
            void perform(async () => { await client.upload(root, parts, file); await load(); setMessage('File uploaded without overwriting an existing item.'); });
          }} />
          <button className="icon-button" aria-label="Rename disk item" disabled={busy || !selectedEntry || selectedEntry.kind === 'blocked'} onClick={() => showDialog('rename')}><Pencil size={14} /></button>
          <button className="icon-button" aria-label="Download selected disk file" disabled={busy || selectedEntry?.kind !== 'file'} onClick={() => void perform(async () => downloadDiskBlob(await client.download(root, [...parts, selected!]), selected!))}><Download size={15} /></button>
          <button className="icon-button" aria-label="Move disk item to Trash" disabled={busy || !selectedEntry || selectedEntry.kind === 'blocked'} onClick={() => {
            if (!canLeave() || !window.confirm(`Move “${selected}” to NOVA Disk Trash? This moves the real item, including a folder’s contents.`)) return;
            void perform(async () => { await client.trash(root, [...parts, selected!]); setEditor(null); await load(); setMessage('Moved to NOVA Disk Trash. Restore is available in this personal folder.'); });
          }}><Trash2 size={15} /></button>
        </>}
        <button className="nova-button nova-button-secondary ml-auto h-8 min-h-8 text-[10px]" disabled={busy} onClick={() => navigate(root, [], !trash)}>{trash ? 'Browse folder' : 'NOVA Disk Trash'}</button>
        {trash && <button className="nova-button h-8 min-h-8 text-[10px]" disabled={busy || !selectedTrash} onClick={() => void perform(async () => { await client.restore(root, selected!); await load(root, [], true); setMessage('Restored to the original folder without overwriting.'); })}><RotateCcw size={13} />Restore disk item</button>}
      </div>
      <div className="flex flex-wrap items-center gap-2 border-b border-ink/[0.05] px-3 py-2">
        <p className="min-w-0 flex-1 break-all text-[11px] text-ink/75">{place}{trash ? ' / NOVA Disk Trash' : parts.length ? ` / ${parts.join(' / ')}` : ''}</p>
        <input className="nova-input !w-40 !min-h-7 !text-[10px]" aria-label="Filter disk files" placeholder="Filter names" value={filter} onChange={(event) => setFilter(event.target.value)} />
      </div>
      <div className="relative flex min-h-0 flex-1 flex-col md:flex-row">
        <div className="app-scroll min-h-0 min-w-0 flex-1 overflow-auto p-2">
          {trash ? <>
            <p className="p-2 text-[10px] leading-5 text-muted">NOVA Disk Trash belongs to this personal folder, not the virtual Trash or other desktop apps’ Trash. No permanent-delete control is provided.</p>
            {trash.entries.filter((entry) => entry.name.toLowerCase().includes(filter.toLowerCase())).map((entry) => <button key={entry.id} className={`block w-full rounded-lg p-3 text-left text-xs ${selected === entry.id ? 'accent-surface' : 'hover:bg-ink/[0.04]'}`} aria-pressed={selected === entry.id} onClick={() => setSelected(entry.id)}><span className="text-ink/80">{entry.name}</span><span className="mt-1 block text-[10px] text-muted">Original: {entry.path.join(' / ')}</span></button>)}
            {!trash.entries.length && <p className="p-6 text-center text-xs text-muted">No items in this personal folder’s NOVA Disk Trash.</p>}
          </> : <>
            {listing.entries.filter((entry) => entry.name.toLowerCase().includes(filter.toLowerCase())).map((entry) => <button key={entry.name} className={`flex w-full items-center gap-2 rounded-lg p-3 text-left ${selected === entry.name ? 'accent-surface' : 'hover:bg-ink/[0.04]'}`} aria-label={`Disk ${entry.kind} ${entry.name}`} aria-pressed={selected === entry.name} onClick={() => { if (phone && selected === entry.name) open(entry); else setSelected(entry.name); }} onDoubleClick={() => { if (!phone) open(entry); }} onKeyDown={(event) => { if (event.key === 'Enter') { event.preventDefault(); open(entry); } }}>
              {entry.kind === 'folder' ? <Folder size={17} className="accent-text shrink-0" /> : <FileText size={16} className="shrink-0 text-muted" />}
              <span className="min-w-0 flex-1 truncate text-xs text-ink/80">{entry.name}</span><span className="text-[10px] text-muted">{entry.kind === 'blocked' ? 'Blocked link / special item' : entry.size === null ? 'Folder' : formatBytes(entry.size)}</span>
            </button>)}
            {!listing.entries.length && <p className="p-6 text-center text-xs text-muted">This disk folder is empty.</p>}
          </>}
          {(trash ?? listing).truncated && <p className="p-2 text-[10px] text-amber-200">Listing limited to 500 scanned entries. Other entries may not be shown.</p>}
          {(trash ?? listing).skipped > 0 && <p className="p-2 text-[10px] text-muted">Some hidden, unsupported, or unreadable entries were omitted.</p>}
          <p className="p-2 text-[10px] leading-5 text-muted">Text editing: UTF-8, up to 2 MiB. Upload/download: up to 25 MiB. Enter or double-click opens a folder or text file. Other files can be downloaded, not executed or embedded.</p>
        </div>
        {editor && <aside className="flex min-h-64 min-w-0 flex-1 flex-col border-t border-ink/[0.07] bg-[var(--editor-bg)] md:border-l md:border-t-0" aria-label="Disk text editor">
          <div className="flex items-center gap-2 border-b border-ink/[0.07] p-2"><span className="min-w-0 flex-1 truncate text-xs">{editor.name}{dirty ? ' · Unsaved' : ''}</span><button className="nova-button h-8 min-h-8 text-[10px]" disabled={busy || !dirty} onClick={() => void perform(async () => { const saved = await client.save(root, editor.path, editor.content, editor.version); setEditor({ ...editor, ...saved, original: saved.content }); setMessage('Text saved to disk.'); })}>Save to disk</button><button className="icon-button" aria-label="Close disk editor" disabled={busy} onClick={() => { if (canLeave()) setEditor(null); }}><X size={14} /></button></div>
          <textarea className="min-h-32 flex-1 resize-none bg-transparent p-3 font-mono text-xs text-ink/80 outline-none" aria-label={`Disk contents of ${editor.name}`} spellCheck={false} value={editor.content} disabled={busy} onChange={(event) => setEditor({ ...editor, content: event.target.value })} />
          <div className="flex flex-wrap gap-2 border-t border-ink/[0.06] p-2"><button className="nova-button nova-button-secondary h-8 min-h-8 text-[10px]" onClick={() => downloadTextFile(editor.name, editor.content)}>Download draft</button><button className="nova-button nova-button-secondary h-8 min-h-8 text-[10px]" disabled={busy} onClick={() => { if (!canLeave()) return; void perform(async () => { const fresh = await client.text(root, editor.path); setEditor({ ...editor, ...fresh, original: fresh.content }); }); }}>Reload disk version</button></div>
        </aside>}
      </div>
    </>}
    {busy && <p role="status" className="border-t border-ink/[0.06] p-2 text-[10px] text-muted">Working on disk… Do not repeat an uncertain operation; refresh the listing first.</p>}
    {message && <p role="status" className="border-t border-ink/[0.06] p-2 text-[11px] text-emerald-200">{message}</p>}
    {error && !dialog && <div role="alert" className="border-t border-amber-300/20 p-3 text-[11px] text-amber-200">{error}{connected && <button className="ml-3 underline" disabled={busy} onClick={connect}>Reconnect folders</button>}</div>}
    {dialog && <div className="absolute inset-0 z-30 flex items-center justify-center bg-black/40 p-5"><form ref={dialogRef} role="dialog" aria-modal="true" aria-label="Change real disk item" className="glass-panel w-full max-w-sm p-5" onSubmit={(event) => { event.preventDefault(); submit(); }}>
      <h3 className="text-sm font-semibold text-ink/80">{dialog.action === 'rename' ? 'Rename disk item' : dialog.action === 'folder' ? 'New folder on disk' : 'New text file on disk'}</h3>
      <p className="mt-2 text-[11px] leading-5 text-muted">This changes the real personal folder. Existing items are never overwritten by create or rename.</p>
      <input className="nova-input mt-3" aria-label="Disk item name" value={dialog.name} disabled={busy} autoFocus onChange={(event) => setDialog({ ...dialog, name: event.target.value })} />
      {error && <p role="alert" className="mt-2 text-[11px] text-amber-200">{error}</p>}
      <div className="mt-4 flex justify-end gap-2"><button type="button" className="nova-button nova-button-secondary" disabled={busy} onClick={() => setDialog(null)}>Cancel</button><button className="nova-button" type="submit" disabled={busy}>Apply to disk</button></div>
    </form></div>}
  </section>;
});
export default DiskFilesView;
