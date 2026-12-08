import { useCallback, useEffect, useRef, useState } from 'react';
import { motion } from 'framer-motion';
import { Delete, ShieldCheck } from 'lucide-react';
import { isPinSet, verifyPin } from '../lib/lockScreen';

interface ScreenLockProps {
  onUnlock: () => void;
}

const DIGITS = ['1', '2', '3', '4', '5', '6', '7', '8', '9'] as const;
const PIN_MIN = 4;
const PIN_MAX = 6;

/**
 * Full-screen privacy overlay. This is not an authentication boundary — NOVA
 * has no accounts — it hides the desktop until the local user dismisses it.
 */
export function ScreenLock({ onUnlock }: ScreenLockProps) {
  const [now, setNow] = useState(() => new Date());
  const [pinInput, setPinInput] = useState('');
  const [pinSet] = useState(() => isPinSet());
  const [error, setError] = useState(0);
  const [busy, setBusy] = useState(false);
  const rootRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    const interval = window.setInterval(() => setNow(new Date()), 1000);
    rootRef.current?.focus();
    return () => window.clearInterval(interval);
  }, []);

  const tryUnlock = useCallback(async () => {
    if (!pinSet) {
      onUnlock();
      return;
    }
    if (pinInput.length < PIN_MIN || busy) return;
    setBusy(true);
    let ok: boolean;
    try {
      ok = await verifyPin(pinInput);
    } catch {
      ok = false;
    }
    setBusy(false);
    if (ok) {
      onUnlock();
      return;
    }
    setError((count) => count + 1);
    setPinInput('');
  }, [busy, onUnlock, pinInput, pinSet]);

  useEffect(() => {
    const handler = (event: KeyboardEvent) => {
      // The lock is modal; swallow everything and only allow PIN editing.
      if (/^[0-9]$/.test(event.key) && pinInput.length < PIN_MAX) {
        event.preventDefault();
        setPinInput((current) => current + event.key);
        return;
      }
      if (event.key === 'Backspace') {
        event.preventDefault();
        setPinInput((current) => current.slice(0, -1));
        return;
      }
      if (event.key === 'Enter') {
        event.preventDefault();
        void tryUnlock();
        return;
      }
      event.preventDefault();
    };
    window.addEventListener('keydown', handler, true);
    return () => window.removeEventListener('keydown', handler, true);
  }, [pinInput.length, tryUnlock]);

  // The lock screen renders a neutral 24h clock; the tray owns the user's 12/24h preference.
  const timeText = now.toLocaleTimeString(undefined, { hour: '2-digit', minute: '2-digit', hour12: false });
  const dateText = now.toLocaleDateString(undefined, { weekday: 'long', month: 'long', day: 'numeric' });

  return (
    <div
      ref={rootRef}
      role="dialog"
      aria-modal="true"
      aria-label="Screen locked"
      tabIndex={-1}
      className="fixed inset-0 z-[9999] flex flex-col items-center justify-center overflow-hidden bg-[#05070f]/95 outline-none backdrop-blur-2xl"
    >
      <div className="pointer-events-none absolute inset-0 bg-[radial-gradient(ellipse_at_center,rgba(56,89,255,0.12),transparent_65%)]" />
      <time className="relative select-none text-[96px] font-light leading-none tracking-tight text-ink/90">{timeText}</time>
      <p className="relative mt-2 select-none text-[13px] uppercase tracking-[0.3em] text-muted">{dateText}</p>
      <div className="relative mt-10 flex w-56 flex-col items-center gap-4">
        <ShieldCheck size={22} className="accent-text" aria-hidden="true" />
        <p className="text-[12px] font-medium text-ink/80">NOVA is locked</p>
        {pinSet ? (
          <>
            <div className="flex h-9 items-center gap-3" aria-label="PIN entry">
              {Array.from({ length: PIN_MAX }).map((_, index) => (
                <span
                  key={index}
                  className={`h-2.5 w-2.5 rounded-full transition-colors ${index < pinInput.length ? 'bg-[rgba(var(--accent-rgb),0.9)]' : 'bg-ink/15'}`}
                />
              ))}
            </div>
            {error > 0 && (
              <motion.p key={error} initial={{ x: -8, opacity: 0 }} animate={{ x: 0, opacity: 1 }} className="text-[11px] text-rose-300/90">
                Wrong PIN — try again
              </motion.p>
            )}
            <div className="grid grid-cols-3 gap-2">
              {DIGITS.map((digit) => (
                <button
                  key={digit}
                  type="button"
                  className="h-12 w-14 rounded-xl border border-ink/10 bg-ink/[0.05] text-lg text-ink/85 transition-colors hover:bg-ink/[0.09] focus-visible:outline focus-visible:outline-2 focus-visible:outline-[rgba(var(--accent-rgb),0.8)]"
                  onClick={() => setPinInput((current) => (current.length < PIN_MAX ? current + digit : current))}
                  aria-label={`Digit ${digit}`}
                >
                  {digit}
                </button>
              ))}
              <button
                type="button"
                className="h-12 w-14 rounded-xl border border-ink/10 bg-ink/[0.05] text-ink/70 transition-colors hover:bg-ink/[0.09]"
                onClick={() => setPinInput((current) => current.slice(0, -1))}
                aria-label="Backspace"
              >
                <Delete size={17} className="mx-auto" />
              </button>
              <button
                type="button"
                className="h-12 w-14 rounded-xl border border-ink/10 bg-ink/[0.05] text-lg text-ink/85 transition-colors hover:bg-ink/[0.09]"
                onClick={() => setPinInput((current) => (current.length < PIN_MAX ? current + '0' : current))}
                aria-label="Digit 0"
              >
                0
              </button>
              <button
                type="button"
                className="h-12 w-14 rounded-xl border border-[rgba(var(--accent-rgb),0.45)] bg-[rgba(var(--accent-rgb),0.28)] text-lg text-ink/90 transition-colors hover:bg-[rgba(var(--accent-rgb),0.4)] disabled:opacity-40"
                onClick={() => void tryUnlock()}
                disabled={pinInput.length < PIN_MIN || busy}
                aria-label="Unlock"
              >
                ✓
              </button>
            </div>
            <p className="text-[9px] text-muted">Enter your {PIN_MIN}–{PIN_MAX} digit PIN and press ✓</p>
          </>
        ) : (
          <button
            type="button"
            className="nova-button mt-1 h-11 w-40 text-[12px]"
            onClick={onUnlock}
          >
            Resume NOVA
          </button>
        )}
      </div>
    </div>
  );
}
