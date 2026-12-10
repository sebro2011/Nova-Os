import { afterEach, describe, expect, it, vi } from 'vitest';
import { fetchNativeStatus, nativeJobBusy, parseNativeJob, parseNativeStatus, parseNativeUpdatePolicy, requestNativeAction, setNativeUpdatePolicy } from './nativeApps';

const job = { id: 'one', action: 'install', appId: 'org.videolan.VLC', state: 'running', output: 'Downloading', error: null };
const app = { id: 'org.videolan.VLC', name: 'VLC', description: 'Media player', category: 'Media', installed: false, managed: true, version: null };
const status = { apiVersion: 1, available: true, apps: [app], job };

afterEach(() => vi.unstubAllGlobals());

describe('Linux app API', () => {
  it('parses update-capable services and automatic jobs while keeping old services compatible', () => {
    const value = parseNativeStatus({ ...status, capabilities: ['flatpak-updates-v1'],
      updates: { checkedAt: 1700000000, refs: [{ appId: app.id, ref: `app/${app.id}/x86_64/stable` }], stale: false, error: null },
      updatePolicy: { mode: 'off', intervalHours: 24, lastAttemptAt: null, error: null } });
    expect(value.updates?.refs).toHaveLength(1);
    expect(value.updatePolicy?.mode).toBe('off');
    expect(parseNativeStatus(status).updates).toBeUndefined();
    expect(parseNativeJob({ ...job, action: 'update-all', appId: 'catalog', source: 'automatic' }).source).toBe('automatic');
  });

  it('rejects malformed preferences and incomplete update-capable responses', () => {
    for (const mode of ['always', true, ['off'], null]) {
      expect(() => parseNativeUpdatePolicy({ mode, intervalHours: 24, lastAttemptAt: null, error: null })).toThrow();
    }
    expect(() => parseNativeUpdatePolicy({ mode: 'update', intervalHours: 24, lastAttemptAt: NaN, error: null })).toThrow();
    expect(() => parseNativeStatus({ ...status, capabilities: ['flatpak-updates-v1'] })).toThrow();
    expect(() => parseNativeJob({ ...job, source: 'remote-admin' })).toThrow();
  });

  it('saves update opt-in only through the guarded relative API', async () => {
    const updatePolicy = { mode: 'update', intervalHours: 24, lastAttemptAt: null, error: null };
    const fetch = vi.fn().mockResolvedValue({ ok: true, json: async () => ({ updatePolicy }) });
    vi.stubGlobal('fetch', fetch);
    expect((await setNativeUpdatePolicy('update')).mode).toBe('update');
    expect(fetch).toHaveBeenCalledWith('/__native/update-policy', expect.objectContaining({
      method: 'POST', headers: { 'Content-Type': 'application/json', 'X-Nova-Native': '1' }, body: '{"mode":"update"}',
    }));
  });

  it('validates catalog, versions and background jobs', () => {
    expect(parseNativeStatus(status).apps[0].installed).toBe(false);
    expect(parseNativeJob(job).output).toBe('Downloading');
    expect(nativeJobBusy(parseNativeJob(job))).toBe(true);
    expect(nativeJobBusy(null)).toBe(false);
    expect(nativeJobBusy(parseNativeJob({ ...job, state: 'failed', error: 'offline' }))).toBe(false);
  });

  it('rejects incorrect protocol and malformed status instead of fabricating installed apps', () => {
    for (const payload of [null, {}, { ...status, apiVersion: 2 }, { ...status, apps: [{ ...app, installed: 'yes' }] }, { ...status, apps: [app, app] }, { ...status, job: {} }]) {
      expect(() => parseNativeStatus(payload)).toThrow();
    }
    expect(() => parseNativeJob({ ...job, action: 'exec' })).toThrow();
    expect(() => parseNativeJob({ ...job, state: 'done' })).toThrow();
  });

  it('accepts an image without Flatpak as unavailable', () => {
    expect(parseNativeStatus({ apiVersion: 1, available: false, apps: [], job: null, error: 'Not installed' }).available).toBe(false);
  });

  it('reads uncached relative endpoints and sends no shell command', async () => {
    const fetch = vi.fn().mockResolvedValueOnce({ ok: true, json: async () => status }).mockResolvedValueOnce({ ok: true, json: async () => ({ job }) });
    vi.stubGlobal('fetch', fetch);
    await fetchNativeStatus();
    await requestNativeAction('install', app.id);
    expect(fetch).toHaveBeenNthCalledWith(1, '/__native/status', expect.objectContaining({ cache: 'no-store' }));
    expect(fetch).toHaveBeenNthCalledWith(2, '/__native/actions', expect.objectContaining({
      method: 'POST', headers: { 'Content-Type': 'application/json', 'X-Nova-Native': '1' },
      body: JSON.stringify({ action: 'install', appId: app.id }),
    }));
  });

  it('surfaces backend conflicts and rejects static-web HTML fallbacks', async () => {
    vi.stubGlobal('fetch', vi.fn().mockResolvedValueOnce({ ok: false, status: 409, json: async () => ({ error: 'Another operation is running' }) }).mockResolvedValueOnce({ ok: true, json: async () => { throw new SyntaxError('HTML'); } }));
    await expect(requestNativeAction('install', app.id)).rejects.toThrow('Another operation');
    await expect(fetchNativeStatus()).rejects.toThrow('unavailable');
  });
});
