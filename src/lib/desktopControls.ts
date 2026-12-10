/** Session-owned logind/NetworkManager controls. No shell, sudo, or root API. */
export type PowerAction = 'reboot' | 'suspend' | 'poweroff';
export interface DesktopNetwork {
  id: string; ssid: string; signal: number; inUse: boolean;
  security: string | null; supported: boolean;
}
export interface DesktopStatus {
  service: 'nova-desktop-controls'; apiVersion: 1; active: boolean;
  power: Record<PowerAction, boolean>;
  wifi: null | {
    nmAvailable: boolean; connected: boolean; ssid: string | null;
    wifiDevice: boolean; canConnect: boolean; checkedAt: number; networks: DesktopNetwork[];
  };
  job: null | { id: string; action: PowerAction | 'scan' | 'connect'; state: 'running' | 'succeeded' | 'failed'; error: string | null };
  error: string | null;
}
const record = (value: unknown): value is Record<string, unknown> => !!value && typeof value === 'object' && !Array.isArray(value);
const textOrNull = (value: unknown) => value === null || typeof value === 'string';
const actions = ['scan', 'connect', 'reboot', 'suspend', 'poweroff'];
export function parseDesktopStatus(value: unknown): DesktopStatus {
  if (!record(value) || value.service !== 'nova-desktop-controls' || value.apiVersion !== 1 || typeof value.active !== 'boolean'
    || !record(value.power) || !['reboot', 'suspend', 'poweroff'].every((key) => typeof (value.power as Record<string, unknown>)[key] === 'boolean')
    || !textOrNull(value.error)) throw new Error('Invalid desktop control status.');
  if (value.job !== null && (!record(value.job) || typeof value.job.id !== 'string' || typeof value.job.action !== 'string'
    || !actions.includes(value.job.action) || !['running', 'succeeded', 'failed'].includes(value.job.state as string) || !textOrNull(value.job.error))) throw new Error('Invalid desktop action status.');
  const wifi = value.wifi;
  if (wifi !== null && (!record(wifi) || !['nmAvailable', 'connected', 'wifiDevice', 'canConnect'].every((key) => typeof wifi[key] === 'boolean')
    || !textOrNull(wifi.ssid) || typeof wifi.checkedAt !== 'number' || !Number.isFinite(wifi.checkedAt) || !Array.isArray(wifi.networks)
    || wifi.networks.length > 256 || !wifi.networks.every((entry) => record(entry) && typeof entry.id === 'string' && typeof entry.ssid === 'string'
      && typeof entry.signal === 'number' && Number.isFinite(entry.signal) && entry.signal >= 0 && entry.signal <= 100
      && typeof entry.inUse === 'boolean' && textOrNull(entry.security) && typeof entry.supported === 'boolean'))) throw new Error('Invalid Wi-Fi status.');
  return value as unknown as DesktopStatus;
}
export class DesktopHttpError extends Error {}
export class DesktopControlsClient {
  private token: string | null = null;
  private closed = false;
  close() { this.closed = true; this.token = null; }
  private async request(path: string, body?: unknown): Promise<unknown> {
    if (this.closed) throw new Error('Desktop controls closed. Reopen Quick settings.');
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 12000);
    try {
      const response = await fetch(`/__desktop/${path}`, {
        method: body === undefined ? 'GET' : 'POST', cache: 'no-store', signal: controller.signal,
        headers: { 'X-Nova-Desktop': '1', ...(body === undefined ? {} : { 'Content-Type': 'application/json' }), ...(this.token ? { Authorization: `Bearer ${this.token}` } : {}) },
        ...(body === undefined ? {} : { body: JSON.stringify(body) }),
      });
      let value: unknown;
      try { value = await response.json(); } catch { throw new Error('Desktop controls need the updated NOVA image session bridge.'); }
      if (!response.ok) throw new DesktopHttpError(record(value) && typeof value.error === 'string' ? value.error : `Desktop control HTTP ${response.status}`);
      return value;
    } finally { clearTimeout(timer); }
  }
  async status(): Promise<DesktopStatus> { return parseDesktopStatus(await this.request('status')); }
  private async grant() {
    if (this.token) return;
    const value = await this.request('session', {});
    if (!record(value) || typeof value.token !== 'string' || !/^[A-Za-z0-9_-]{43}$/.test(value.token)) throw new Error('Invalid desktop grant.');
    if (this.closed) throw new Error('Desktop controls closed.');
    this.token = value.token;
  }
  async perform(action: PowerAction | 'scan' | 'connect', onStatus: (status: DesktopStatus) => void, networkId?: string, password?: string): Promise<DesktopStatus> {
    await this.grant();
    let status: DesktopStatus;
    try {
      status = parseDesktopStatus(await this.request('actions', { action, ...(action === 'connect' ? { networkId, password: password ?? '' } : {}) }));
    } catch (error) {
      if (error instanceof DesktopHttpError) throw error;
      // Never replay an uncertain network join/power request. A new panel can
      // inspect the running job without sending the action again.
      throw Object.assign(new Error('Action response was lost; it may still be running. Reopen Quick settings to inspect status before retrying.'), { cause: error });
    }
    const id = status.job?.id;
    const deadline = Date.now() + 90000;
    while (status.job?.state === 'running') {
      onStatus(status);
      if (Date.now() > deadline) throw new Error('Still waiting for the desktop action. Reopen Quick settings to inspect status; do not repeat it blindly.');
      await new Promise((resolve) => setTimeout(resolve, 800));
      status = await this.status();
      if (status.job?.id !== id) throw new Error('Desktop action changed in another window. Refresh status.');
    }
    onStatus(status);
    if (!id || !status.job) throw new Error('Desktop action was not acknowledged.');
    if (status.job.state === 'failed') throw new Error(status.job.error || 'Desktop action failed.');
    return status;
  }
}
