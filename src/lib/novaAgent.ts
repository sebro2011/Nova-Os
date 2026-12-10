/**
 * Shared client for the loopback-only NOVA OS agent.
 *
 * The NOVA OS image proxies a tiny local agent as same-origin `/__agent/`
 * (nginx → 127.0.0.1:8081). It supplies short, unprivileged shell commands and machine statistics — there is no such endpoint anywhere else, so every public
 * or offline deployment gets a failed fetch and must fall back gracefully.
 */

export interface AgentExecResult {
  stdout: string;
  stderr: string;
  code: number;
}

/** Returns true when the loopback agent answers /health with {ok: true}. */
export async function probeNovaAgent(signal?: AbortSignal): Promise<boolean> {
  try {
    const response = await fetch('/__agent/health', { signal, cache: 'no-store', headers: { 'X-Nova-Agent': '1' } });
    if (!response.ok) return false;
    const payload: unknown = await response.json();
    return typeof payload === 'object' && payload !== null && (payload as { ok?: unknown }).ok === true && (payload as { service?: unknown }).service === 'nova-agent' && (payload as { apiVersion?: unknown }).apiVersion === 2;
  } catch {
    return false;
  }
}

let sessionToken: string | null = null;
let connecting: Promise<string> | null = null;

async function agentRequest(path: string, body: unknown, token?: string): Promise<Response> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 20000);
  try {
    return await fetch(`/__agent/${path}`, {
      method: 'POST', cache: 'no-store', signal: controller.signal,
      headers: { 'Content-Type': 'application/json', 'X-Nova-Agent': '1', ...(token ? { Authorization: `Bearer ${token}` } : {}) },
      body: JSON.stringify(body),
    });
  } finally { clearTimeout(timer); }
}

async function getSession(): Promise<string> {
  if (sessionToken) return sessionToken;
  if (!connecting) connecting = (async () => {
    const response = await agentRequest('session', {});
    if (!response.ok) throw new Error(`Agent session returned HTTP ${response.status}`);
    const value: unknown = await response.json();
    if (!value || typeof value !== 'object' || !('token' in value) || typeof value.token !== 'string'
      || !/^[A-Za-z0-9_-]{43}$/.test(value.token)) throw new Error('Invalid agent session response. The image service may need an upgrade.');
    sessionToken = value.token;
    return sessionToken;
  })().finally(() => { connecting = null; });
  return connecting;
}

/** Runs once; an uncertain response never automatically repeats a command. */
export async function execOnAgent(command: string): Promise<AgentExecResult> {
  const response = await agentRequest('exec', { command }, await getSession());
  if (response.status === 401) sessionToken = null;
  if (!response.ok) {
    let message = `Local agent returned HTTP ${response.status}`;
    try {
      const value: unknown = await response.json();
      if (value && typeof value === 'object' && 'error' in value && typeof value.error === 'string') message = value.error;
    } catch { /* Keep the HTTP error on HTML/empty responses. */ }
    throw new Error(message);
  }
  const value: unknown = await response.json();
  if (!value || typeof value !== 'object') throw new Error('Invalid command result.');
  const result = value as Partial<AgentExecResult>;
  if (typeof result.stdout !== 'string' || typeof result.stderr !== 'string' || !Number.isInteger(result.code)) throw new Error('Invalid command result.');
  return result as AgentExecResult;
}

/**
 * Probes the agent with a short timeout (900 ms). Resolves false on any
 * failure; never rejects.
 */
export function probeNovaAgentWithTimeout(timeoutMs = 900): Promise<boolean> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  return probeNovaAgent(controller.signal).finally(() => clearTimeout(timer));
}
