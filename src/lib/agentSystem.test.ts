import { describe, expect, it } from 'vitest';
import { formatUptime, parseAgentStats, parseWifiList, parseWifiStatus, shellQuoteArg } from './agentSystem';

describe('shellQuoteArg', () => {
  it('wraps in single quotes and escapes embedded quotes', () => {
    expect(shellQuoteArg('HomeNet')).toBe("'HomeNet'");
    expect(shellQuoteArg("o'brien")).toBe("'o'\\''brien'");
    expect(shellQuoteArg('a b$(rm -rf /)`c`; d')).toBe("'a b$(rm -rf /)`c`; d'");
    expect(shellQuoteArg('')).toBe("''");
  });
});

describe('parseAgentStats', () => {
  it('parses a healthy payload', () => {
    const parsed = parseAgentStats('{"cpuPercent":23,"memTotalMb":3939.9,"memAvailableMb":3511.4,"memUsedMb":428.5,"loadAvg1":0.08,"uptimeSeconds":16194,"diskTotalGb":20.3,"diskUsedGb":1.8,"diskAvailableGb":18.3}');
    expect(parsed?.cpuPercent).toBe(23);
    expect(parsed?.uptimeSeconds).toBe(16194);
    expect(parsed?.diskUsedGb).toBeCloseTo(1.8);
  });

  it('clamps cpu percent', () => {
    const parsed = parseAgentStats('{"cpuPercent":140,"uptimeSeconds":10}');
    expect(parsed?.cpuPercent).toBe(100);
  });

  it('accepts missing optional fields', () => {
    const parsed = parseAgentStats('{"uptimeSeconds":42}');
    expect(parsed?.memTotalMb).toBeNull();
    expect(parsed?.uptimeSeconds).toBe(42);
  });

  it('rejects garbage and missing uptime', () => {
    expect(parseAgentStats('not json')).toBeNull();
    expect(parseAgentStats('{"cpuPercent":10}')).toBeNull();
  });
});

describe('formatUptime', () => {
  it('formats minutes, hours and days', () => {
    expect(formatUptime(7 * 60)).toBe('7m');
    expect(formatUptime(5 * 3600 + 22 * 60)).toBe('5h 22m');
    expect(formatUptime(3 * 86400 + 4 * 3600 + 9 * 60)).toBe('3d 4h');
  });
});

describe('parseWifiList', () => {
  it('parses networks and keeps signal bounds', () => {
    const parsed = parseWifiList('{"nmAvailable":true,"networks":[{"inUse":true,"ssid":"HomeNet","signal":140,"security":"WPA2"},{"inUse":false,"ssid":"Cafe","signal":40,"security":null}]}');
    expect(parsed).toHaveLength(2);
    expect(parsed[0].signal).toBe(100);
    expect(parsed[1].security).toBeNull();
  });

  it('skips hidden networks and malformed entries', () => {
    const parsed = parseWifiList('{"networks":[{"inUse":false,"ssid":"","signal":90,"security":null},{"inUse":false,"ssid":"OK","signal":10,"security":"WPA2"},"junk",42]}');
    expect(parsed.map((n) => n.ssid)).toEqual(['OK']);
  });

  it('returns [] on garbage', () => {
    expect(parseWifiList('nope')).toEqual([]);
    expect(parseWifiList('{}')).toEqual([]);
  });
});

describe('parseWifiStatus', () => {
  it('parses connected and disconnected states', () => {
    expect(parseWifiStatus('{"nmAvailable":true,"connected":true,"ssid":"HomeNet"}')?.ssid).toBe('HomeNet');
    expect(parseWifiStatus('{"nmAvailable":false,"connected":false,"ssid":null}')?.nmAvailable).toBe(false);
  });

  it('rejects garbage', () => {
    expect(parseWifiStatus('wifi broken')).toBeNull();
  });
});
