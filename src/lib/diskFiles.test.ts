import { afterEach, describe, expect, it, vi } from 'vitest';
import { DiskError, DiskFilesClient, parseDiskListing, parseDiskStatus } from './diskFiles';

const status = { apiVersion: 1, roots: [{ id: 'documents', name: 'Documents', available: true }], limits: { textBytes: 2097152, uploadBytes: 26214400, listEntries: 500 } };
const token = `Bearer ${'a'.repeat(43)}`;
const json = (data: unknown, ok = true, code = 200) => ({ ok, status: code, json: async () => data });
afterEach(() => vi.unstubAllGlobals());

describe('Scoped disk API client', () => {
  it('rejects unsupported schemas, duplicate roots, and invalid entries', () => {
    expect(parseDiskStatus(status).roots[0].id).toBe('documents');
    for (const value of [null, {}, { ...status, apiVersion: 2 }, { ...status, roots: [...status.roots, ...status.roots] }, { ...status, roots: [{ id: 'etc', name: 'System', available: true }] }]) expect(() => parseDiskStatus(value)).toThrow();
    expect(() => parseDiskListing({ entries: [{ name: 'a', kind: ['file'], size: 1, modifiedAt: 1 }], truncated: false, skipped: 0 })).toThrow();
  });

  it('probes without connecting or reading contents, then keeps the token only in memory', async () => {
    const fetch = vi.fn().mockResolvedValueOnce(json(status)).mockResolvedValueOnce(json({ token })).mockResolvedValueOnce(json({ entries: [], truncated: false, skipped: 0 }));
    vi.stubGlobal('fetch', fetch);
    const client = new DiskFilesClient();
    await client.status();
    expect(fetch).toHaveBeenCalledTimes(1);
    expect(fetch.mock.calls[0][0]).toBe('/__files/status');
    expect((fetch.mock.calls[0][1].headers as Headers).get('Authorization')).toBeNull();
    await client.connect();
    await client.list('documents', ['My Work']);
    expect(fetch.mock.calls[2][0]).toBe('/__files/list?root=documents&path=%5B%22My+Work%22%5D');
    expect((fetch.mock.calls[2][1].headers as Headers).get('Authorization')).toBe(token);
    expect((fetch.mock.calls[2][1].headers as Headers).get('X-Nova-Files')).toBe('1');
    expect(fetch.mock.calls[2][1].cache).toBe('no-store');
  });

  it('uses fixed actions with versions and preserves conflict errors', async () => {
    const fetch = vi.fn().mockResolvedValue(json({ error: 'File changed on disk' }, false, 409));
    vi.stubGlobal('fetch', fetch);
    const client = new DiskFilesClient();
    await expect(client.save('documents', ['Draft.txt'], 'my draft', 'a'.repeat(64))).rejects.toMatchObject({ status: 409, message: 'File changed on disk' });
    expect(JSON.parse(fetch.mock.calls[0][1].body)).toEqual({ action: 'save', root: 'documents', path: ['Draft.txt'], payload: { content: 'my draft', version: 'a'.repeat(64) } });
  });

  it('explains HTML fallback responses on hosted web deployments', async () => {
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue({ ok: true, json: async () => { throw new SyntaxError('HTML'); } }));
    await expect(new DiskFilesClient().status()).rejects.toThrow('updated NOVA Ubuntu image');
  });

  it('revokes old sessions before reconnecting and drops revoked tokens', async () => {
    const fetch = vi.fn().mockResolvedValueOnce(json({ token })).mockResolvedValueOnce(json({ ok: true })).mockResolvedValueOnce(json({ token })).mockResolvedValueOnce(json({ ok: true })).mockResolvedValueOnce(json(status));
    vi.stubGlobal('fetch', fetch);
    const client = new DiskFilesClient();
    await client.connect(); await client.connect(); await client.disconnect(); await client.status();
    expect(fetch.mock.calls.map((call) => call[0])).toEqual(['/__files/connect', '/__files/disconnect', '/__files/connect', '/__files/disconnect', '/__files/status']);
    expect((fetch.mock.calls[4][1].headers as Headers).get('Authorization')).toBeNull();
  });

  it('caps uploads before sending and sends actual file bytes, not shell commands', async () => {
    const fetch = vi.fn().mockResolvedValue(json({ ok: true })); vi.stubGlobal('fetch', fetch);
    const client = new DiskFilesClient();
    await expect(client.upload('downloads', [], { size: 26 * 1024 * 1024 } as File)).rejects.toBeInstanceOf(DiskError);
    expect(fetch).not.toHaveBeenCalled();
    const file = new File(['data'], 'sample.bin');
    await client.upload('downloads', [], file);
    expect(fetch.mock.calls[0][1].body).toBe(file);
    expect(fetch.mock.calls[0][0]).toContain('name=sample.bin');
  });
});
