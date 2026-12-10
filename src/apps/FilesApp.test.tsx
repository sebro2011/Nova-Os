import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi, beforeEach } from 'vitest';
import FilesApp from './FilesApp';
import type { FileNode } from '../types';

const disk = vi.hoisted(() => ({
  status: vi.fn(async () => ({ apiVersion: 1, roots: [{ id: 'documents', name: 'Documents', available: true }], limits: { textBytes: 2097152, uploadBytes: 26214400, listEntries: 500 } })),
  connect: vi.fn(async () => undefined), disconnect: vi.fn(async () => undefined),
  list: vi.fn(async () => ({ entries: [{ name: 'Real.txt', kind: 'file', size: 3, modifiedAt: 1 }], skipped: 0, truncated: false })),
  text: vi.fn(async () => ({ content: 'Real original', version: 'a'.repeat(64) })),
}));
vi.mock('../lib/diskFiles', async (original) => ({ ...await original<typeof import('../lib/diskFiles')>(), DiskFilesClient: class { constructor() { return disk; } } }));
beforeEach(() => { Object.values(disk).forEach((mock) => mock.mockClear()); });

const now = '2026-01-01T00:00:00.000Z';
const records: FileNode[] = [
  { id: 'root', parentId: null, name: 'NOVA', kind: 'folder', content: '', mimeType: '', createdAt: now, updatedAt: now, trashed: false },
  { id: 'home', parentId: 'root', name: 'Home', kind: 'folder', content: '', mimeType: '', createdAt: now, updatedAt: now, trashed: false },
  { id: 'file', parentId: 'home', name: 'Draft.txt', kind: 'file', content: 'Original', mimeType: 'text/plain', createdAt: now, updatedAt: now, trashed: false },
];

vi.mock('../lib/db', () => ({
  initializeDatabase: vi.fn(async () => undefined),
  getAllRecords: vi.fn(async () => records),
  putRecord: vi.fn(async () => undefined),
  putRecords: vi.fn(async () => undefined),
  deleteRecords: vi.fn(async () => undefined),
}));
vi.mock('../context/NotificationContext', () => ({ useNotifications: () => ({ notify: vi.fn() }) }));
vi.mock('../context/LaunchContext', () => ({ useLauncher: () => ({ consumeLaunchIntent: vi.fn() }) }));
vi.mock('../hooks/useMediaQuery', () => ({ usePhoneLayout: () => false }));

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

describe('Files editor recovery', () => {
  it('offers native personal files separately and guards returning to virtual storage', async () => {
    render(<FilesApp />);
    await screen.findByRole('button', { name: /File Draft.txt/ });
    expect(disk.status).not.toHaveBeenCalled();
    fireEvent.click(screen.getAllByRole('button', { name: /On this device/ })[0]);
    fireEvent.click(await screen.findByRole('button', { name: 'Allow access to personal folders' }));
    fireEvent.doubleClick(await screen.findByRole('button', { name: 'Disk file Real.txt' }));
    const editor = await screen.findByLabelText('Disk contents of Real.txt');
    await act(async () => { await Promise.resolve(); });
    fireEvent.change(editor, { target: { value: 'Unsaved real draft' } });
    vi.spyOn(window, 'confirm').mockReturnValue(false);
    fireEvent.click(screen.getAllByRole('button', { name: 'Home' })[0]);
    expect(editor).toHaveValue('Unsaved real draft');
    vi.mocked(window.confirm).mockReturnValue(true);
    fireEvent.click(screen.getAllByRole('button', { name: 'Home' })[0]);
    expect(await screen.findByRole('button', { name: /File Draft.txt/ })).toBeInTheDocument();
    expect(disk.disconnect).toHaveBeenCalled();
  });

  it('keeps the editor open when discarding unsaved changes is cancelled', async () => {
    render(<FilesApp />);
    await act(async () => { await Promise.resolve(); await Promise.resolve(); });
    fireEvent.doubleClick(screen.getByRole('button', { name: /File Draft.txt/ }));
    const editor = screen.getByLabelText('Contents of Draft.txt');
    fireEvent.change(editor, { target: { value: 'Unsaved edit' } });
    vi.spyOn(window, 'confirm').mockReturnValue(false);
    fireEvent.click(screen.getByRole('button', { name: 'Close editor' }));
    expect(screen.getByLabelText('Contents of Draft.txt')).toHaveValue('Unsaved edit');
    expect(window.confirm).toHaveBeenCalled();
  });
});
