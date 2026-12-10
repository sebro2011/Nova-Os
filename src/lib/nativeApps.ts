/** Typed API for the session-owned Flatpak bridge. Never uses the shell agent. */
export type NativeAction = 'install' | 'remove' | 'launch' | 'check-updates' | 'update' | 'update-all';
export type NativeUpdateMode = 'off' | 'check' | 'update';
export interface NativeUpdatePolicy {
  mode: NativeUpdateMode;
  intervalHours: 24;
  lastAttemptAt: number | null;
  error: string | null;
}
export interface NativeUpdates {
  checkedAt: number | null;
  refs: { appId: string; ref: string }[];
  stale: boolean;
  error: string | null;
}
export interface NativeApp {
  id: string;
  name: string;
  description: string;
  category: string;
  installed: boolean;
  managed: boolean;
  version: string | null;
}
export interface NativeJob {
  id: string;
  action: NativeAction;
  appId: string;
  state: 'queued' | 'running' | 'succeeded' | 'failed';
  output: string;
  error: string | null;
  source?: 'manual' | 'automatic';
}
export interface NativeStatus {
  apiVersion: 1;
  available: boolean;
  apps: NativeApp[];
  job: NativeJob | null;
  error?: string;
  capabilities?: string[];
  updates?: NativeUpdates;
  updatePolicy?: NativeUpdatePolicy;
}

const record = (value: unknown): value is Record<string, unknown> => typeof value === 'object' && value !== null && !Array.isArray(value);
const action = (value: unknown): value is NativeAction => typeof value === 'string' && ['install', 'remove', 'launch', 'check-updates', 'update', 'update-all'].includes(value);
const optionalText = (value: unknown): value is string | null => value === null || typeof value === 'string';

export function parseNativeJob(value: unknown): NativeJob {
  if (!record(value) || typeof value.id !== 'string' || !action(value.action) || typeof value.appId !== 'string'
    || typeof value.state !== 'string' || !['queued', 'running', 'succeeded', 'failed'].includes(value.state)
    || !(value.source === undefined || value.source === 'manual' || value.source === 'automatic')
    || typeof value.output !== 'string' || !optionalText(value.error)) throw new Error('Invalid Linux app operation response.');
  return value as unknown as NativeJob;
}

const timestamp = (value: unknown): value is number | null => value === null || (typeof value === 'number' && Number.isFinite(value) && value >= 0 && value < 1e12);

export function parseNativeUpdatePolicy(value: unknown): NativeUpdatePolicy {
  if (!record(value) || typeof value.mode !== 'string' || !['off', 'check', 'update'].includes(value.mode) || value.intervalHours !== 24
    || !timestamp(value.lastAttemptAt) || !optionalText(value.error)) throw new Error('Invalid Linux app update preference.');
  return value as unknown as NativeUpdatePolicy;
}

function parseNativeUpdates(value: unknown): NativeUpdates {
  if (!record(value) || !timestamp(value.checkedAt) || typeof value.stale !== 'boolean' || !optionalText(value.error)
    || !Array.isArray(value.refs)) throw new Error('Invalid Linux app update status.');
  const refs = value.refs.map((entry: unknown) => {
    if (!record(entry) || typeof entry.appId !== 'string' || typeof entry.ref !== 'string'
      || !entry.ref.startsWith(`app/${entry.appId}/`)) throw new Error('Invalid Linux app update ref.');
    return { appId: entry.appId, ref: entry.ref };
  });
  if (new Set(refs.map((entry) => entry.ref)).size !== refs.length) throw new Error('Duplicate Linux app update refs.');
  return { checkedAt: value.checkedAt, stale: value.stale, error: value.error, refs };
}

export function parseNativeStatus(value: unknown): NativeStatus {
  if (!record(value) || value.apiVersion !== 1 || typeof value.available !== 'boolean' || !Array.isArray(value.apps)
    || !(value.error === undefined || typeof value.error === 'string')) throw new Error('Linux app integration is not available on this system.');
  const apps = value.apps.map((app: unknown): NativeApp => {
    if (!record(app) || !['id', 'name', 'description', 'category'].every((key) => typeof app[key] === 'string')
      || typeof app.installed !== 'boolean' || typeof app.managed !== 'boolean' || !optionalText(app.version)) throw new Error('Invalid Linux app catalog.');
    return app as unknown as NativeApp;
  });
  if (new Set(apps.map((app) => app.id)).size !== apps.length) throw new Error('Duplicate Linux app catalog entries.');
  if (!(value.capabilities === undefined || (Array.isArray(value.capabilities) && value.capabilities.every((entry) => typeof entry === 'string')))) throw new Error('Invalid Linux app service capabilities.');
  const capabilities = value.capabilities as string[] | undefined;
  const updates = capabilities?.includes('flatpak-updates-v1') ? parseNativeUpdates(value.updates) : undefined;
  const updatePolicy = capabilities?.includes('flatpak-updates-v1') ? parseNativeUpdatePolicy(value.updatePolicy) : undefined;
  if (updates?.refs.some((entry) => !apps.some((app) => app.id === entry.appId))) throw new Error('Unknown Linux app update ref.');
  return { apiVersion: 1, available: value.available, apps, job: value.job === null ? null : parseNativeJob(value.job), error: value.error, capabilities, updates, updatePolicy };
}

async function request(path: string, init: RequestInit = {}): Promise<unknown> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 10_000);
  try {
    const response = await fetch(`/__native/${path}`, { ...init, cache: 'no-store', signal: controller.signal });
    const data: unknown = await response.json();
    if (!response.ok) throw new Error(record(data) && typeof data.error === 'string' ? data.error : `Linux app service returned HTTP ${response.status}.`);
    return data;
  } catch (error) {
    if (error instanceof SyntaxError || (error instanceof DOMException && error.name === 'AbortError')) {
      throw Object.assign(new Error('Linux app service is unavailable or timed out. Refresh status before retrying an operation.'), { cause: error });
    }
    throw error;
  } finally {
    clearTimeout(timer);
  }
}

export async function fetchNativeStatus(): Promise<NativeStatus> {
  return parseNativeStatus(await request('status'));
}

export async function requestNativeAction(operation: NativeAction, appId: string): Promise<NativeJob> {
  const payload = await request('actions', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'X-Nova-Native': '1' },
    body: JSON.stringify({ action: operation, appId }),
  });
  if (!record(payload)) throw new Error('Invalid Linux app operation response.');
  return parseNativeJob(payload.job);
}

export const nativeJobBusy = (job: NativeJob | null): boolean => job?.state === 'queued' || job?.state === 'running';

/** Persist to the desktop user's config, never browser-local preferences. */
export async function setNativeUpdatePolicy(mode: NativeUpdateMode): Promise<NativeUpdatePolicy> {
  const payload = await request('update-policy', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'X-Nova-Native': '1' },
    body: JSON.stringify({ mode }),
  });
  if (!record(payload)) throw new Error('Invalid Linux app update preference response.');
  return parseNativeUpdatePolicy(payload.updatePolicy);
}
