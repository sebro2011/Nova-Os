import { useEffect, useMemo, useState } from 'react';
import { Activity, ExternalLink, Info, Minus, X } from 'lucide-react';
import { appRegistry } from './registry';
import { useWindowControls } from '../context/WindowManagerContext';
import { probeNovaAgentWithTimeout } from '../lib/novaAgent';
import { fetchAgentStats, formatUptime, type AgentStats } from '../lib/agentSystem';

const numberOrNull = (value: number | null | undefined): number | null =>
  typeof value === 'number' && Number.isFinite(value) ? value : null;

function Meter({ label, valueText, ratio }: { label: string; valueText: string; ratio: number | null }) {
  const clamped = ratio === null ? null : Math.max(0, Math.min(1, ratio));
  const percent = clamped === null ? null : Math.round(clamped * 100);
  return (
    <div className="nova-card p-3">
      <div className="flex items-baseline justify-between gap-2">
        <p className="text-[9px] uppercase tracking-[0.14em] text-muted">{label}</p>
        <p className="text-[11px] font-semibold tabular-nums text-ink/80">{valueText}</p>
      </div>
      <div className="mt-2 h-1.5 overflow-hidden rounded-full bg-ink/[0.08]" role="progressbar" aria-label={label} aria-valuemin={0} aria-valuemax={100} aria-valuenow={percent ?? undefined}>
        <div
          className={`h-full rounded-full transition-[width] duration-700 ${percent !== null && percent >= 90 ? 'bg-rose-400/80' : 'bg-gradient-to-r from-nova-cyan/70 to-nova-violet/70'}`}
          style={{ width: `${percent ?? 0}%` }}
        />
      </div>
    </div>
  );
}

export default function TaskManagerApp() {
  const { windows, focusWindow, minimizeWindow, closeWindow } = useWindowControls();
  const orderedWindows = useMemo(() => [...windows].sort((a, b) => Number(a.minimized) - Number(b.minimized) || b.zIndex - a.zIndex), [windows]);
  const activeId = windows.filter((item) => !item.minimized).sort((a, b) => b.zIndex - a.zIndex)[0]?.id;
  const minimizedCount = windows.filter((item) => item.minimized).length;
  const visibleCount = windows.length - minimizedCount;

  // Live machine telemetry — only exists on the NOVA OS image (agent /stats).
  const [agentReady, setAgentReady] = useState<boolean | null>(null);
  const [stats, setStats] = useState<AgentStats | null>(null);

  useEffect(() => {
    let cancelled = false;
    probeNovaAgentWithTimeout(900).then((available) => { if (!cancelled) setAgentReady(available); });
    return () => { cancelled = true; };
  }, []);

  useEffect(() => {
    if (agentReady !== true) return undefined;
    let cancelled = false;
    const load = () => { void fetchAgentStats().then((value) => { if (!cancelled && value) setStats(value); }); };
    load();
    const timer = window.setInterval(load, 2_500);
    return () => { cancelled = true; window.clearInterval(timer); };
  }, [agentReady]);

  const cpuRatio = numberOrNull(stats?.cpuPercent) === null ? null : (stats?.cpuPercent ?? 0) / 100;
  const memTotal = numberOrNull(stats?.memTotalMb);
  const memUsed = numberOrNull(stats?.memUsedMb);
  const memRatio = memTotal !== null && memUsed !== null && memTotal > 0 ? memUsed / memTotal : null;
  const diskTotal = numberOrNull(stats?.diskTotalGb);
  const diskUsed = numberOrNull(stats?.diskUsedGb);
  const diskRatio = diskTotal !== null && diskUsed !== null && diskTotal > 0 ? diskUsed / diskTotal : null;
  const gb = (mb: number) => (mb / 1024).toFixed(1);

  return (
    <div className="app-scroll h-full overflow-y-auto bg-black/5 p-4 sm:p-5">
      <div className="mx-auto max-w-3xl">
        <div className="flex items-start gap-3"><span className="accent-surface flex h-11 w-11 shrink-0 items-center justify-center rounded-[14px]"><Activity size={21} /></span><div><p className="eyebrow">LIVE NOVA WINDOW MANAGER</p><h2 className="mt-1.5 text-xl font-semibold tracking-tight text-ink/85">Task Manager</h2><p className="mt-1 text-[11px] text-muted">{agentReady === true ? 'Live machine totals from /proc plus the real application windows in this NOVA session.' : 'Real application windows in this NOVA session—not operating-system processes.'}</p></div></div>

        {agentReady === true && (
          <section className="mt-5" aria-labelledby="system-load-title">
            <div className="flex items-center gap-2"><h3 id="system-load-title" className="text-xs font-semibold text-ink/75">This machine</h3><span className="flex items-center gap-1 rounded-full bg-emerald-300/[0.07] px-2 py-0.5 text-[8px] font-semibold uppercase tracking-wider text-emerald-200/70"><span className="h-1.5 w-1.5 animate-pulse rounded-full bg-emerald-400/80" />Live from /proc</span></div>
            <div className="mt-3 grid grid-cols-2 gap-2 sm:grid-cols-4">
              <Meter label="CPU" valueText={stats?.cpuPercent != null ? `${stats.cpuPercent}%` : '—'} ratio={cpuRatio} />
              <Meter label="Memory" valueText={memUsed !== null && memTotal !== null ? `${gb(memUsed)} / ${gb(memTotal)} GB` : '—'} ratio={memRatio} />
              <Meter label="Disk (/)" valueText={diskUsed !== null && diskTotal !== null ? `${diskUsed.toFixed(1)} / ${diskTotal.toFixed(1)} GB` : '—'} ratio={diskRatio} />
              <div className="nova-card p-3"><p className="text-[9px] uppercase tracking-[0.14em] text-muted">Uptime</p><p className="mt-1 text-[13px] font-semibold tabular-nums text-ink/80">{stats ? formatUptime(stats.uptimeSeconds) : '—'}</p><p className="mt-1 text-[9px] tabular-nums text-muted">{stats?.loadAvg1 != null ? `load ${stats.loadAvg1.toFixed(2)}` : 'load —'}</p></div>
            </div>
            <p className="mt-2 text-[9px] text-muted">Totals for the whole machine as read by the local agent. Per-app CPU is not attributed — the browser cannot map CPU time to individual NOVA windows.</p>
          </section>
        )}

        <div className="mt-5 grid grid-cols-3 gap-2" aria-label="Window summary">
          {[{ label: 'Total windows', value: windows.length }, { label: 'Visible', value: visibleCount }, { label: 'Minimized', value: minimizedCount }].map((item) => <div key={item.label} className="nova-card p-3 text-center"><p className="text-lg font-semibold tabular-nums text-ink/80">{item.value}</p><p className="mt-1 text-[9px] text-muted">{item.label}</p></div>)}
        </div>

        <section className="mt-5" aria-labelledby="running-windows-title"><div className="flex items-center gap-2"><h3 id="running-windows-title" className="text-xs font-semibold text-ink/75">NOVA windows</h3><span className="rounded-full bg-ink/[0.05] px-2 py-0.5 text-[9px] text-muted">Updates automatically</span></div>
          <div className="mt-3 space-y-2">{orderedWindows.map((item) => {
            const app = appRegistry[item.appId];
            const Icon = app.icon;
            const status = item.minimized ? 'Minimized' : item.id === activeId ? 'Active' : 'Running';
            return <article key={item.id} className="nova-card flex flex-col gap-3 p-3.5 sm:flex-row sm:items-center" data-window-status={status.toLowerCase()}>
              <span className="accent-surface flex h-10 w-10 shrink-0 items-center justify-center rounded-xl"><Icon size={19} /></span>
              <div className="min-w-0 flex-1"><div className="flex flex-wrap items-center gap-2"><h4 className="truncate text-xs font-semibold text-ink/80">{app.title}</h4><span className={`rounded-full px-2 py-0.5 text-[8px] ${item.minimized ? 'bg-amber-300/[0.07] text-amber-100/60' : item.id === activeId ? 'bg-emerald-300/[0.08] text-emerald-200/70' : 'bg-ink/[0.05] text-muted'}`}>{status}</span></div><p className="mt-1.5 text-[9px] text-muted">{item.appId === 'task-manager' ? 'This Task Manager window' : app.category}{item.maximized ? ' · Maximized' : item.snapped ? ` · Snapped ${item.snapped}` : ''}</p></div>
              <div className="flex flex-wrap gap-1.5">
                <button className="nova-button h-8 min-h-8 px-2.5 text-[10px]" onClick={() => focusWindow(item.id)} aria-label={`${item.minimized ? 'Restore' : 'Focus'} ${app.title}`}><ExternalLink size={12} />{item.minimized ? 'Restore' : 'Focus'}</button>
                <button className="icon-button h-8 w-8" onClick={() => minimizeWindow(item.id)} disabled={item.minimized} aria-label={`Minimize ${app.title}`} title={item.minimized ? 'Already minimized' : 'Minimize window'}><Minus size={13} /></button>
                <button className="icon-button h-8 w-8 hover:!bg-red-400/15" onClick={() => closeWindow(item.id)} aria-label={`Close ${app.title} window`} title="Close window; apps with unsaved changes may ask first"><X size={13} /></button>
              </div>
            </article>;
          })}</div>
          {!orderedWindows.length && <p className="py-14 text-center text-xs text-muted">No NOVA windows are running.</p>}
        </section>

        <div className="mt-5 flex items-start gap-2.5 rounded-xl border border-ink/[0.06] bg-ink/[0.025] p-3 text-[10px] leading-5 text-muted"><Info size={14} className="mt-0.5 shrink-0 accent-text" /><p>{agentReady === true
          ? <><span className="font-medium text-ink/65">On the NOVA OS image:</span> CPU, memory, disk and uptime above are live machine totals read by the loopback agent. Per-app CPU attribution, GPU load, and other browser tabs are not visible. Closing a window uses NOVA’s normal close guards and does not erase application data.</>
          : <><span className="font-medium text-ink/65">Browser security boundary:</span> NOVA cannot inspect per-app CPU, full system RAM, GPU load, other browser tabs, or native processes. Those values are intentionally not shown. Closing a window uses NOVA’s normal close guards and does not erase application data.</>}</p></div>
      </div>
    </div>
  );
}
