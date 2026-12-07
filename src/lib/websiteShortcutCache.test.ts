import { afterEach, describe, expect, it } from 'vitest';
import {
  clearPrimedWebsiteShortcuts,
  getPrimedWebsiteShortcuts,
  primeWebsiteShortcuts,
  sortWebsiteShortcuts,
} from './websiteShortcutCache';
import type { WebsiteShortcut } from '../types';

function shortcut(id: string, name: string, createdAt: string): WebsiteShortcut {
  return { id, name, url: `https://${id}.example`, icon: null, createdAt, showOnDesktop: false };
}

afterEach(() => {
  clearPrimedWebsiteShortcuts();
});

describe('website shortcut boot cache', () => {
  it('sorts by creation time and then name without mutating the input', () => {
    const input = [
      shortcut('b', 'Zeta', '2026-01-02T00:00:00.000Z'),
      shortcut('a', 'Alpha', '2026-01-02T00:00:00.000Z'),
      shortcut('c', 'Mid', '2026-01-01T00:00:00.000Z'),
    ];
    const snapshot = [...input];
    const sorted = sortWebsiteShortcuts(input);
    expect(sorted.map((item) => item.id)).toEqual(['c', 'a', 'b']);
    expect(input).toEqual(snapshot);
  });

  it('primes, serves, and clears the cached collection', () => {
    expect(getPrimedWebsiteShortcuts()).toBeNull();
    const records = [shortcut('one', 'One', '2026-01-01T00:00:00.000Z')];
    primeWebsiteShortcuts(records);
    expect(getPrimedWebsiteShortcuts()).toEqual(records);
    clearPrimedWebsiteShortcuts();
    expect(getPrimedWebsiteShortcuts()).toBeNull();
  });

  it('returns a defensive copy so callers cannot mutate the cache', () => {
    const records = [shortcut('one', 'One', '2026-01-01T00:00:00.000Z')];
    primeWebsiteShortcuts(records);
    const first = getPrimedWebsiteShortcuts();
    first?.pop();
    expect(getPrimedWebsiteShortcuts()).toHaveLength(1);
  });
});
