/**
 * Shared client for the loopback-only NOVA OS agent.
 *
 * The NOVA OS image proxies a tiny local agent as same-origin `/__agent/`
 * (nginx → 127.0.0.1:8081). It is the only way the web app can touch the
 * machine itself — there is no such endpoint anywhere else, so every public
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
    const response = await fetch('/__agent/health', { signal, cache: 'no-store' });
    if (!response.ok) return false;
    const payload: unknown = await response.json();
    return typeof payload === 'object' && payload !== null && (payload as { ok?: unknown }).ok === true;
  } catch {
    return false;
  }
}

/** Runs a command through the agent and returns its captured result. */
export async function execOnAgent(command: string): Promise<AgentExecResult> {
  const response = await fetch('/__agent/exec', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ command }),
  });
  if (!response.ok) throw new Error(`local agent returned HTTP ${response.status}`);
  const payload: unknown = await response.json();
  const result = payload as Partial<AgentExecResult>;
  return {
    stdout: typeof result.stdout === 'string' ? result.stdout : '',
    stderr: typeof result.stderr === 'string' ? result.stderr : '',
    code: typeof result.code === 'number' ? result.code : -1,
  };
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
