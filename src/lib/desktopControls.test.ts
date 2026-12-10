import { afterEach, describe, expect, it, vi } from 'vitest';
import { DesktopControlsClient, parseDesktopStatus } from './desktopControls';
const idle = { service: 'nova-desktop-controls', apiVersion: 1, active: true, power: { reboot: true, suspend: false, poweroff: true }, wifi: null, job: null, error: null };
const json = (value: unknown, status = 200) => ({ ok: status < 400, status, json: async () => value });
afterEach(() => vi.unstubAllGlobals());
describe('unprivileged desktop control client', () => {
  it('rejects unrelated services and malformed capabilities', () => {
    expect(parseDesktopStatus(idle).active).toBe(true);
    for (const value of [null, {}, { ...idle, service: 'nova-agent' }, { ...idle, power: { reboot: 'yes' } }, { ...idle, wifi: {} }]) expect(() => parseDesktopStatus(value)).toThrow();
  });
  it('obtains a grant and sends an exact JSON action without a shell command', async () => {
    const fetch = vi.fn().mockResolvedValueOnce(json({ token: 'a'.repeat(43) })).mockResolvedValueOnce(json({ ...idle, job: { id: 'job1', action: 'connect', state: 'succeeded', error: null } }));
    vi.stubGlobal('fetch', fetch);
    await new DesktopControlsClient().perform('connect', vi.fn(), 'opaque-network', 'test-passphrase');
    expect(fetch.mock.calls.map((call) => call[0])).toEqual(['/__desktop/session', '/__desktop/actions']);
    expect(JSON.parse(fetch.mock.calls[1][1].body)).toEqual({ action: 'connect', networkId: 'opaque-network', password: 'test-passphrase' });
    expect(fetch.mock.calls[1][1].headers.Authorization).toBe(`Bearer ${'a'.repeat(43)}`);
    expect(fetch.mock.calls[1][1].cache).toBe('no-store');
  });
  it('never retries uncertain power actions or claims they succeeded', async () => {
    const fetch = vi.fn().mockResolvedValueOnce(json({ token: 'a'.repeat(43) })).mockRejectedValueOnce(new Error('Connection lost'));
    vi.stubGlobal('fetch', fetch);
    await expect(new DesktopControlsClient().perform('reboot', vi.fn())).rejects.toThrow('may still be running');
    expect(fetch).toHaveBeenCalledTimes(2);
  });
  it('propagates OS denials and failed jobs', async () => {
    vi.stubGlobal('fetch', vi.fn().mockResolvedValueOnce(json({ token: 'a'.repeat(43) })).mockResolvedValueOnce(json({ error: 'Inhibited' }, 409)));
    await expect(new DesktopControlsClient().perform('reboot', vi.fn())).rejects.toThrow('Inhibited');
    vi.stubGlobal('fetch', vi.fn().mockResolvedValueOnce(json({ token: 'a'.repeat(43) })).mockResolvedValueOnce(json({ ...idle, job: { id: 'job', action: 'scan', state: 'failed', error: 'No adapter' } })));
    await expect(new DesktopControlsClient().perform('scan', vi.fn())).rejects.toThrow('No adapter');
  });
  it('explains hosted HTML fallbacks and closes without persisting a grant', async () => {
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue({ ok: true, json: async () => { throw new Error('HTML'); } }));
    const client = new DesktopControlsClient();
    await expect(client.status()).rejects.toThrow('updated NOVA image');
    client.close();
    await expect(client.status()).rejects.toThrow('closed');
  });
});
