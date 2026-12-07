import { afterEach, describe, expect, it, vi } from 'vitest';
import { isKioskMode } from './kiosk';

function setQuery(query: string) {
  window.history.replaceState(null, '', query ? `/?${query}` : '/');
}

describe('isKioskMode', () => {
  afterEach(() => {
    vi.unstubAllEnvs();
    setQuery('');
  });

  it('is disabled by default', () => {
    expect(isKioskMode()).toBe(false);
  });

  it('is enabled by ?kiosk=1', () => {
    setQuery('kiosk=1');
    expect(isKioskMode()).toBe(true);
  });

  it('is enabled by ?kiosk=true', () => {
    setQuery('kiosk=true');
    expect(isKioskMode()).toBe(true);
  });

  it('ignores unrelated kiosk values', () => {
    setQuery('kiosk=0');
    expect(isKioskMode()).toBe(false);
  });

  it('is enabled by the VITE_NOVA_KIOSK build flag', () => {
    vi.stubEnv('VITE_NOVA_KIOSK', 'true');
    expect(isKioskMode()).toBe(true);
  });
});
