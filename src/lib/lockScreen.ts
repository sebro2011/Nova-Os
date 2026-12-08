/**
 * NOVA screen lock — a kiosk privacy shield, not an authentication boundary.
 * NOVA has no user accounts or passwords; locking simply hides the desktop
 * behind an opaque overlay until the local user dismisses it (optionally
 * gated by a short numeric PIN chosen by the local user).
 */

const LOCK_PIN_KEY = 'nova.lock.pin.v1';
export const LOCK_SCREEN_EVENT = 'nova-lock-screen';

/** Ask the desktop shell to show the lock screen (used by Quick Settings / menus). */
export function requestScreenLock(): void {
  window.dispatchEvent(new CustomEvent<void>(LOCK_SCREEN_EVENT));
}

export function normalizeLockTimeout(minutes: unknown): 0 | 5 | 10 | 30 | 60 {
  return minutes === 0 || minutes === 5 || minutes === 10 || minutes === 30 || minutes === 60 ? minutes : 0;
}

/** True when an idle auto-lock should engage. Pure and unit-tested. */
export function shouldAutoLock(lastActivityMs: number, timeoutMinutes: number, now: number = Date.now()): boolean {
  if (!timeoutMinutes || timeoutMinutes <= 0) return false;
  return now - lastActivityMs >= timeoutMinutes * 60_000;
}

/** Backwards-compatible fallback when WebCrypto is unavailable (never silently plaintext). */
function fallbackHash(text: string): string {
  let h1 = 0xdeadbeef ^ text.length;
  let h2 = 0x41c6ce57 ^ text.length;
  for (let i = 0; i < text.length; i += 1) {
    const ch = text.charCodeAt(i);
    h1 = Math.imul(h1 ^ ch, 2654435761);
    h2 = Math.imul(h2 ^ ch, 1597334677);
  }
  h1 = Math.imul(h1 ^ (h1 >>> 16), 2246822507) ^ Math.imul(h2 ^ (h2 >>> 13), 3266489909);
  h2 = Math.imul(h2 ^ (h2 >>> 16), 2246822507) ^ Math.imul(h1 ^ (h1 >>> 13), 3266489909);
  return `fb${(h2 >>> 0).toString(16).padStart(8, '0')}${(h1 >>> 0).toString(16).padStart(8, '0')}`;
}

export async function hashPin(pin: string): Promise<string> {
  try {
    if (globalThis.crypto?.subtle) {
      const digest = await globalThis.crypto.subtle.digest('SHA-256', new TextEncoder().encode(`nova-lock-pin:${pin}`));
      return Array.from(new Uint8Array(digest)).map((byte) => byte.toString(16).padStart(2, '0')).join('');
    }
  } catch {
    // fall through to the non-crypto fallback
  }
  return fallbackHash(`nova-lock-pin:${pin}`);
}

export function getStoredPinHash(): string | null {
  try {
    const value = localStorage.getItem(LOCK_PIN_KEY);
    return typeof value === 'string' && value.length > 0 ? value : null;
  } catch {
    return null;
  }
}

export function isPinSet(): boolean {
  return getStoredPinHash() !== null;
}

export async function setPin(pin: string): Promise<void> {
  const digest = await hashPin(pin);
  try {
    localStorage.setItem(LOCK_PIN_KEY, digest);
  } catch {
    throw new Error('Could not save the PIN — browser storage is blocked or full.');
  }
}

export function clearPin(): void {
  try {
    localStorage.removeItem(LOCK_PIN_KEY);
  } catch {
    /* storage blocked — nothing else we can do */
  }
}

export async function verifyPin(pin: string): Promise<boolean> {
  const stored = getStoredPinHash();
  if (!stored) return true; // No PIN configured — any input resumes the session.
  return (await hashPin(pin)) === stored;
}
