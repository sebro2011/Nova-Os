/**
 * Client for the NOVA OS image's live system endpoints.
 *
 * On the image, the loopback agent (same-origin /__agent/) exposes
 * GET /stats (CPU/memory/uptime/disk, read from /proc) and the image ships
 * root-owned nova-power / nova-wifi helpers (invoked via `sudo -n`).
 * Everywhere else none of this exists — callers must fall back to the
 * regular web behaviour.
 */

import { execOnAgent } from './novaAgent';

/**
 * Shell-quotes one argument for the bash -lc the agent uses. Anything the
 * user can type (an SSID, a Wi-Fi password) must go through this — never
 * interpolated raw.
 */
export function shellQuoteArg(value: string): string {
  return `'${value.replace(/'/g, `'\\''`)}'`;
}

export interface AgentStats {
  cpuPercent: number | null;
  memTotalMb: number | null;
  memAvailableMb: number | null;
  memUsedMb: number | null;
  loadAvg1: number | null;
  uptimeSeconds: number;
  diskTotalGb: number | null;
  diskUsedGb: number | null;
  diskAvailableGb: number | null;
}

const finiteOrNull = (value: unknown): number | null =>
  typeof value === 'number' && Number.isFinite(value) ? value : null;

/** Parses the agent's /stats payload; returns null when malformed. */
export function parseAgentStats(raw: string): AgentStats | null {
  try {
    const payload = JSON.parse(raw) as Record<string, unknown>;
    const uptime = finiteOrNull(payload.uptimeSeconds);
    if (uptime === null) return null;
    const cpu = finiteOrNull(payload.cpuPercent);
    return {
      cpuPercent: cpu === null ? null : Math.max(0, Math.min(100, Math.round(cpu))),
      memTotalMb: finiteOrNull(payload.memTotalMb),
      memAvailableMb: finiteOrNull(payload.memAvailableMb),
      memUsedMb: finiteOrNull(payload.memUsedMb),
      loadAvg1: finiteOrNull(payload.loadAvg1),
      uptimeSeconds: Math.max(0, Math.trunc(uptime)),
      diskTotalGb: finiteOrNull(payload.diskTotalGb),
      diskUsedGb: finiteOrNull(payload.diskUsedGb),
      diskAvailableGb: finiteOrNull(payload.diskAvailableGb),
    };
  } catch {
    return null;
  }
}

/** Fetches live stats with a short timeout; resolves null on any failure. */
export async function fetchAgentStats(timeoutMs = 1800): Promise<AgentStats | null> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const response = await fetch('/__agent/stats', { signal: controller.signal, cache: 'no-store' });
    if (!response.ok) return null;
    return parseAgentStats(await response.text());
  } catch {
    return null;
  } finally {
    clearTimeout(timer);
  }
}

/** Formats seconds as e.g. "3d 4h", "5h 22m", "12m". */
export function formatUptime(totalSeconds: number): string {
  const seconds = Math.max(0, Math.trunc(totalSeconds));
  const days = Math.floor(seconds / 86_400);
  const hours = Math.floor((seconds % 86_400) / 3_600);
  const minutes = Math.floor((seconds % 3_600) / 60);
  if (days > 0) return `${days}d ${hours}h`;
  if (hours > 0) return `${hours}h ${minutes}m`;
  return `${minutes}m`;
}

export interface WifiNetwork {
  inUse: boolean;
  ssid: string;
  signal: number;
  security: string | null;
}

/** Parses the JSON printed by `nova-wifi list`; returns [] on garbage. */
export function parseWifiList(raw: string): WifiNetwork[] {
  try {
    const payload = JSON.parse(raw) as { networks?: unknown };
    if (!Array.isArray(payload.networks)) return [];
    const networks: WifiNetwork[] = [];
    for (const entry of payload.networks) {
      if (typeof entry !== 'object' || entry === null) continue;
      const record = entry as Record<string, unknown>;
      const ssid = typeof record.ssid === 'string' ? record.ssid : '';
      if (!ssid) continue;
      const signal = finiteOrNull(record.signal);
      networks.push({
        inUse: record.inUse === true,
        ssid,
        signal: signal === null ? 0 : Math.max(0, Math.min(100, Math.trunc(signal))),
        security: typeof record.security === 'string' && record.security.length > 0 ? record.security : null,
      });
    }
    return networks;
  } catch {
    return [];
  }
}

export interface WifiStatus {
  nmAvailable: boolean;
  connected: boolean;
  ssid: string | null;
}

/** Parses the JSON printed by `nova-wifi status`; null when unavailable. */
export function parseWifiStatus(raw: string): WifiStatus | null {
  try {
    const payload = JSON.parse(raw) as Record<string, unknown>;
    if (typeof payload.nmAvailable !== 'boolean') return null;
    return {
      nmAvailable: payload.nmAvailable,
      connected: payload.connected === true,
      ssid: typeof payload.ssid === 'string' ? payload.ssid : null,
    };
  } catch {
    return null;
  }
}

export async function readWifiStatus(): Promise<WifiStatus | null> {
  try {
    const result = await execOnAgent('nova-wifi status');
    return parseWifiStatus(result.stdout);
  } catch {
    return null;
  }
}

export async function scanWifiNetworks(): Promise<WifiNetwork[] | null> {
  try {
    const result = await execOnAgent('nova-wifi list');
    if (result.code !== 0) return null;
    return parseWifiList(result.stdout);
  } catch {
    return null;
  }
}

export type PowerAction = 'reboot' | 'suspend' | 'poweroff';

/** Issues a power action via the NOPASSWD nova-power helper. Fire-and-forget. */
export async function requestPowerAction(action: PowerAction): Promise<void> {
  try {
    await execOnAgent(`sudo -n nova-power ${action}`);
  } catch {
    // The machine is going down — a broken fetch here is expected.
  }
}
