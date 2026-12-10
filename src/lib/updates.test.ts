import { afterEach, describe, expect, it, vi } from 'vitest';
import { parseUpdateApply, parseUpdateCheck, updateRequest } from './updates';

describe('parseUpdateCheck', () => {
  it('parses a typical check line', () => {
    const result = parseUpdateCheck('{"current":"nova-os-v1.0.8","latest":"nova-os-v1.0.9","signatureVerified":true,"bundleAvailable":true,"updateAvailable":true}');
    expect(result).toEqual({ current: 'nova-os-v1.0.8', latest: 'nova-os-v1.0.9', signatureVerified: true, bundleAvailable: true, updateAvailable: true });
  });

  it('parses the up-to-date case', () => {
    const result = parseUpdateCheck('{"current":"nova-os-v1.0.9","latest":"nova-os-v1.0.9","signatureVerified":true,"bundleAvailable":true,"updateAvailable":false}');
    expect(result?.updateAvailable).toBe(false);
  });

  it('reports releases without an app bundle', () => {
    const result = parseUpdateCheck('{"current":"nova-os-v1.0.9","latest":"nova-os-v1.0.9","signatureVerified":false,"bundleAvailable":false,"updateAvailable":false}');
    expect(result?.bundleAvailable).toBe(false);
    expect(result?.updateAvailable).toBe(false);
  });

  it('accepts surrounding output (only the first line matters)', () => {
    const result = parseUpdateCheck('noise before\n{"current":"a","latest":"b","signatureVerified":true,"bundleAvailable":true,"updateAvailable":true}\nmore');
    // First line is not the JSON line — parser must fail safely here.
    expect(result).toBeNull();
  });

  it('never accepts unsigned or contradictory update availability', () => {
    expect(parseUpdateCheck(JSON.stringify({ current: 'v1', latest: 'v2', bundleAvailable: true, updateAvailable: true, signatureVerified: false }))).toBeNull();
    expect(parseUpdateCheck(JSON.stringify({ current: 'v1', latest: 'v2', bundleAvailable: false, updateAvailable: true, signatureVerified: true }))).toBeNull();
    expect(parseUpdateCheck(JSON.stringify({ current: 'v1', latest: 'v2', bundleAvailable: true, updateAvailable: true }))).toBeNull();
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

describe('strict update result handling', () => {
  it('rejects null and missing boolean status instead of reporting up-to-date', () => {
    expect(parseUpdateCheck('null')).toBeNull();
    expect(parseUpdateCheck('{"current":"v1","latest":"v2"}')).toBeNull();
    expect(parseUpdateApply('null')).toBeNull();
  });
});


afterEach(() => vi.unstubAllGlobals());
describe('dedicated update service client', () => {
  const idle = { service: 'nova-update', apiVersion: 2, job: null };
  it('uses fixed endpoints and a checked version, never a shell command', async () => {
    const fetch = vi.fn().mockResolvedValue({ ok: true, json: async () => idle });
    vi.stubGlobal('fetch', fetch);
    await updateRequest();
    expect(fetch.mock.calls[0][0]).toBe('/__update/status');
    await updateRequest('apply', 'v2');
    expect(fetch.mock.calls[1][0]).toBe('/__update/actions');
    expect(JSON.parse(fetch.mock.calls[1][1].body)).toEqual({ action: 'apply', expected: 'v2' });
    expect(fetch.mock.calls[1][1].headers['X-Nova-Update']).toBe('1');
    expect(fetch.mock.calls[1][1].cache).toBe('no-store');
  });
  it('preserves a real server error', async () => {
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue({ ok: false, status: 409, json: async () => ({ error: 'Check again' }) }));
    await expect(updateRequest('apply', 'v2')).rejects.toThrow('Check again');
  });
  it('rejects a hosted HTML fallback and unrelated health service', async () => {
    vi.stubGlobal('fetch', vi.fn().mockResolvedValueOnce({ ok: true, json: async () => { throw new Error('HTML'); } }).mockResolvedValue({ ok: true, json: async () => ({ ok: true }) }));
    await expect(updateRequest()).rejects.toThrow('older image');
    await expect(updateRequest()).rejects.toThrow('Invalid update service response');
  });
});
