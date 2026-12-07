import { describe, expect, it } from 'vitest';
import { clamp, createId, formatBytes, formatDateTime, toLocalDateKey } from './utils';

describe('createId', () => {
  it('prefixes crypto UUIDs when available', () => {
    const id = createId('note');
    expect(id.startsWith('note-')).toBe(true);
    expect(id.length).toBeGreaterThan('note-'.length + 8);
  });

  it('produces unique ids across many calls', () => {
    const ids = new Set(Array.from({ length: 200 }, () => createId()));
    expect(ids.size).toBe(200);
  });
});

describe('formatBytes', () => {
  it('handles zero, negatives, and non-finite input', () => {
    expect(formatBytes(0)).toBe('0 B');
    expect(formatBytes(-5)).toBe('0 B');
    expect(formatBytes(Number.NaN)).toBe('0 B');
  });

  it('scales through units with sensible precision', () => {
    expect(formatBytes(512)).toBe('512 B');
    expect(formatBytes(1_536)).toBe('1.5 KB');
    expect(formatBytes(5 * 1024 * 1024)).toBe('5.0 MB');
    expect(formatBytes(10 * 1024 * 1024)).toBe('10 MB');
    expect(formatBytes(1024 ** 4)).toBe('1.0 TB');
  });
});

describe('formatDateTime', () => {
  it('falls back for invalid dates', () => {
    expect(formatDateTime('not-a-date')).toBe('Unknown date');
  });

  it('formats valid ISO timestamps', () => {
    expect(formatDateTime('2026-01-01T12:00:00.000Z')).not.toBe('Unknown date');
  });
});

describe('date and clamp helpers', () => {
  it('builds local date keys with zero padding', () => {
    expect(toLocalDateKey(new Date(2026, 0, 5))).toBe('2026-01-05');
    expect(toLocalDateKey(new Date(2026, 11, 31))).toBe('2026-12-31');
  });

  it('clamps values into range, including inverted bounds', () => {
    expect(clamp(5, 0, 10)).toBe(5);
    expect(clamp(-1, 0, 10)).toBe(0);
    expect(clamp(11, 0, 10)).toBe(10);
    expect(clamp(7, 10, 0)).toBe(0);
  });
});
