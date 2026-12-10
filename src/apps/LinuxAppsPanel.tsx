import { useEffect, useRef, useState } from 'react';
import { Download, ExternalLink, Package, RefreshCw, Trash2 } from 'lucide-react';
import { fetchNativeStatus, nativeJobBusy, requestNativeAction, setNativeUpdatePolicy, type NativeAction, type NativeApp, type NativeStatus, type NativeUpdateMode } from '../lib/nativeApps';
import NativeUpdatesPanel from './NativeUpdatesPanel';
import { errorMessage } from '../lib/utils';

const actionLabels: Record<NativeAction, string> = { install: 'Install', remove: 'Remove', launch: 'Open', 'check-updates': 'Check updates', update: 'Update', 'update-all': 'Update catalog' };

export default function LinuxAppsPanel({ query = '' }: { query?: string }) {
  const [status, setStatus] = useState<NativeStatus | null>(null);
  const [error, setError] = useState('');
  const [actionError, setActionError] = useState('');
  const [loading, setLoading] = useState(true);
  const [starting, setStarting] = useState(false);
  const [refresh, setRefresh] = useState(0);
  const [confirmation, setConfirmation] = useState<{ app: NativeApp; action: 'install' | 'remove' } | null>(null);
  const mounted = useRef(false);
  const submitting = useRef(false);

  useEffect(() => {
    mounted.current = true;
    return () => { mounted.current = false; };
  }, []);

  useEffect(() => {
    let active = true;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const load = async () => {
      try {
        const result = await fetchNativeStatus();
        if (active) { setStatus(result); setError(''); }
      } catch (caught) {
        if (active) setError(errorMessage(caught));
      } finally {
        if (active) {
          setLoading(false);
          // Sequential polling, no overlap. Jobs continue on the machine if
          // this panel closes; reopening reconnects to the latest snapshot.
          timer = setTimeout(() => void load(), 3000);
        }
      }
    };
    void load();
    return () => { active = false; clearTimeout(timer); };
  }, [refresh]);

  const perform = async (operation: NativeAction, appId: string): Promise<boolean> => {
    if (submitting.current) return false;
    submitting.current = true;
    setStarting(true);
    setActionError('');
    try {
      const job = await requestNativeAction(operation, appId);
      if (mounted.current) {
        setStatus((previous) => previous ? { ...previous, job } : previous);
        setConfirmation(null);
      }
      return true;
    } catch (caught) {
      if (mounted.current) setActionError(errorMessage(caught));
      return false;
    } finally {
      submitting.current = false;
      if (mounted.current) { setStarting(false); setRefresh((value) => value + 1); }
    }
  };

  const savePolicy = async (mode: NativeUpdateMode): Promise<boolean> => {
    if (submitting.current) return false;
    submitting.current = true;
    setStarting(true);
    setActionError('');
    try {
      const updatePolicy = await setNativeUpdatePolicy(mode);
      if (mounted.current) setStatus((previous) => previous ? { ...previous, updatePolicy } : previous);
      return true;
    } catch (caught) {
      if (mounted.current) setActionError(errorMessage(caught));
      return false;
    } finally {
      submitting.current = false;
      if (mounted.current) { setStarting(false); setRefresh((value) => value + 1); }
    }
  };

  const busy = starting || nativeJobBusy(status?.job ?? null);
  const disabled = busy || !!error || !status?.available;
  const apps = status?.apps.filter((app) => `${app.name} ${app.description} ${app.category}`.toLowerCase().includes(query.trim().toLowerCase())) ?? [];
  const job = status?.job;

  return <section className="mt-4 space-y-4" aria-label="Linux apps">
    <div className="nova-card p-4">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <h3 className="flex items-center gap-2 text-sm font-semibold text-ink/80"><Package size={17} />Linux apps · Flatpak</h3>
        <button className="nova-button nova-button-secondary h-8 min-h-8 text-[10px]" onClick={() => setRefresh((value) => value + 1)} disabled={starting}><RefreshCw size={12} />Refresh status</button>
      </div>
      <p className="mt-2 text-[11px] leading-5 text-muted">Install selected native apps from Flathub for the NOVA user, without root access. Apps open in separate Linux windows, not NOVA web windows. Use <kbd>Alt+Tab</kbd> to switch back to NOVA.</p>
      <p className="mt-2 text-[10px] leading-5 text-muted">Downloads may be large and require internet and free disk space. Normal live sessions lose installed apps on reboot; an installed system or /home persistence keeps them. App permissions vary—Flatpak is not a guarantee of complete isolation.</p>
    </div>

    {loading && <p role="status" className="text-xs text-muted">Checking native Linux app support…</p>}
    {!loading && (!status?.available || error) && <div className="nova-card border-amber-300/20 p-4">
      <h3 className="text-xs font-semibold text-ink/80">{status?.available ? 'Linux app status unavailable' : 'NOVA OS desktop session required'}</h3>
      <p className="mt-2 text-[11px] leading-5 text-muted">{error || status?.error || 'Native app integration is not available.'}</p>
      <p className="mt-1 text-[10px] leading-5 text-muted">This feature needs the updated bootable Ubuntu image, Flatpak, and its local graphical session service. The browser-only version cannot install or launch Linux apps. Refresh to retry; do not resubmit an uncertain operation.</p>
    </div>}

    {actionError && <p role="alert" className="nova-card p-4 text-[11px] text-amber-200">{actionError}</p>}

    {status?.available && <NativeUpdatesPanel status={status} disabled={disabled} starting={starting} onAction={perform} onPolicy={savePolicy} />}

    {confirmation && <section className="nova-card border-amber-300/20 p-4" aria-label="Confirm Linux app change">
      <h3 className="text-xs font-semibold text-ink/80">{actionLabels[confirmation.action]} {confirmation.app.name}?</h3>
      <p className="mt-2 text-[11px] leading-5 text-muted">{confirmation.action === 'install'
        ? 'This adds the signed official Flathub remote to your user installation if needed, then downloads the app and its required runtimes. You are trusting this app and its permissions. It will not be opened automatically.'
        : 'This removes the native application for this user. Its saved data is kept. Shared runtimes and NOVA documents are not deleted.'}</p>
      <div className="mt-3 flex gap-2">
        <button className="nova-button h-8 min-h-8 text-[10px]" disabled={disabled} onClick={() => void perform(confirmation.action, confirmation.app.id)}>Confirm {confirmation.action}</button>
        <button className="nova-button nova-button-secondary h-8 min-h-8 text-[10px]" disabled={starting} onClick={() => setConfirmation(null)}>Cancel</button>
      </div>
    </section>}

    {job && <section className="nova-card p-4" aria-label="Linux app operation">
      <p role="status" className="text-xs font-medium text-ink/80">{actionLabels[job.action]} · {job.appId === 'catalog' ? 'Linux apps' : status?.apps.find((app) => app.id === job.appId)?.name ?? job.appId} · {job.state}{job.source === 'automatic' ? ' · automatic' : ''}</p>
      {nativeJobBusy(job) && <p className="mt-2 text-[10px] leading-5 text-muted">Working on the machine. You may close this panel and return later; do not power off. No percentage is available.</p>}
      {job.error && <p role="alert" className="mt-2 text-[11px] text-amber-200">{job.error}</p>}
      {job.output && <details className="mt-3"><summary className="cursor-pointer text-[10px] text-muted">Operation output</summary><pre className="mt-2 max-h-48 overflow-auto whitespace-pre-wrap break-words rounded-lg bg-black/20 p-3 font-mono text-[10px] text-ink/70">{job.output}</pre></details>}
    </section>}

    {status?.available && <div className="grid gap-3 md:grid-cols-2">{apps.map((app) => <article key={app.id} className="nova-card p-4">
      <p className="text-[9px] text-muted">{app.category} · Flathub</p>
      <h3 className="mt-1 text-sm font-semibold text-ink/80">{app.name}</h3>
      <p className="mt-1 text-[11px] text-muted">{app.description}</p>
      <p className="mt-2 text-[10px] text-muted">{app.installed ? `Installed${app.version ? ` · ${app.version}` : ''}` : 'Not installed'}</p>
      {!app.managed && <p className="mt-1 text-[10px] text-amber-200">Installed from another source; not managed by NOVA.</p>}
      <div className="mt-3 flex flex-wrap gap-2">
        {app.installed ? <>
          <button className="nova-button h-8 min-h-8 text-[10px]" aria-label={`Open ${app.name}`} disabled={disabled || !app.managed} onClick={() => void perform('launch', app.id)}><ExternalLink size={12} />Open</button>
          <button className="nova-button nova-button-secondary h-8 min-h-8 text-[10px]" aria-label={`Remove ${app.name}`} disabled={disabled || !app.managed} onClick={() => setConfirmation({ app, action: 'remove' })}><Trash2 size={12} />Remove</button>
        </> : <button className="nova-button h-8 min-h-8 text-[10px]" aria-label={`Install ${app.name}`} disabled={disabled} onClick={() => setConfirmation({ app, action: 'install' })}><Download size={12} />Install</button>}
      </div>
    </article>)}</div>}
    {status?.available && !apps.length && <p className="py-8 text-center text-xs text-muted">No Linux apps match this search.</p>}
    <p className="text-[10px] leading-5 text-muted">First version: selected Flathub apps only. No arbitrary .deb files, repository URLs, native dock pins, or Ubuntu system updates. Linux windows are not listed in NOVA’s web-only Task Manager.</p>
  </section>;
}
