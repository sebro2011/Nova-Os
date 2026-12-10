import { useCallback, useEffect, useRef, useState } from 'react';
import { Check, CloudDownload, ExternalLink, RefreshCw, ShieldCheck, TriangleAlert } from 'lucide-react';
import { errorMessage } from '../lib/utils';
import { parseUpdateApply, parseUpdateCheck, updateRequest, UpdateHttpError, type UpdateCheckResult, type UpdateServiceStatus } from '../lib/updates';
import { useNotifications } from '../context/NotificationContext';

type AgentStatus = 'checking' | 'available' | 'unavailable';
type BusyAction = 'check' | 'apply' | null;

const RELEASES_URL = 'https://github.com/sebro2011/Nova-Os/releases';

/** Fixed-action image updater; never executes sudo through the shell agent. */
export default function UpdatesPanel() {
  const { notify } = useNotifications();
  const [agentStatus, setAgentStatus] = useState<AgentStatus>('checking');
  const [currentVersion, setCurrentVersion] = useState<string | null>(null);
  const [checkResult, setCheckResult] = useState<UpdateCheckResult | null>(null);
  const [checkError, setCheckError] = useState<string | null>(null);
  const [busy, setBusy] = useState<BusyAction>(null);
  const [confirmingApply, setConfirmingApply] = useState(false);
  const [applyOutput, setApplyOutput] = useState<string | null>(null);
  const [appliedVersion, setAppliedVersion] = useState<string | null>(null);

  const [serviceError, setServiceError] = useState('');
  const [retry, setRetry] = useState(0);
  const [tracking, setTracking] = useState(false);
  const live = useRef(true);
  const working = useRef(false);

  const acceptStatus = useCallback((status: UpdateServiceStatus) => {
    const job = status.job;
    if (!job) { working.current = false; setBusy(null); setTracking(false); return; }
    if (job.state === 'running') { working.current = true; setBusy(job.action); setTracking(true); return; }
    working.current = false; setBusy(null); setTracking(false);
    if (job.state === 'failed') { setCheckError(job.error || 'Update failed.'); setConfirmingApply(false); return; }
    if (job.action === 'check') {
      const parsed = parseUpdateCheck(JSON.stringify(job.result));
      if (!parsed) { setCheckError('Could not understand the update check result.'); return; }
      setCheckResult(parsed); setCurrentVersion(parsed.current);
    } else {
      const parsed = parseUpdateApply(JSON.stringify(job.result));
      if (!parsed?.ok) { setCheckError(parsed?.error || 'Updater did not confirm installation.'); return; }
      setAppliedVersion(parsed.version || 'updated interface'); setConfirmingApply(false);
      setApplyOutput(JSON.stringify(job.result));
      notify({ title: 'NOVA interface updated', message: 'Reload to use the installed interface.', tone: 'success' });
    }
  }, [notify]);

  useEffect(() => {
    live.current = true;
    let cancelled = false;
    setAgentStatus('checking'); setServiceError('');
    void updateRequest().then((status) => {
      if (cancelled) return;
      setAgentStatus('available'); acceptStatus(status);
    }).catch((caught: unknown) => {
      if (!cancelled) { setAgentStatus('unavailable'); setServiceError(errorMessage(caught)); }
    });
    return () => { cancelled = true; live.current = false; };
  }, [retry, acceptStatus]);

  useEffect(() => {
    if (!tracking) return;
    let cancelled = false;
    let timer: ReturnType<typeof setTimeout>;
    const poll = async () => {
      try {
        const status = await updateRequest();
        if (!cancelled) { setCheckError(null); acceptStatus(status); }
      } catch (caught) {
        if (!cancelled) setCheckError(`Status connection lost: ${errorMessage(caught)} The job may still be running; waiting to reconnect.`);
      }
      if (!cancelled) timer = setTimeout(() => void poll(), 1500);
    };
    timer = setTimeout(() => void poll(), 500);
    return () => { cancelled = true; clearTimeout(timer); };
  }, [tracking, acceptStatus]);

  const start = useCallback(async (action: 'check' | 'apply') => {
    if (working.current) return;
    working.current = true; setBusy(action); setCheckError(null); setApplyOutput(null);
    if (action === 'check') { setAppliedVersion(null); setCheckResult(null); setConfirmingApply(false); }
    try {
      const status = await updateRequest(action, action === 'apply' ? checkResult?.latest : undefined);
      if (live.current) acceptStatus(status);
    } catch (caught) {
      // The POST may have succeeded even if its response was lost. Reattach
      // to status rather than repeating an uncertain install request.
      if (live.current) {
        setCheckError(errorMessage(caught));
        if (caught instanceof UpdateHttpError) { working.current = false; setBusy(null); }
        else setTracking(true);
      }
    }
  }, [checkResult?.latest, acceptStatus]);
  const checkForUpdates = () => start('check');
  const applyUpdate = () => start('apply');

  const updateAvailable = checkResult?.updateAvailable === true && !appliedVersion;
  const bundleMissing = checkResult !== null && !checkResult.bundleAvailable;
  const latest = checkResult?.latest;

  return (
    <div className="space-y-3">
      {agentStatus === 'checking' && <p className="text-[11px] text-muted">Checking for the NOVA update service…</p>}

      {agentStatus === 'unavailable' && (
        <section className="nova-card p-5">
          <div className="flex items-center gap-2"><CloudDownload size={17} className="accent-text" /><h3 className="text-xs font-semibold text-ink/75">Updates only exist inside NOVA OS</h3></div>
          <p className="mt-2 text-[11px] leading-5 text-muted">The dedicated NOVA update service did not respond. Hosted browser builds do not include it; an older or stopped image service can also cause this. Updates are available on the <strong className="text-ink/70">NOVA OS image</strong> — the live USB and systems installed from it — where the updater must be installed and running.</p>
          <p className="mt-2 text-[11px] leading-5 text-muted">On NOVA OS itself this panel checks GitHub Releases, verifies the download, and replaces only the interface bundle. It cannot install newer system services or Ubuntu security updates.</p>
          <p role="alert" className="mt-3 text-[11px] text-amber-200">{serviceError}</p>
          <button className="nova-button mt-3" onClick={() => setRetry((value) => value + 1)}>Retry update service</button>
          <a className="nova-button nova-button-secondary mt-4 h-8 min-h-8 w-max text-[10px]" href={RELEASES_URL} target="_blank" rel="noreferrer"><ExternalLink size={13} /> View releases on GitHub</a>
        </section>
      )}

      {agentStatus === 'available' && busy && <p role="status" className="text-[11px] text-muted">{busy === 'apply' ? 'Interface installation is running. You can reopen this panel to follow its status; do not power off.' : 'Checking GitHub Releases…'}</p>}

      {agentStatus === 'available' && (
        <>
          <section className="nova-card p-5">
            <div className="flex items-center gap-2"><ShieldCheck size={16} className="text-emerald-300/60" /><h3 className="text-xs font-semibold text-ink/75">NOVA interface updater</h3><span className="ml-auto rounded-md bg-emerald-300/10 px-2 py-0.5 text-[9px] font-medium uppercase tracking-wider text-emerald-200/70">NOVA OS</span></div>
            <p className="mt-2 text-[11px] leading-5 text-muted">Current interface version: <span className="font-mono text-ink/70">{currentVersion ?? 'Not checked yet'}</span></p>
            <p className="mt-1 text-[10px] leading-5 text-muted">Updates download over HTTPS from this repository's GitHub Releases, require a signed release manifest verified against the image’s pinned public keys, plus matching SHA-256 and size before installation, and keep one rollback copy at <code className="rounded bg-ink/[0.06] px-1 py-0.5 font-mono text-[9px]">/opt/nova.previous</code>. The kernel, system services, Firefox, and Ubuntu packages are not touched. Ubuntu packages require <code className="rounded bg-ink/[0.06] px-1 py-0.5 font-mono text-[9px]">apt</code> maintenance by an administrator; NOVA service changes need a separate image/system upgrade.</p>
            <div className="mt-4 flex flex-wrap items-center gap-2">
              <button className="nova-button nova-button-secondary h-8 min-h-8 text-[10px]" onClick={() => void checkForUpdates()} disabled={busy !== null}><RefreshCw size={13} className={busy === 'check' ? 'animate-spin' : ''} />{busy === 'check' ? 'Checking…' : 'Check for updates'}</button>
              {updateAvailable && !confirmingApply && <button className="nova-button h-8 min-h-8 text-[10px]" onClick={() => setConfirmingApply(true)} disabled={busy !== null}><CloudDownload size={13} /> Install {latest}</button>}
            </div>
            {checkError && <div role="alert" className="mt-3 flex items-start gap-2 rounded-xl border border-rose-300/20 bg-rose-300/[0.05] p-3 text-[10px] leading-5 text-rose-100/80"><TriangleAlert size={13} className="mt-0.5 shrink-0" />{checkError}</div>}
            {checkResult && !updateAvailable && !bundleMissing && !appliedVersion && <div className="mt-3 flex items-center gap-2 rounded-xl border border-emerald-300/20 bg-emerald-300/[0.05] p-3 text-[10px] leading-5 text-emerald-100/75"><Check size={13} className="shrink-0" />NOVA interface is up to date ({checkResult.current}).</div>}
            {bundleMissing && <div className="mt-3 rounded-xl border border-amber-300/20 bg-amber-300/[0.05] p-3 text-[10px] leading-5 text-amber-100/75">Release <span className="font-mono">{latest}</span> does not ship all required signed-update assets. Unsigned releases cannot be installed by this updater. View available images and release notes: <a className="underline underline-offset-2 hover:text-amber-100" href={RELEASES_URL} target="_blank" rel="noreferrer">{RELEASES_URL}</a></div>}
          </section>

          {confirmingApply && checkResult && (
            <section className="nova-card p-5">
              <div className="flex items-center gap-2"><TriangleAlert size={16} className="text-amber-300/80" /><h3 className="text-xs font-semibold text-ink/75">Install {latest}?</h3></div>
              <p className="mt-2 text-[11px] leading-5 text-muted">The NOVA interface underneath this window will be replaced. Open apps may look stale until NOVA reloads. The signed manifest and archive are verified before replacement. One previous copy is kept; interrupted transactions are journalled for recovery.</p>
              <div className="mt-4 flex flex-wrap gap-2">
                <button className="nova-button h-8 min-h-8 text-[10px]" onClick={() => void applyUpdate()} disabled={busy !== null}><CloudDownload size={13} className={busy === 'apply' ? 'animate-pulse' : ''} />{busy === 'apply' ? 'Downloading and installing…' : 'Yes, install now'}</button>
                <button className="nova-button nova-button-secondary h-8 min-h-8 text-[10px]" onClick={() => setConfirmingApply(false)} disabled={busy !== null}>Cancel</button>
              </div>
              {busy === 'apply' && <p className="mt-3 text-[10px] text-muted">This can take a minute on a slow connection. Do not power off.</p>}
            </section>
          )}

          {appliedVersion && (
            <section className="nova-card border-emerald-300/20 bg-emerald-300/[0.04] p-5">
              <div className="flex items-center gap-2"><Check size={16} className="text-emerald-300/80" /><h3 className="text-xs font-semibold text-emerald-100/85">Update installed</h3></div>
              <p className="mt-2 text-[11px] leading-5 text-muted">Now running <span className="font-mono text-ink/70">{appliedVersion}</span>. Reload to make sure every open window picks up the new build.</p>
              {applyOutput && <pre className="mt-3 max-h-32 overflow-auto rounded-lg bg-black/30 p-3 font-mono text-[9px] leading-4 text-ink/60">{applyOutput}</pre>}
              <button className="nova-button mt-4 h-8 min-h-8 text-[10px]" onClick={() => window.location.reload()}><RefreshCw size={13} /> Reload NOVA</button>
            </section>
          )}

          <p className="px-1 text-[9px] leading-4 text-muted">A live USB without a persistence partition loses the update on the next reboot. Systems installed to a disk keep it permanently. Interface updates do not intentionally modify personal data. Keep backups; this is not a full OS upgrade or a substitute for Ubuntu security updates.</p>
        </>
      )}
    </div>
  );
}
