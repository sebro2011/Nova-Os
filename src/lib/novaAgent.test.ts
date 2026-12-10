import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

beforeEach(() => vi.resetModules());
afterEach(() => vi.unstubAllGlobals());
const json = (value: unknown, status = 200) => ({ ok: status < 400, status, json: async () => value });
const token = 'x'.repeat(43);

describe('secured local agent client', () => {
  it('requires the correct service and protocol when probing', async () => {
    const fetch = vi.fn().mockResolvedValueOnce(json({ ok: true })).mockResolvedValueOnce(json({ ok: true, service: 'nova-agent', apiVersion: 2 }));
    vi.stubGlobal('fetch', fetch);
    const { probeNovaAgent } = await import('./novaAgent');
    expect(await probeNovaAgent()).toBe(false);
    expect(await probeNovaAgent()).toBe(true);
    expect(fetch.mock.calls[0][1].headers['X-Nova-Agent']).toBe('1');
  });

  it('gets a memory-only token before exec and does not put it in a URL', async () => {
    const fetch = vi.fn().mockResolvedValueOnce(json({ token })).mockResolvedValue(json({ stdout: 'ok', stderr: '', code: 0 }));
    vi.stubGlobal('fetch', fetch);
    const { execOnAgent } = await import('./novaAgent');
    expect((await execOnAgent('printf ok')).stdout).toBe('ok');
    await execOnAgent('true');
    expect(fetch.mock.calls.map((call) => call[0])).toEqual(['/__agent/session', '/__agent/exec', '/__agent/exec']);
    expect(fetch.mock.calls[1][1].headers.Authorization).toBe(`Bearer ${token}`);
    expect(JSON.parse(fetch.mock.calls[1][1].body)).toEqual({ command: 'printf ok' });
    expect(fetch.mock.calls[1][1].cache).toBe('no-store');
  });

  it('shares concurrent token acquisition rather than creating multiple sessions', async () => {
    const fetch = vi.fn().mockResolvedValueOnce(json({ token })).mockResolvedValue(json({ stdout: '', stderr: '', code: 0 }));
    vi.stubGlobal('fetch', fetch);
    const { execOnAgent } = await import('./novaAgent');
    await Promise.all([execOnAgent('one'), execOnAgent('two')]);
    expect(fetch.mock.calls.filter((call) => call[0] === '/__agent/session')).toHaveLength(1);
  });

  it('clears an expired token, but only retries a command on the next explicit call', async () => {
    const fetch = vi.fn().mockResolvedValueOnce(json({ token })).mockResolvedValueOnce(json({ error: 'Session expired' }, 401)).mockResolvedValueOnce(json({ token })).mockResolvedValueOnce(json({ stdout: '', stderr: '', code: 0 }));
    vi.stubGlobal('fetch', fetch);
    const { execOnAgent } = await import('./novaAgent');
    await expect(execOnAgent('touch test')).rejects.toThrow('Session expired');
    expect(fetch).toHaveBeenCalledTimes(2);
    await execOnAgent('touch test');
    expect(fetch).toHaveBeenCalledTimes(4);
  });

  it('never repeats commands on an uncertain network response', async () => {
    const fetch = vi.fn().mockResolvedValueOnce(json({ token })).mockRejectedValueOnce(new Error('Network lost'));
    vi.stubGlobal('fetch', fetch);
    const { execOnAgent } = await import('./novaAgent');
    await expect(execOnAgent('touch test')).rejects.toThrow('Network lost');
    expect(fetch).toHaveBeenCalledTimes(2);
  });

  it('does not accept malformed token or fabricated command results', async () => {
    const fetch = vi.fn().mockResolvedValueOnce(json({ token: 'bad' })).mockResolvedValueOnce(json({ token })).mockResolvedValueOnce(json(null));
    vi.stubGlobal('fetch', fetch);
    const { execOnAgent } = await import('./novaAgent');
    await expect(execOnAgent('true')).rejects.toThrow('Invalid agent session');
    await expect(execOnAgent('true')).rejects.toThrow('Invalid command result');
  });
});
