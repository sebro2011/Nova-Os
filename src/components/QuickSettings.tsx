import { useCallback, useEffect, useState } from 'react';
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
  readWifiStatus,
  scanWifiNetworks,
  shellQuoteArg,
  requestPowerAction,
  fetchAgentStats,
  type AgentStats,
  type PowerAction,
  type WifiNetwork,
  type WifiStatus,
} from '../lib/agentSystem';
import { execOnAgent } from '../lib/novaAgent';
import { requestScreenLock } from '../lib/lockScreen';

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
  const [wifiStatus, setWifiStatus] = useState<WifiStatus | null>(null);
  const [networks, setNetworks] = useState<WifiNetwork[] | null>(null);
  const [wifiScanning, setWifiScanning] = useState(false);
  const [connectTo, setConnectTo] = useState<WifiNetwork | null>(null);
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
    if (agentReady !== true) return;
    void readWifiStatus().then((value) => setWifiStatus(value));
  }, [agentReady]);

  const confirmPower = useCallback(async (action: PowerAction) => {
    setPowerBusy(true);
    notify({
      title: action === 'poweroff' ? 'Powering off' : action === 'reboot' ? 'Restarting' : 'Suspending',
      message: 'Sending the power command to this machine…',
      tone: 'info',
    });
    await requestPowerAction(action);
    setPowerBusy(false);
    setPowerConfirm(null);
    if (action !== 'poweroff') onClose();
  }, [notify, onClose]);

  const runScan = useCallback(async () => {
    setWifiScanning(true);
    setWifiMessage(null);
    const value = await scanWifiNetworks();
    setNetworks(value ?? []);
    if (value === null) setWifiMessage({ tone: 'error', text: 'Network scan failed — is NetworkManager running?' });
    setWifiScanning(false);
  }, []);

  const connectWifi = useCallback(async (network: WifiNetwork) => {
    setWifiBusy(true);
    setWifiMessage(null);
    try {
      const passwordArg = network.security && wifiPassword ? ` ${shellQuoteArg(wifiPassword)}` : '';
      const result = await execOnAgent(`sudo -n nova-wifi connect ${shellQuoteArg(network.ssid)}${passwordArg}`);
      const output = result.stdout.trim();
      let parsed: { ok?: boolean; error?: string } = {};
      try { parsed = JSON.parse(output) as typeof parsed; } catch { /* keep raw */ }
      if (result.code === 0 && parsed.ok === true) {
        setWifiMessage({ tone: 'ok', text: `Connected to ${network.ssid}.` });
        setConnectTo(null);
        setWifiPassword('');
        const status = await readWifiStatus();
        setWifiStatus(status);
        notify({ title: 'Wi-Fi connected', message: `This machine joined “${network.ssid}”.`, tone: 'success' });
      } else {
        setWifiMessage({ tone: 'error', text: parsed.error ?? output ?? 'Connection refused.' });
      }
    } catch (error) {
      setWifiMessage({ tone: 'error', text: error instanceof Error ? error.message : 'Connection failed.' });
    } finally {
      setWifiBusy(false);
    }
  }, [notify, wifiPassword]);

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
        {agentReady === true && (
          <section className="nova-card mt-3 p-3.5" aria-label="NOVA OS system controls">
            <div className="flex items-center gap-2">
              <p className="eyebrow">NOVA OS</p>
              <span className="rounded-md bg-emerald-300/10 px-1.5 py-0.5 text-[8px] font-semibold uppercase tracking-wider text-emerald-200/70">Live</span>
              {stats && <span className="ml-auto font-mono text-[9px] tabular-nums text-muted">CPU {stats.cpuPercent ?? '—'}% · RAM {formatMem(stats.memUsedMb)}/{formatMem(stats.memTotalMb)} GB · up {formatUptime(stats.uptimeSeconds)}</span>}
            </div>
            <div className="mt-3">
              {powerConfirm === null ? (
                <div className="grid grid-cols-4 gap-1.5">
                  <button className="flex items-center justify-center gap-1.5 rounded-lg border border-ink/[0.08] px-2 py-2 text-[10px] text-ink/70 transition-colors hover:border-ink/[0.2] hover:bg-ink/[0.05]" onClick={() => setPowerConfirm('reboot')}><RotateCcw size={12} />Restart</button>
                  <button className="flex items-center justify-center gap-1.5 rounded-lg border border-ink/[0.08] px-2 py-2 text-[10px] text-ink/70 transition-colors hover:border-ink/[0.2] hover:bg-ink/[0.05]" onClick={() => setPowerConfirm('suspend')}><Moon size={12} />Suspend</button>
                  <button className="flex items-center justify-center gap-1.5 rounded-lg border border-rose-300/20 px-2 py-2 text-[10px] text-rose-100/75 transition-colors hover:border-rose-300/40 hover:bg-rose-300/[0.06]" onClick={() => setPowerConfirm('poweroff')}><Power size={12} />Power off</button>
                  <button className="flex items-center justify-center gap-1.5 rounded-lg border border-[rgba(var(--accent-rgb),0.35)] px-2 py-2 text-[10px] text-ink/75 transition-colors hover:bg-[rgba(var(--accent-rgb),0.12)]" onClick={() => { requestScreenLock(); onClose(); }} aria-label="Lock screen"><Lock size={12} />Lock</button>
                </div>
              ) : (
                <div className="rounded-xl border border-amber-300/20 bg-amber-300/[0.05] p-2.5">
                  <p className="text-[10px] leading-5 text-amber-100/75">{POWER_LABELS[powerConfirm]} this machine now? Open windows will lose unsaved work.</p>
                  <div className="mt-2 flex gap-1.5">
                    <button className="nova-button h-7 min-h-7 px-2.5 text-[10px]" disabled={powerBusy} onClick={() => void confirmPower(powerConfirm)}><Power size={12} />{powerBusy ? 'Working…' : 'Confirm'}</button>
                    <button className="nova-button nova-button-secondary h-7 min-h-7 px-2.5 text-[10px]" disabled={powerBusy} onClick={() => setPowerConfirm(null)}>Cancel</button>
                  </div>
                </div>
              )}
            </div>
            <div className="mt-3 border-t border-ink/[0.06] pt-3">
              <div className="flex items-center gap-2 text-[10px]">
                <Wifi size={13} className={wifiStatus?.connected ? 'text-nova-cyan' : 'text-muted'} />
                <span className="min-w-0 flex-1 truncate text-ink/70">{wifiStatus?.connected ? (wifiStatus.ssid ?? 'Wi-Fi connected') : 'Wi-Fi not connected'}</span>
                <button className="rounded-lg border border-ink/[0.08] px-2 py-1.5 text-[9px] text-ink/65 transition-colors hover:bg-ink/[0.05] disabled:opacity-50" onClick={() => void runScan()} disabled={wifiScanning}>{wifiScanning ? 'Scanning…' : 'Scan'}</button>
              </div>
              {networks && networks.length > 0 && (
                <ul className="mt-2 max-h-36 space-y-1 overflow-y-auto" aria-label="Visible Wi-Fi networks">
                  {networks.slice(0, 8).map((network) => (
                    <li key={network.ssid}>
                      <button className="flex w-full items-center gap-2 rounded-lg px-2 py-1.5 text-left text-[10px] transition-colors hover:bg-ink/[0.05]" onClick={() => { setConnectTo(network); setWifiMessage(null); setWifiPassword(''); }}>
                        <span className="min-w-0 flex-1 truncate text-ink/75">{network.ssid}{network.inUse && <span className="ml-1.5 text-[8px] uppercase text-emerald-200/70">In use</span>}</span>
                        {network.security && <Lock size={11} className="shrink-0 text-muted" />}
                        <span className="shrink-0 tabular-nums text-muted">{network.signal}%</span>
                      </button>
                    </li>
                  ))}
                </ul>
              )}
              {connectTo && (
                <form className="mt-2 rounded-xl border border-ink/[0.08] p-2.5" onSubmit={(event) => { event.preventDefault(); void connectWifi(connectTo); }}>
                  <p className="text-[10px] font-medium text-ink/70">Join “{connectTo.ssid}”</p>
                  {connectTo.security ? (
                    <input autoFocus type="password" className="nova-input mt-2 h-8 w-full text-[11px]" placeholder="Wi-Fi password" value={wifiPassword} onChange={(event) => setWifiPassword(event.target.value)} autoComplete="off" aria-label="Wi-Fi password" />
                  ) : (
                    <p className="mt-1.5 text-[9px] text-muted">Open network — no password needed.</p>
                  )}
                  <div className="mt-2 flex gap-1.5">
                    <button type="submit" className="nova-button h-7 min-h-7 px-2.5 text-[10px]" disabled={wifiBusy || (connectTo.security !== null && wifiPassword.length === 0)}>{wifiBusy ? <Loader2 size={12} className="animate-spin" /> : <Wifi size={12} />}{wifiBusy ? 'Connecting…' : 'Connect'}</button>
                    <button type="button" className="nova-button nova-button-secondary h-7 min-h-7 px-2.5 text-[10px]" disabled={wifiBusy} onClick={() => setConnectTo(null)}>Cancel</button>
                  </div>
                </form>
              )}
              {wifiMessage && <p className={`mt-2 text-[9px] leading-4 ${wifiMessage.tone === 'ok' ? 'text-emerald-200/75' : 'text-rose-200/75'}`}>{wifiMessage.text}</p>}
              {networks && networks.length === 0 && !wifiScanning && <p className="mt-2 text-[9px] text-muted">No networks found — check the antenna or move closer to the router.</p>}
            </div>
          </section>
        )}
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
