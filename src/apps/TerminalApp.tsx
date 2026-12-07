import { useEffect, useRef, useState } from 'react';
import { AlertTriangle, ChevronRight, LockKeyhole } from 'lucide-react';
import { useLauncher } from '../context/LaunchContext';
import { usePreferences } from '../context/PreferencesContext';
import { getAllRecords, initializeDatabase } from '../lib/db';
import { executeTerminalCommand } from '../lib/terminal';
import type { FileNode } from '../types';

interface TerminalLine {
  id: number;
  text: string;
  kind: 'command' | 'output' | 'system';
}

let nextLineId = 1;

type ShellMode = 'checking' | 'local' | 'sandbox';

interface AgentExecResult { stdout: string; stderr: string; code: number; }

async function probeAgent(signal: AbortSignal): Promise<boolean> {
  const response = await fetch('/__agent/health', { signal, cache: 'no-store' });
  if (!response.ok) return false;
  const payload: unknown = await response.json();
  return typeof payload === 'object' && payload !== null && (payload as { ok?: unknown }).ok === true;
}

async function execLocal(command: string): Promise<AgentExecResult> {
  const response = await fetch('/__agent/exec', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ command }),
  });
  if (!response.ok) throw new Error(`local agent returned HTTP ${response.status}`);
  return response.json() as Promise<AgentExecResult>;
}

export default function TerminalApp() {
  const [lines, setLines] = useState<TerminalLine[]>([
    { id: nextLineId++, text: 'NOVA Terminal 1.0 · restricted interpreter', kind: 'system' },
    { id: nextLineId++, text: "Type 'help' to see available commands. This is not a system shell.", kind: 'system' },
  ]);
  const [mode, setMode] = useState<ShellMode>('checking');
  const [input, setInput] = useState('');
  const [busy, setBusy] = useState(false);
  const [commands, setCommands] = useState<string[]>([]);
  const [historyIndex, setHistoryIndex] = useState(-1);
  const scrollRef = useRef<HTMLDivElement>(null);
  const inputRef = useRef<HTMLInputElement>(null);
  const { openApp } = useLauncher();
  const { updatePreferences } = usePreferences();

  // On the NOVA OS image a tiny loopback agent (/__agent/) offers a real bash
  // shell as the unprivileged `nova` user. Everywhere else, fall back to the
  // sandboxed interpreter. The probe never blocks typing for long.
  useEffect(() => {
    let cancelled = false;
    const controller = new AbortController();
    const timer = window.setTimeout(() => controller.abort(), 900);
    probeAgent(controller.signal)
      .then((available) => {
        if (cancelled) return;
        setMode(available ? 'local' : 'sandbox');
        if (available) {
          setLines((current) => [...current, { id: nextLineId++, text: "Local bash agent detected · commands run as the unprivileged 'nova' user on this machine. 'clear' clears the screen.", kind: 'system' as const }].slice(-500));
        }
      })
      .catch(() => { if (!cancelled) setMode('sandbox'); })
      .finally(() => window.clearTimeout(timer));
    return () => { cancelled = true; window.clearTimeout(timer); controller.abort(); };
  }, []);

  useEffect(() => {
    scrollRef.current?.scrollTo({ top: scrollRef.current.scrollHeight });
  }, [lines]);

  const runLocal = async (command: string) => {
    if (command === 'clear') { setLines([]); return; }
    const result = await execLocal(command);
    const output: TerminalLine[] = [];
    const append = (text: string, kind: TerminalLine['kind']) => {
      for (const raw of text.split('\n')) {
        if (raw.length > 8_000) output.push({ id: nextLineId++, text: `${raw.slice(0, 8_000)}…`, kind });
        else output.push({ id: nextLineId++, text: raw, kind });
      }
    };
    if (result.stdout) append(result.stdout, 'output');
    if (result.stderr) append(result.stderr, 'output');
    if (result.code !== 0) output.push({ id: nextLineId++, text: `[exit ${result.code}]`, kind: 'system' });
    setLines((current) => [...current, ...output].slice(-500));
  };

  const submit = async () => {
    const command = input.trim();
    if (!command || busy) return;
    setBusy(true);
    setCommands((current) => [...current, command].slice(-50));
    setHistoryIndex(-1);
    setLines((current) => [...current, { id: nextLineId++, text: command, kind: 'command' as const }].slice(-500));
    setInput('');
    try {
      if (mode === 'local') {
        await runLocal(command);
      } else {
        const result = await executeTerminalCommand(command, {
          openApp,
          setTheme: (theme) => updatePreferences({ theme }),
          listFiles: async () => { await initializeDatabase(); return getAllRecords<FileNode>('files'); },
          hardwareConcurrency: navigator.hardwareConcurrency,
        });
        if (result.clear) setLines([]);
        else setLines((current) => [...current, ...result.lines.map((text) => ({ id: nextLineId++, text, kind: 'output' as const }))].slice(-500));
      }
    } catch (error) {
      setLines((current) => [...current, { id: nextLineId++, text: error instanceof Error ? error.message : 'Command failed.', kind: 'output' as const }].slice(-500));
    } finally {
      setBusy(false);
      window.setTimeout(() => inputRef.current?.focus(), 0);
    }
  };

  return (
    <div className="dark-surface flex h-full flex-col bg-[#050811]/95 font-mono" onClick={() => inputRef.current?.focus()}>
      <div className="flex items-center gap-2 border-b border-ink/[0.06] bg-ink/[0.02] px-3 py-2 text-[10px] text-muted">
        {mode === 'local' ? (
          <>
            <AlertTriangle size={12} className="text-amber-300/80" />
            <span className="text-amber-200/90">LOCAL BASH · real shell as user <code>nova</code> — not sandboxed</span>
            <span className="ml-auto hidden sm:inline">LOOPBACK ONLY · THIS MACHINE</span>
          </>
        ) : (
          <>
            <LockKeyhole size={12} className="text-emerald-300/60" /> Restricted session <span className="ml-auto">NO CMD · NO POWERSHELL · NO EVAL</span>
          </>
        )}
      </div>
      <div ref={scrollRef} className="app-scroll min-h-0 flex-1 overflow-y-auto p-4 text-[12px] leading-6" aria-live="polite">
        {lines.map((line) => line.kind === 'command' ? (
          <div key={line.id} className="flex gap-2 text-ink/85"><span className="shrink-0 text-nova-cyan/70">{mode === 'local' ? 'nova@nova-os' : 'explorer@nova'}<span className="text-muted">:~$</span></span><span className="whitespace-pre-wrap break-all">{line.text}</span></div>
        ) : <div key={line.id} className={`whitespace-pre-wrap break-words ${line.kind === 'system' ? 'text-nova-blue/55' : 'text-ink/65'}`}>{line.text}</div>)}
        {busy && <div className="text-muted">{mode === 'local' ? 'Running…' : 'Processing restricted command…'}</div>}
      </div>
      <form className="flex shrink-0 items-center gap-2 border-t border-ink/[0.055] px-4 py-3" onSubmit={(event) => { event.preventDefault(); void submit(); }}>
        <ChevronRight size={15} className="accent-text shrink-0" />
        <input
          ref={inputRef}
          className="min-w-0 flex-1 bg-transparent font-mono text-xs text-ink/85 caret-nova-cyan outline-none placeholder:text-muted"
          value={input}
          onChange={(event) => setInput(event.target.value)}
          onKeyDown={(event) => {
            if (event.key === 'ArrowUp') {
              event.preventDefault();
              const index = historyIndex < 0 ? commands.length - 1 : Math.max(0, historyIndex - 1);
              if (commands[index] !== undefined) { setHistoryIndex(index); setInput(commands[index]); }
            }
            if (event.key === 'ArrowDown') {
              event.preventDefault();
              const index = historyIndex + 1;
              if (index >= commands.length) { setHistoryIndex(-1); setInput(''); }
              else { setHistoryIndex(index); setInput(commands[index]); }
            }
          }}
          placeholder={mode === 'local' ? "bash command… (ls, ip a, free -h, systemctl)" : "Enter a NOVA command…"}
          maxLength={mode === 'local' ? 2000 : 500}
          autoFocus
          autoCapitalize="off"
          autoComplete="off"
          spellCheck={false}
          aria-label="Terminal command input"
          disabled={busy}
        />
      </form>
    </div>
  );
}
