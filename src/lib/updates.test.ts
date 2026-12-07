import { describe, expect, it } from 'vitest';
import { parseUpdateApply, parseUpdateCheck } from './updates';

describe('parseUpdateCheck', () => {
  it('parses a typical check line', () => {
    const result = parseUpdateCheck('{"current":"nova-os-v1.0.8","latest":"nova-os-v1.0.9","bundleAvailable":true,"updateAvailable":true}');
    expect(result).toEqual({ current: 'nova-os-v1.0.8', latest: 'nova-os-v1.0.9', bundleAvailable: true, updateAvailable: true });
  });

  it('parses the up-to-date case', () => {
    const result = parseUpdateCheck('{"current":"nova-os-v1.0.9","latest":"nova-os-v1.0.9","bundleAvailable":true,"updateAvailable":false}');
    expect(result?.updateAvailable).toBe(false);
  });

  it('reports releases without an app bundle', () => {
    const result = parseUpdateCheck('{"current":"nova-os-v1.0.9","latest":"nova-os-v1.0.9","bundleAvailable":false,"updateAvailable":false}');
    expect(result?.bundleAvailable).toBe(false);
    expect(result?.updateAvailable).toBe(false);
  });

  it('accepts surrounding output (only the first line matters)', () => {
    const result = parseUpdateCheck('noise before\n{"current":"a","latest":"b","bundleAvailable":true,"updateAvailable":true}\nmore');
    // First line is not the JSON line — parser must fail safely here.
    expect(result).toBeNull();
  });

  it('returns null for errors and garbage', () => {
    expect(parseUpdateCheck('{"error":"release check failed"}')).toBeNull();
    expect(parseUpdateCheck('not json')).toBeNull();
    expect(parseUpdateCheck('')).toBeNull();
  });
});

describe('parseUpdateApply', () => {
  it('parses success', () => {
    const result = parseUpdateApply('{"ok":true,"version":"nova-os-v1.0.9","backup":"/opt/nova.previous"}');
    expect(result).toEqual({ ok: true, version: 'nova-os-v1.0.9', alreadyUpToDate: false });
  });

  it('parses already-up-to-date', () => {
    const result = parseUpdateApply('{"ok":true,"alreadyUpToDate":true,"version":"nova-os-v1.0.9"}');
    expect(result?.alreadyUpToDate).toBe(true);
    expect(result?.ok).toBe(true);
  });

  it('parses checksum failure', () => {
    const result = parseUpdateApply('{"error":"checksum mismatch — aborting before any change is applied"}');
    expect(result?.ok).toBe(false);
    expect(result?.error).toContain('checksum mismatch');
  });

  it('returns null for garbage', () => {
    expect(parseUpdateApply('traceback')).toBeNull();
  });
});
