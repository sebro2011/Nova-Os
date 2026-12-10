/**
 * Update state helpers for the Windows-Update-style system updater shipped
 * with the NOVA OS image through the dedicated /__update/ job service.
 */

export interface UpdateCheckResult {
  /** Version marker baked into the image (e.g. "nova-os-v1.0.8") or "unknown". */
  current: string;
  /** Latest GitHub release tag (e.g. "nova-os-v1.0.9"). */
  latest: string;
  /** True when the release ships nova-app-<tag>.tar.gz (+ checksum, signed manifest and signature). */
  bundleAvailable: boolean;
  signatureVerified: boolean;
  /** True when a newer release with an app bundle exists. */
  updateAvailable: boolean;
}

/**
 * Parses the single JSON line printed by `nova-update --check`.
 * Returns null when the output is not a well-formed check result.
 */
export function parseUpdateCheck(raw: string): UpdateCheckResult | null {
  const line = raw.trim().split('\n')[0] ?? '';
  if (!line) return null;
  try {
    const payload = JSON.parse(line) as Partial<UpdateCheckResult>;
    if (!payload || typeof payload !== 'object') return null;
    if (typeof payload.signatureVerified !== 'boolean') return null;
    if (payload.bundleAvailable && !payload.signatureVerified) return null;
    if (payload.updateAvailable && !payload.bundleAvailable) return null;
    if (typeof payload.bundleAvailable !== 'boolean' || typeof payload.updateAvailable !== 'boolean') return null;
    if (typeof payload.current !== 'string' || typeof payload.latest !== 'string') return null;
    return {
      current: payload.current,
      latest: payload.latest,
      bundleAvailable: payload.bundleAvailable === true,
      signatureVerified: payload.signatureVerified,
      updateAvailable: payload.updateAvailable === true,
    };
  } catch {
    return null;
  }
}

export interface UpdateApplyResult {
  ok: boolean;
  version?: string;
  alreadyUpToDate?: boolean;
  error?: string;
}

/** Parses the single JSON line printed by `nova-update --apply`. */
export function parseUpdateApply(raw: string): UpdateApplyResult | null {
  const line = raw.trim().split('\n')[0] ?? '';
  if (!line) return null;
  try {
    const payload = JSON.parse(line) as Partial<UpdateApplyResult> & { error?: unknown };
    if (!payload || typeof payload !== 'object') return null;
    if (typeof payload.error === 'string') return { ok: false, error: payload.error };
    if (payload.ok === true) {
      return {
        ok: true,
        version: typeof payload.version === 'string' ? payload.version : undefined,
        alreadyUpToDate: payload.alreadyUpToDate === true,
      };
    }
    return null;
  } catch {
    return null;
  }
}

export interface UpdateServiceStatus {
  service: 'nova-update';
  apiVersion: 2;
  job: null | {
    id: number;
    action: 'check' | 'apply';
    state: 'running' | 'succeeded' | 'failed';
    result: unknown;
    error: string | null;
  };
}

export class UpdateHttpError extends Error {}

export async function updateRequest(action?: 'check' | 'apply', expected?: string): Promise<UpdateServiceStatus> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 10000);
  try {
    const response = await fetch(`/__update/${action ? 'actions' : 'status'}`, {
      method: action ? 'POST' : 'GET', cache: 'no-store', signal: controller.signal,
      headers: { 'X-Nova-Update': '1', ...(action ? { 'Content-Type': 'application/json' } : {}) },
      ...(action ? { body: JSON.stringify({ action, ...(expected ? { expected } : {}) }) } : {}),
    });
    let raw: unknown;
    try { raw = await response.json(); }
    catch { throw new Error('The NOVA update service is unavailable. On an older image, a website update alone cannot install it.'); }
    if (!response.ok) throw new UpdateHttpError(raw && typeof raw === 'object' && 'error' in raw && typeof raw.error === 'string' ? raw.error : `Update service returned HTTP ${response.status}`);
    const value = raw as UpdateServiceStatus | null;
    if (!value || value.service !== 'nova-update' || value.apiVersion !== 2
      || !(value.job === null || (typeof value.job === 'object' && Number.isSafeInteger(value.job.id)
        && ['check', 'apply'].includes(value.job.action) && ['running', 'succeeded', 'failed'].includes(value.job.state)
        && (value.job.error === null || typeof value.job.error === 'string')))) throw new Error('Invalid update service response.');
    return value;
  } finally { clearTimeout(timer); }
}
