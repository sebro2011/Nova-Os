/** Image-only scoped disk API. No shell commands or browser directory handles. */
export const diskRootIds = ['documents', 'downloads', 'desktop', 'pictures', 'music', 'videos'] as const;
export type DiskRootId = typeof diskRootIds[number];
export interface DiskRoot { id: DiskRootId; name: string; available: boolean }
export interface DiskStatus {
  apiVersion: 1;
  roots: DiskRoot[];
  limits: { textBytes: number; uploadBytes: number; listEntries: number };
}
export interface DiskEntry { name: string; kind: 'file' | 'folder' | 'blocked'; size: number | null; modifiedAt: number }
export interface DiskListing { entries: DiskEntry[]; truncated: boolean; skipped: number }
export interface DiskText { content: string; version: string }
export interface DiskTrashEntry { id: string; name: string; path: string[]; kind: 'file' | 'folder'; deletedAt: number }
export interface DiskTrash { entries: DiskTrashEntry[]; truncated: boolean; skipped: number }
export class DiskError extends Error {
  constructor(message: string, public readonly status = 0) { super(message); this.name = 'DiskError'; }
}
const object = (value: unknown): value is Record<string, unknown> => !!value && typeof value === 'object' && !Array.isArray(value);
const count = (value: unknown): value is number => typeof value === 'number' && Number.isFinite(value) && value >= 0;
const path = (value: unknown): value is string[] => Array.isArray(value) && value.every((part) => typeof part === 'string');

export function parseDiskStatus(value: unknown): DiskStatus {
  if (!object(value) || value.apiVersion !== 1 || !Array.isArray(value.roots) || !object(value.limits)
    || !['textBytes', 'uploadBytes', 'listEntries'].every((key) => count((value.limits as Record<string, unknown>)[key]))) throw new DiskError('This system does not provide the personal-folder service.');
  const roots = value.roots.map((root: unknown) => {
    if (!object(root) || !diskRootIds.includes(root.id as DiskRootId) || typeof root.name !== 'string' || typeof root.available !== 'boolean') throw new DiskError('Invalid personal-folder status.');
    return root as unknown as DiskRoot;
  });
  if (new Set(roots.map((root) => root.id)).size !== roots.length) throw new DiskError('Duplicate personal folders.');
  return { apiVersion: 1, roots, limits: value.limits as unknown as DiskStatus['limits'] };
}
function parseText(value: unknown): DiskText {
  if (!object(value) || typeof value.content !== 'string' || typeof value.version !== 'string' || !/^[a-f0-9]{64}$/.test(value.version)) throw new DiskError('Invalid disk text response.');
  return { content: value.content, version: value.version };
}
function listingBase(value: unknown): asserts value is Record<string, unknown> & { entries: unknown[]; truncated: boolean; skipped: number } {
  if (!object(value) || !Array.isArray(value.entries) || typeof value.truncated !== 'boolean' || !count(value.skipped)) throw new DiskError('Invalid personal-folder listing.');
}
export function parseDiskListing(value: unknown): DiskListing {
  listingBase(value);
  const entries = value.entries.map((entry: unknown) => {
    if (!object(entry) || typeof entry.name !== 'string' || (typeof entry.kind !== 'string' || !['file', 'folder', 'blocked'].includes(entry.kind))
      || !(entry.size === null || count(entry.size)) || typeof entry.modifiedAt !== 'number' || !Number.isFinite(entry.modifiedAt)) throw new DiskError('Invalid disk file entry.');
    return entry as unknown as DiskEntry;
  });
  return { entries, truncated: value.truncated, skipped: value.skipped };
}
function parseTrash(value: unknown): DiskTrash {
  listingBase(value);
  const entries = value.entries.map((entry: unknown) => {
    if (!object(entry) || typeof entry.id !== 'string' || !/^[a-f0-9]{32}$/.test(entry.id) || typeof entry.name !== 'string'
      || !path(entry.path) || (typeof entry.kind !== 'string' || !['file', 'folder'].includes(entry.kind)) || !count(entry.deletedAt)) throw new DiskError('Invalid disk Trash entry.');
    return entry as unknown as DiskTrashEntry;
  });
  return { entries, truncated: value.truncated, skipped: value.skipped };
}

export class DiskFilesClient {
  private token: string | null = null;
  private async request(endpoint: string, init: RequestInit = {}, authorize = true, binary = false): Promise<unknown> {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 35_000);
    try {
      const headers = new Headers(init.headers);
      headers.set('X-Nova-Files', '1');
      if (authorize && this.token) headers.set('Authorization', this.token);
      const response = await fetch(`/__files/${endpoint}`, { ...init, headers, cache: 'no-store', signal: controller.signal });
      if (response.ok && binary) return await response.blob();
      let data: unknown;
      try { data = await response.json(); }
      catch (cause) { throw Object.assign(new DiskError('Personal folders require the updated NOVA Ubuntu image and its local file service.'), { cause }); }
      if (!response.ok) throw new DiskError(object(data) && typeof data.error === 'string' ? data.error : 'Disk operation failed. Refresh before retrying.', response.status);
      return data;
    } finally { clearTimeout(timer); }
  }
  private async post(endpoint: string, data: unknown, authorize = true): Promise<unknown> {
    return this.request(endpoint, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(data) }, authorize);
  }
  private query(root: DiskRootId, parts: string[]): string { return new URLSearchParams({ root, path: JSON.stringify(parts) }).toString(); }
  async status(): Promise<DiskStatus> { return parseDiskStatus(await this.request('status', {}, false)); }
  async connect(): Promise<void> {
    if (this.token) await this.disconnect().catch(() => undefined);
    const data = await this.post('connect', {}, false);
    if (!object(data) || typeof data.token !== 'string' || !/^Bearer [A-Za-z0-9_-]{40,64}$/.test(data.token)) throw new DiskError('Invalid disk access session.');
    this.token = data.token;
  }
  async disconnect(): Promise<void> {
    if (!this.token) return;
    try { await this.post('disconnect', {}); }
    finally { this.token = null; }
  }
  async list(root: DiskRootId, parts: string[]): Promise<DiskListing> { return parseDiskListing(await this.request(`list?${this.query(root, parts)}`)); }
  async text(root: DiskRootId, parts: string[]): Promise<DiskText> { return parseText(await this.request(`text?${this.query(root, parts)}`)); }
  async trashList(root: DiskRootId): Promise<DiskTrash> { return parseTrash(await this.request(`trash?${this.query(root, [])}`)); }
  private async action(action: string, root: DiskRootId, parts: string[], payload: unknown): Promise<unknown> {
    return this.post('actions', { action, root, path: parts, payload });
  }
  private ok(value: unknown): void { if (!object(value) || value.ok !== true) throw new DiskError('The disk service did not confirm the operation. Refresh before retrying.'); }
  async create(root: DiskRootId, parts: string[], name: string, kind: 'file' | 'folder'): Promise<void> { this.ok(await this.action('create', root, parts, { name, kind })); }
  async rename(root: DiskRootId, parts: string[], name: string): Promise<void> { this.ok(await this.action('rename', root, parts, { name })); }
  async trash(root: DiskRootId, parts: string[]): Promise<void> { this.ok(await this.action('trash', root, parts, {})); }
  async restore(root: DiskRootId, id: string): Promise<void> { this.ok(await this.action('restore', root, [], { id })); }
  async save(root: DiskRootId, parts: string[], content: string, version: string): Promise<DiskText> { return parseText(await this.action('save', root, parts, { content, version })); }
  async upload(root: DiskRootId, parts: string[], file: File): Promise<void> {
    if (file.size > 25 * 1024 * 1024) throw new DiskError('Uploads are limited to 25 MiB.');
    this.ok(await this.request(`upload?${this.query(root, parts)}&${new URLSearchParams({ name: file.name })}`, { method: 'POST', headers: { 'Content-Type': 'application/octet-stream' }, body: file }));
  }
  async download(root: DiskRootId, parts: string[]): Promise<Blob> {
    return await this.request(`download?${this.query(root, parts)}`, {}, true, true) as Blob;
  }
}

/** Only ever creates an attachment; disk HTML/SVG/PDF is not embedded as NOVA origin. */
export function downloadDiskBlob(blob: Blob, name: string): void {
  const url = URL.createObjectURL(new Blob([blob], { type: 'application/octet-stream' }));
  const link = document.createElement('a');
  link.href = url; link.download = name; link.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}
