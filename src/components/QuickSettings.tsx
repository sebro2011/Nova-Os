import { useCallback, useEffect, useRef, useState } from 'react';
import { motion, useReducedMotion } from 'framer-motion';
import {
  Activity, ArrowUpRight, Cpu, Gauge, Loader2, Lock, Moon, Power, RotateCcw, Sun, Wifi, WifiOff,
} from 'lucide-react';
import { usePreferences } from '../context/PreferencesContext';
import { useLauncher } from '../context/LaunchContext';
import { useNotifications } from '../context/NotificationContext';
import { useModalFocus } from '../hooks/useModalFocus';
import { probeNovaAgentWithTimeout } from '../lib/novaAgent';
import {
  formatUptime,
  fetchAgentStats,
  type AgentStats,
} from '../lib/agentSystem';
import { DesktopControlsClient, type DesktopNetwork, type DesktopStatus, type PowerAction } from '../lib/desktopControls';

const POWER_LABELS: Record<PowerAction, string> = {
  reboot: 'Restart',
  suspend: 'Suspend',
  poweroff: 'Power off',
};

export function QuickSettings({ onClose, onOpenSettings }: { onClose: () => void; onOpenSettings: () => void }) {
  const { preferences, updatePreferences } = usePreferences();
  const { openApp } = useLauncher();
  const { notify } = useNotifications();
  const systemReducedMotion = useReducedMotion();
  const [online, setOnline] = useState(navigator.onLine);
  const dialogRef = useModalFocus<HTMLElement>(true, onClose);

  // --- NOVA OS image system layer (absent on the public web) --------------
  const [agentReady, setAgentReady] = useState<boolean | null>(null);
  const [stats, setStats] = useState<AgentStats | null>(null);
  const [powerConfirm, setPowerConfirm] = useState<PowerAction | null>(null);
  const [powerBusy, setPowerBusy] = useState(false);
  const [desktop, setDesktop] = useState<DesktopStatus | null>(null);
  const [desktopError, setDesktopError] = useState('');
  const [desktopRetry, setDesktopRetry] = useState(0);
  const desktopClient = useRef(new DesktopControlsClient());
  const mounted = useRef(true);
  const acting = useRef(false);
  const wifiStatus = desktop?.wifi;
  const networks = desktop?.wifi?.networks ?? null;
  const desktopBusy = desktop?.job?.state === 'running';
  const [wifiScanning, setWifiScanning] = useState(false);
  const [connectTo, setConnectTo] = useState<DesktopNetwork | null>(null);
  const [wifiPassword, setWifiPassword] = useState('');
  const [wifiBusy, setWifiBusy] = useState(false);
  const [wifiMessage, setWifiMessage] = useState<{ tone: 'ok' | 'error'; text: string } | null>(null);

  useEffect(() => {
    const update = () => setOnline(navigator.onLine);
    window.addEventListener('online', update);
    window.addEventListener('offline', update);
    return () => {
      window.removeEventListener('online', update);
      window.removeEventListener('offline', update);
    };
  }, []);

  useEffect(() => {
    let cancelled = false;
    probeNovaAgentWithTimeout(900).then((available) => {
      if (!cancelled) setAgentReady(available);
    });
    return () => { cancelled = true; };
  }, []);

  useEffect(() => {
    if (agentReady !== true) return undefined;
    let cancelled = false;
    const load = () => { void fetchAgentStats().then((value) => { if (!cancelled) setStats(value); }); };
    load();
    const timer = window.setInterval(load, 2_500);
    return () => { cancelled = true; window.clearInterval(timer); };
  }, [agentReady]);

  useEffect(() => {
    let cancelled = false;
    mounted.current = true;
    const client = new DesktopControlsClient();
    desktopClient.current = client;
    let timer: ReturnType<typeof setTimeout>;
    const load = async () => {
      try {
        const value = await client.status();
        if (!cancelled) {
          setDesktop(value); setDesktopError(value.error || '');
          if (value.job?.state === 'running' && !acting.current) timer = setTimeout(() => void load(), 1200);
        }
      } catch (error) {
        if (!cancelled) setDesktopError(error instanceof Error ? error.message : 'Desktop controls unavailable.');
      }
    };
    void load();
    return () => { cancelled = true; mounted.current = false; clearTimeout(timer); client.close(); };
  }, [desktopRetry]);

  const confirmPower = useCallback(async (action: PowerAction) => {
    if (acting.current) return;
    acting.current = true; setPowerBusy(true); setDesktopError('');
    try {
      await desktopClient.current.perform(action, (value) => { if (mounted.current) setDesktop(value); });
      if (mounted.current) {
        setPowerConfirm(null);
        notify({ title: 'Power request accepted', message: 'The session service accepted the request. This is not proof the machine completed the transition.', tone: 'info' });
        onClose();
      }
    } catch (error) {
      if (mounted.current) setDesktopError(error instanceof Error ? error.message : 'Power request failed.');
    } finally { acting.current = false; if (mounted.current) setPowerBusy(false); }
  }, [notify, onClose]);

  const runScan = useCallback(async () => {
    if (acting.current) return;
    acting.current = true; setWifiScanning(true); setWifiMessage(null);
    try {
      await desktopClient.current.perform('scan', (value) => { if (mounted.current) setDesktop(value); });
      if (mounted.current) setWifiMessage({ tone: 'ok', text: 'Scan requested. Showing NetworkManager’s current results; refresh in a few seconds for new networks.' });
    } catch (error) {
      if (mounted.current) setWifiMessage({ tone: 'error', text: error instanceof Error ? error.message : 'Network scan failed.' });
    } finally { acting.current = false; if (mounted.current) setWifiScanning(false); }
  }, []);

  const connectWifi = useCallback(async (network: DesktopNetwork) => {
    if (acting.current) return;
    acting.current = true; setWifiBusy(true); setWifiMessage(null);
    const password = wifiPassword;
    setWifiPassword('');
    try {
      const status = await desktopClient.current.perform('connect', (value) => { if (mounted.current) setDesktop(value); }, network.id, password);
      if (mounted.current) {
        setConnectTo(null);
        const confirmed = status.wifi?.connected && status.wifi.ssid === network.ssid;
        setWifiMessage({ tone: confirmed ? 'ok' : 'error', text: confirmed ? `NetworkManager reports Wi-Fi connected to ${network.ssid}. Internet access is not verified.` : 'Activation returned, but Wi-Fi status did not confirm this network. Refresh before retrying.' });
      }
    } catch (error) {
      if (mounted.current) setWifiMessage({ tone: 'error', text: error instanceof Error ? error.message : 'Connection failed.' });
    } finally { acting.current = false; if (mounted.current) setWifiBusy(false); }
  }, [wifiPassword]);

  const formatMem = (mb: number | null) => (mb === null ? '—' : (mb / 1024).toFixed(1));

  return (
    <div className="fixed inset-0 z-[10000]" onClick={onClose}>
      <motion.section
        ref={dialogRef}
        tabIndex={-1}
        className="glass-panel shell-popover tray-panel app-scroll absolute right-3 top-[52px] w-[min(340px,calc(100vw-24px))] overflow-y-auto p-4"
        initial={systemReducedMotion || preferences.reduceMotion ? { opacity: 0 } : { opacity: 0, y: -8, scale: 0.98 }}
        animate={{ opacity: 1, y: 0, scale: 1 }}
        onClick={(event) => event.stopPropagation()}
        role="dialog"
        aria-modal="true"
        aria-label="Quick settings"
      >
        <div className="flex items-center justify-between"><div><p className="eyebrow">CONTROL DECK</p><h2 className="mt-1 text-sm font-semibold">Quick settings</h2></div><button className="icon-button" onClick={onOpenSettings} aria-label="Open all settings"><ArrowUpRight size={16} /></button></div>
        <div className="mt-4 grid grid-cols-2 gap-2">
          <button className="nova-card p-3 text-left transition-colors hover:bg-ink/[0.06]" onClick={() => updatePreferences({ colorMode: preferences.colorMode === 'dark' ? 'light' : 'dark' })}>
            {preferences.colorMode === 'dark' ? <Sun size={17} className="accent-text" /> : <Moon size={17} className="accent-text" />}<p className="mt-3 text-xs font-medium">Appearance</p><p className="mt-1 text-[10px] text-muted">Switch to {preferences.colorMode === 'dark' ? 'light' : 'dark'} mode</p>
          </button>
          <button className="nova-card p-3 text-left transition-colors hover:bg-ink/[0.06]" data-active={preferences.performanceMode} onClick={() => updatePreferences({ performanceMode: !preferences.performanceMode })} aria-pressed={preferences.performanceMode}>
            <Gauge size={17} className={preferences.performanceMode ? 'accent-text' : 'text-ink/65'} /><p className="mt-3 text-xs font-medium">Performance</p><p className="mt-1 text-[10px] text-muted">{preferences.performanceMode ? 'Reduced effects' : 'Full glass effects'}</p>
          </button>
          <button className="nova-card p-3 text-left transition-colors hover:bg-ink/[0.06]" onClick={() => updatePreferences({ reduceMotion: !preferences.reduceMotion })} aria-pressed={preferences.reduceMotion}>
            <Moon size={17} className={preferences.reduceMotion ? 'accent-text' : 'text-ink/65'} /><p className="mt-3 text-xs font-medium">Reduce motion</p><p className="mt-1 text-[10px] text-muted">{preferences.reduceMotion ? 'Enabled' : 'System default'}</p>
          </button>
        </div>
        {(agentReady === true || desktop !== null) && (
          <section className="nova-card mt-3 p-3.5" aria-label="NOVA OS system controls">
            <div className="flex items-center gap-2">
              <p className="eyebrow">NOVA OS</p>
              <span className="rounded-md bg-emerald-300/10 px-1.5 py-0.5 text-[8px] font-semibold uppercase tracking-wider text-emerald-200/70">On device</span>
              {stats && <span className="ml-auto font-mono text-[9px] tabular-nums text-muted">CPU {stats.cpuPercent ?? '—'}% · RAM {formatMem(stats.memUsedMb)}/{formatMem(stats.memTotalMb)} GB · up {formatUptime(stats.uptimeSeconds)}</span>}
            </div>
            <div className="mt-3">
              {powerConfirm === null ? (
                <div className="grid grid-cols-3 gap-1.5">
                  <button className="flex items-center justify-center gap-1.5 rounded-lg border border-ink/[0.08] px-2 py-2 text-[10px] text-ink/70 transition-colors hover:border-ink/[0.2] hover:bg-ink/[0.05]" disabled={!desktop?.active || !desktop.power.reboot || desktopBusy || wifiBusy || wifiScanning} onClick={() => setPowerConfirm('reboot')}><RotateCcw size={12} />Restart</button>
                  <button className="flex items-center justify-center gap-1.5 rounded-lg border border-ink/[0.08] px-2 py-2 text-[10px] text-ink/70 transition-colors hover:border-ink/[0.2] hover:bg-ink/[0.05]" disabled={!desktop?.active || !desktop.power.suspend || desktopBusy || wifiBusy || wifiScanning} onClick={() => setPowerConfirm('suspend')}><Moon size={12} />Suspend</button>
                  <button className="flex items-center justify-center gap-1.5 rounded-lg border border-rose-300/20 px-2 py-2 text-[10px] text-rose-100/75 transition-colors hover:border-rose-300/40 hover:bg-rose-300/[0.06]" disabled={!desktop?.active || !desktop.power.poweroff || desktopBusy || wifiBusy || wifiScanning} onClick={() => setPowerConfirm('poweroff')}><Power size={12} />Power off</button>
                </div>
              ) : (
                <div className="rounded-xl border border-amber-300/20 bg-amber-300/[0.05] p-2.5">
                  <p className="text-[10px] leading-5 text-amber-100/75">{POWER_LABELS[powerConfirm]} this machine now? Open windows will lose unsaved work.</p>
                  <div className="mt-2 flex gap-1.5">
                    <button className="nova-button h-7 min-h-7 px-2.5 text-[10px]" disabled={powerBusy || desktopBusy} onClick={() => void confirmPower(powerConfirm)}><Power size={12} />{powerBusy ? 'Working…' : 'Confirm'}</button>
                    <button className="nova-button nova-button-secondary h-7 min-h-7 px-2.5 text-[10px]" disabled={powerBusy} onClick={() => setPowerConfirm(null)}>Cancel</button>
                  </div>
                </div>
              )}
            </div>
            {desktop?.job?.state === 'running' && <p role="status" className="mt-2 text-[10px] text-muted">Desktop action running: {desktop.job.action}. Do not repeat an uncertain request.</p>}
            {desktop?.job?.state === 'failed' && !desktopError && <p role="alert" className="mt-2 text-[10px] text-rose-200">{desktop.job.error}</p>}
            <p className="mt-2 text-[9px] leading-4 text-muted">Power actions respect login-session permissions and inhibitors. Suspend does not yet guarantee a secure screen lock.</p>
            <div className="mt-3 border-t border-ink/[0.06] pt-3">
              <div className="flex items-center gap-2 text-[10px]">
                <Wifi size={13} className={wifiStatus?.connected ? 'text-nova-cyan' : 'text-muted'} />
                <span className="min-w-0 flex-1 truncate text-ink/70">{wifiStatus?.connected ? (wifiStatus.ssid ?? 'Wi-Fi connected') : wifiStatus ? (wifiStatus.wifiDevice ? 'Wi-Fi not connected' : 'No Wi-Fi adapter reported') : 'Wi-Fi not checked'}</span>
                <button className="rounded-lg border border-ink/[0.08] px-2 py-1.5 text-[9px] text-ink/65 transition-colors hover:bg-ink/[0.05] disabled:opacity-50" onClick={() => void runScan()} disabled={!desktop?.active || desktopBusy || wifiScanning || wifiBusy || powerBusy}>{wifiScanning ? 'Scanning…' : 'Scan'}</button>
              </div>
              {networks && networks.length > 0 && (
                <ul className="mt-2 max-h-36 space-y-1 overflow-y-auto" aria-label="Visible Wi-Fi networks">
                  {networks.slice(0, 8).map((network) => (
                    <li key={network.id}>
                      <button className="flex w-full items-center gap-2 rounded-lg px-2 py-1.5 text-left text-[10px] transition-colors hover:bg-ink/[0.05]" disabled={!network.supported || !desktop?.active || !wifiStatus?.canConnect || desktopBusy || wifiBusy || wifiScanning || powerBusy} onClick={() => { setConnectTo(network); setWifiMessage(null); setWifiPassword(''); }}>
                        <span className="min-w-0 flex-1 truncate text-ink/75">{network.ssid}{!network.supported && ' · Unsupported security'}{network.inUse && <span className="ml-1.5 text-[8px] uppercase text-emerald-200/70">In use</span>}</span>
                        {network.security && <Lock size={11} className="shrink-0 text-muted" />}
                        <span className="shrink-0 tabular-nums text-muted">{network.signal}%</span>
                      </button>
                    </li>
                  ))}
                </ul>
              )}
              {wifiStatus && <p className="mt-2 text-[9px] text-muted">Wi-Fi snapshot: {new Date(wifiStatus.checkedAt * 1000).toLocaleTimeString()}. Scan to refresh; external changes are not watched.</p>}
              {wifiStatus && !wifiStatus.canConnect && <p className="mt-2 text-[9px] text-amber-200">NetworkManager has not granted connection changes to this login session.</p>}
              <p className="mt-2 text-[9px] leading-4 text-muted">Open and WPA/WPA2 Personal networks only. Passwords/connections are session-only, not saved for reboot. Enterprise, WEP and WPA3-only setup need a native network tool.</p>
              {connectTo && (
                <form className="mt-2 rounded-xl border border-ink/[0.08] p-2.5" onSubmit={(event) => { event.preventDefault(); void connectWifi(connectTo); }}>
                  <p className="text-[10px] font-medium text-ink/70">Join “{connectTo.ssid}”</p>
                  {connectTo.security ? (
                    <input autoFocus type="password" disabled={wifiBusy || desktopBusy} maxLength={64} className="nova-input mt-2 h-8 w-full text-[11px]" placeholder="Wi-Fi password" value={wifiPassword} onChange={(event) => setWifiPassword(event.target.value)} autoComplete="off" aria-label="Wi-Fi password" />
                  ) : (
                    <p className="mt-1.5 text-[9px] text-muted">Open network — no password needed.</p>
                  )}
                  <div className="mt-2 flex gap-1.5">
                    <button type="submit" className="nova-button h-7 min-h-7 px-2.5 text-[10px]" disabled={wifiBusy || desktopBusy || !desktop?.active || (connectTo.security !== null && wifiPassword.length === 0)}>{wifiBusy ? <Loader2 size={12} className="animate-spin" /> : <Wifi size={12} />}{wifiBusy ? 'Connecting…' : 'Connect'}</button>
                    <button type="button" className="nova-button nova-button-secondary h-7 min-h-7 px-2.5 text-[10px]" disabled={wifiBusy} onClick={() => { setConnectTo(null); setWifiPassword(''); }}>Cancel</button>
                  </div>
                </form>
              )}
              {wifiMessage && <p role={wifiMessage.tone === 'error' ? 'alert' : 'status'} className={`mt-2 text-[9px] leading-4 ${wifiMessage.tone === 'ok' ? 'text-emerald-200/75' : 'text-rose-200/75'}`}>{wifiMessage.text}</p>}
              {networks && networks.length === 0 && !wifiScanning && <p className="mt-2 text-[9px] text-muted">No networks found — check the antenna or move closer to the router.</p>}
            </div>
          </section>
        )}
        {desktopError && <div className="mt-3 rounded-xl border border-amber-300/20 p-3 text-[10px] text-amber-100"><p role="alert">{desktopError}</p><button className="mt-2 underline" disabled={powerBusy || wifiBusy || wifiScanning} onClick={() => setDesktopRetry((value) => value + 1)}>Refresh desktop controls</button></div>}
        <button className="nova-card mt-3 w-full p-3.5 text-left transition-colors hover:bg-ink/[0.05]" onClick={() => { openApp('task-manager'); onClose(); }}>
          <div className="flex items-center gap-2"><Activity size={14} className="accent-text" /><p className="text-xs font-medium">NOVA Task Manager</p><ArrowUpRight size={13} className="ml-auto text-muted" /></div>
          <p className="mt-2 text-[10px] leading-4 text-muted">View real running and minimized NOVA windows.{agentReady === true ? ' CPU and RAM figures above are live from /proc.' : ' Browser apps cannot provide full CPU, RAM, or GPU telemetry.'}</p>
        </button>
        <div className="mt-3 flex items-center gap-2 rounded-xl border border-ink/[0.06] px-3 py-2.5 text-[11px] text-ink/65">
          {online ? <Wifi size={14} className="text-nova-cyan" /> : <WifiOff size={14} className="text-amber-300" />}
          <span>Browser: {online ? 'online' : 'offline'}</span><span className="ml-auto flex items-center gap-1" title="Logical processor count reported by this browser"><Cpu size={12} /> {navigator.hardwareConcurrency || '—'} browser-reported cores</span>
        </div>
      </motion.section>
    </div>
  );
}
