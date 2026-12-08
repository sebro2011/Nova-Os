/**
 * Update state helpers for the Windows-Update-style system updater shipped
 * with the NOVA OS image (`/usr/local/sbin/nova-update`, invoked via the
 * loopback agent as `sudo nova-update`).
 */

export interface UpdateCheckResult {
  /** Version marker baked into the image (e.g. "nova-os-v1.0.8") or "unknown". */
  current: string;
  /** Latest GitHub release tag (e.g. "nova-os-v1.0.9"). */
  latest: string;
  /** True when the release ships nova-app-<tag>.tar.gz (+ .sha256). */
  bundleAvailable: boolean;
  /** True when the release also ships the detached openssl signature (.sig). */
  signatureAvailable?: boolean;
  /** SHA-256 of the DER bytes of the image-pinned verification public key. */
  signatureFingerprint?: string | null;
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
    if (typeof payload.current !== 'string' || typeof payload.latest !== 'string') return null;
    return {
      current: payload.current,
      latest: payload.latest,
      bundleAvailable: payload.bundleAvailable === true,
      signatureAvailable: payload.signatureAvailable === undefined ? undefined : payload.signatureAvailable === true,
      signatureFingerprint: typeof payload.signatureFingerprint === 'string' ? payload.signatureFingerprint : payload.signatureFingerprint === null ? null : undefined,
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
