import { useCallback, useEffect, useState } from 'react';
import { Check, CloudDownload, ExternalLink, RefreshCw, ShieldCheck, TriangleAlert } from 'lucide-react';
import { execOnAgent, probeNovaAgentWithTimeout } from '../lib/novaAgent';
import { errorMessage } from '../lib/utils';
import { parseUpdateApply, parseUpdateCheck, type UpdateCheckResult } from '../lib/updates';
import { useNotifications } from '../context/NotificationContext';

type AgentStatus = 'checking' | 'available' | 'unavailable';
type BusyAction = 'check' | 'apply' | null;

const RELEASES_URL = 'https://github.com/sebro2011/Nova-Os/releases';

/**
 * Windows-Update-style panel for the NOVA OS image.
 *
 * Inside the image the panel talks to the loopback agent (/__agent/) and runs
 * the root-owned `nova-update` script (the single NOPASSWD sudo exception on
 * an installed system). Everywhere else — including the public web — it
 * renders a read-only explanation with a link to the releases page instead.
 */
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

  useEffect(() => {
    let cancelled = false;
    probeNovaAgentWithTimeout(900).then(async (available) => {
      if (cancelled) return;
      setAgentStatus(available ? 'available' : 'unavailable');
      if (!available) return;
      try {
        const result = await execOnAgent('cat /etc/nova-os-version');
        if (!cancelled && result.code === 0) setCurrentVersion(result.stdout.trim() || 'unknown');
      } catch {
        if (!cancelled) setCurrentVersion('unknown');
      }
    });
    return () => { cancelled = true; };
  }, []);

  const checkForUpdates = useCallback(async () => {
    setBusy('check');
    setCheckError(null);
    setAppliedVersion(null);
    setApplyOutput(null);
    try {
      const result = await execOnAgent('sudo -n nova-update --check');
      if (result.code !== 0) throw new Error(result.stderr.trim() || result.stdout.trim() || `nova-update exited with code ${result.code}`);
      const parsed = parseUpdateCheck(result.stdout);
      if (!parsed) throw new Error('Could not understand the updater output.');
      setCheckResult(parsed);
      setCurrentVersion(parsed.current);
    } catch (caught) {
      setCheckError(errorMessage(caught));
      setCheckResult(null);
    } finally {
      setBusy(null);
    }
  }, []);

  const applyUpdate = useCallback(async () => {
    setBusy('apply');
    setCheckError(null);
    setApplyOutput(null);
    try {
      const result = await execOnAgent('sudo -n nova-update --apply');
      setApplyOutput(result.stdout.trim() || result.stderr.trim());
      const parsed = parseUpdateApply(result.stdout);
      if (result.code !== 0 || !parsed?.ok) throw new Error(parsed?.error ?? result.stderr.trim() ?? `nova-update exited with code ${result.code}`);
      setAppliedVersion(parsed.version ?? checkResult?.latest ?? 'update');
      setConfirmingApply(false);
      notify({ title: 'NOVA OS updated', message: `Now running ${parsed.version ?? 'the latest release'}. Reload to see it.`, tone: 'success' });
    } catch (caught) {
      setCheckError(errorMessage(caught));
    } finally {
      setBusy(null);
    }
  }, [checkResult?.latest, notify]);

  const updateAvailable = checkResult?.updateAvailable === true;
  const bundleMissing = checkResult !== null && !checkResult.bundleAvailable;
  const unsignedRelease = checkResult !== null && checkResult.bundleAvailable === true && checkResult.signatureAvailable === false;
  const latest = checkResult?.latest;

  return (
    <div className="space-y-3">
      {agentStatus === 'checking' && <p className="text-[11px] text-muted">Checking for the NOVA update service…</p>}

      {agentStatus === 'unavailable' && (
        <section className="nova-card p-5">
          <div className="flex items-center gap-2"><CloudDownload size={17} className="accent-text" /><h3 className="text-xs font-semibold text-ink/75">Updates only exist inside NOVA OS</h3></div>
          <p className="mt-2 text-[11px] leading-5 text-muted">This is the web build of NOVA, so there is no machine underneath it to update. Updates are available on the <strong className="text-ink/70">NOVA OS image</strong> — the live USB and systems installed from it — where a Windows-Update-style updater ships as part of the OS.</p>
          <p className="mt-2 text-[11px] leading-5 text-muted">On NOVA OS itself this panel checks GitHub Releases, verifies the download, and swaps the interface in place — no reinstall needed.</p>
          <a className="nova-button nova-button-secondary mt-4 h-8 min-h-8 w-max text-[10px]" href={RELEASES_URL} target="_blank" rel="noreferrer"><ExternalLink size={13} /> View releases on GitHub</a>
        </section>
      )}

      {agentStatus === 'available' && (
        <>
          <section className="nova-card p-5">
            <div className="flex items-center gap-2"><ShieldCheck size={16} className="text-emerald-300/60" /><h3 className="text-xs font-semibold text-ink/75">System updater</h3><span className="ml-auto rounded-md bg-emerald-300/10 px-2 py-0.5 text-[9px] font-medium uppercase tracking-wider text-emerald-200/70">NOVA OS</span></div>
            <p className="mt-2 text-[11px] leading-5 text-muted">Current image version: <span className="font-mono text-ink/70">{currentVersion ?? '…'}</span></p>
            <p className="mt-1 text-[10px] leading-5 text-muted">Updates download over HTTPS from this repository's GitHub Releases, are signature-verified (openssl, key baked into the image) and SHA-256 checked before anything changes, and keep one rollback copy at <code className="rounded bg-ink/[0.06] px-1 py-0.5 font-mono text-[9px]">/opt/nova.previous</code>. The kernel and Debian packages are not touched — update those with <code className="rounded bg-ink/[0.06] px-1 py-0.5 font-mono text-[9px]">apt</code> as a root user if needed.</p>
            {checkResult?.signatureFingerprint && <p className="mt-2 text-[9px] leading-4 text-muted">Update verification key (baked into this image), SHA-256 of its DER encoding:<br /><code className="mt-1 block break-all rounded bg-ink/[0.06] px-1.5 py-1 font-mono text-[9px] text-ink/70">{checkResult.signatureFingerprint}</code>Compare it with the value published in the release notes before trusting a new image.</p>}
            <div className="mt-4 flex flex-wrap items-center gap-2">
              <button className="nova-button nova-button-secondary h-8 min-h-8 text-[10px]" onClick={() => void checkForUpdates()} disabled={busy !== null}><RefreshCw size={13} className={busy === 'check' ? 'animate-spin' : ''} />{busy === 'check' ? 'Checking…' : 'Check for updates'}</button>
              {updateAvailable && !confirmingApply && <button className="nova-button h-8 min-h-8 text-[10px]" onClick={() => setConfirmingApply(true)} disabled={busy !== null}><CloudDownload size={13} /> Install {latest}</button>}
            </div>
            {checkError && <div className="mt-3 flex items-start gap-2 rounded-xl border border-rose-300/20 bg-rose-300/[0.05] p-3 text-[10px] leading-5 text-rose-100/80"><TriangleAlert size={13} className="mt-0.5 shrink-0" />{checkError}</div>}
            {unsignedRelease && <div className="mt-3 rounded-xl border border-amber-300/20 bg-amber-300/[0.05] p-3 text-[10px] leading-5 text-amber-100/75">Release <span className="font-mono">{latest}</span> ships an app bundle but no signature — this image refuses to install it. Reinstall from the latest signed ISO release when one is published.</div>}
            {checkResult && !updateAvailable && !bundleMissing && !unsignedRelease && !appliedVersion && <div className="mt-3 flex items-center gap-2 rounded-xl border border-emerald-300/20 bg-emerald-300/[0.05] p-3 text-[10px] leading-5 text-emerald-100/75"><Check size={13} className="shrink-0" />NOVA OS is up to date ({checkResult.current}).</div>}
            {bundleMissing && <div className="mt-3 rounded-xl border border-amber-300/20 bg-amber-300/[0.05] p-3 text-[10px] leading-5 text-amber-100/75">Release <span className="font-mono">{latest}</span> does not ship an in-place app bundle. Reinstall from the latest ISO to update: <a className="underline underline-offset-2 hover:text-amber-100" href={RELEASES_URL} target="_blank" rel="noreferrer">{RELEASES_URL}</a></div>}
          </section>

          {confirmingApply && checkResult && (
            <section className="nova-card p-5">
              <div className="flex items-center gap-2"><TriangleAlert size={16} className="text-amber-300/80" /><h3 className="text-xs font-semibold text-ink/75">Install {latest}?</h3></div>
              <p className="mt-2 text-[11px] leading-5 text-muted">The NOVA interface underneath this window will be replaced and nginx reloaded. Open apps may look stale until NOVA reloads. Download is verified before anything is changed; one rollback copy is kept.</p>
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

          <p className="px-1 text-[9px] leading-4 text-muted">A live USB without a persistence partition loses the update on the next reboot. Systems installed to a disk keep it permanently. NOVA OS never disables updates to protect user data — files, notes, and settings live in your browser profile and are untouched by updates.</p>
        </>
      )}
    </div>
  );
}
