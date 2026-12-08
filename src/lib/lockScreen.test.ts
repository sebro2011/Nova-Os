import { beforeEach, describe, expect, it } from 'vitest';
import {
  clearPin,
  getStoredPinHash,
  hashPin,
  isPinSet,
  normalizeLockTimeout,
  setPin,
  shouldAutoLock,
  verifyPin,
} from './lockScreen';
import { defaultPreferences, sanitizePreferences } from './preferences';

beforeEach(() => {
  localStorage.clear();
});

describe('normalizeLockTimeout', () => {
  it('keeps the supported values and rejects everything else', () => {
    expect(normalizeLockTimeout(0)).toBe(0);
    expect(normalizeLockTimeout(5)).toBe(5);
    expect(normalizeLockTimeout(10)).toBe(10);
    expect(normalizeLockTimeout(30)).toBe(30);
    expect(normalizeLockTimeout(60)).toBe(60);
    expect(normalizeLockTimeout(7)).toBe(0);
    expect(normalizeLockTimeout('10')).toBe(0);
    expect(normalizeLockTimeout(undefined)).toBe(0);
  });
});

describe('shouldAutoLock', () => {
  it('never locks when the timeout is 0', () => {
    expect(shouldAutoLock(0, 0, 10 * 60_000)).toBe(false);
  });

  it('locks only once the idle interval has elapsed', () => {
    const start = 1_000_000;
    expect(shouldAutoLock(start, 10, start + 9 * 60_000)).toBe(false);
    expect(shouldAutoLock(start, 10, start + 10 * 60_000)).toBe(true);
  });
});

describe('preferences integration', () => {
  it('defaults to 10 minutes', () => {
    expect(defaultPreferences.lockScreenTimeoutMinutes).toBe(10);
  });

  it('sanitizes missing/garbage values to the default', () => {
    expect(sanitizePreferences(null).lockScreenTimeoutMinutes).toBe(10);
    expect(sanitizePreferences({ lockScreenTimeoutMinutes: 42 }).lockScreenTimeoutMinutes).toBe(10);
    expect(sanitizePreferences({ lockScreenTimeoutMinutes: 30 }).lockScreenTimeoutMinutes).toBe(30);
  });
});

describe('PIN hashing and verification', () => {
  it('stores only a hash, never the plaintext PIN', async () => {
    await setPin('1234');
    const stored = getStoredPinHash();
    expect(stored).toBeTruthy();
    expect(stored).not.toContain('1234');
    expect(isPinSet()).toBe(true);
  });

  it('verifies the correct PIN and rejects wrong ones', async () => {
    await setPin('4821');
    expect(await verifyPin('4821')).toBe(true);
    expect(await verifyPin('4820')).toBe(false);
    expect(await verifyPin('')).toBe(false);
  });

  it('hashPin is deterministic and input-sensitive', async () => {
    expect(await hashPin('1234')).toBe(await hashPin('1234'));
    expect(await hashPin('1234')).not.toBe(await hashPin('1235'));
  });

  it('clearPin resets the lock to tap-to-resume', async () => {
    await setPin('1234');
    clearPin();
    expect(isPinSet()).toBe(false);
    expect(await verifyPin('anything')).toBe(true);
  });

  it('verifyPin with no PIN configured always resumes', async () => {
    expect(await verifyPin('0000')).toBe(true);
  });
});
