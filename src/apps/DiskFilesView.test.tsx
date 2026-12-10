import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import DiskFilesView from './DiskFilesView';
import type { DiskStatus } from '../lib/diskFiles';

const api = vi.hoisted(() => ({ status: vi.fn(), connect: vi.fn(), disconnect: vi.fn(), list: vi.fn(), text: vi.fn(), save: vi.fn(), create: vi.fn(), rename: vi.fn(), trash: vi.fn(), restore: vi.fn(), trashList: vi.fn(), download: vi.fn(), upload: vi.fn() }));
vi.mock('../lib/diskFiles', async (original) => ({ ...await original<typeof import('../lib/diskFiles')>(), DiskFilesClient: class { constructor() { return api; } } }));
vi.mock('../hooks/useMediaQuery', () => ({ usePhoneLayout: () => false }));
const status: DiskStatus = { apiVersion: 1, roots: [{ id: 'documents', name: 'Documents', available: true }, { id: 'downloads', name: 'Downloads', available: true }], limits: { textBytes: 2097152, uploadBytes: 26214400, listEntries: 500 } };
const listing = { entries: [{ name: 'Draft.txt', kind: 'file', size: 8, modifiedAt: 1 }, { name: 'Work', kind: 'folder', size: null, modifiedAt: 1 }, { name: 'Link.txt', kind: 'blocked', size: null, modifiedAt: 1 }], skipped: 0, truncated: false };

beforeEach(() => {
  Object.values(api).forEach((mock) => mock.mockReset());
  api.status.mockResolvedValue(status); api.connect.mockResolvedValue(undefined); api.disconnect.mockResolvedValue(undefined);
  api.list.mockResolvedValue(listing); api.text.mockResolvedValue({ content: 'Original', version: 'a'.repeat(64) });
  api.save.mockResolvedValue({ content: 'New draft', version: 'b'.repeat(64) });
  api.create.mockResolvedValue(undefined); api.rename.mockResolvedValue(undefined); api.trash.mockResolvedValue(undefined); api.restore.mockResolvedValue(undefined);
  api.trashList.mockResolvedValue({ entries: [{ id: 'one', name: 'Deleted.txt', path: ['Deleted.txt'], deletedAt: 1, kind: 'file' }], skipped: 0, truncated: false });
});
afterEach(() => { cleanup(); vi.restoreAllMocks(); });
async function connected() {
  render(<DiskFilesView onExit={vi.fn()} />);
  fireEvent.click(await screen.findByRole('button', { name: 'Allow access to personal folders' }));
  await screen.findByRole('button', { name: 'Disk file Draft.txt' });
  await waitFor(() => expect(screen.getByRole('button', { name: 'Refresh disk listing' })).toBeEnabled());
}

describe('Real personal Files view', () => {
  it('does not list or connect until the user explicitly allows access', async () => {
    render(<DiskFilesView onExit={vi.fn()} />);
    expect(await screen.findByRole('button', { name: 'Allow access to personal folders' })).toBeInTheDocument();
    expect(api.list).not.toHaveBeenCalled(); expect(api.connect).not.toHaveBeenCalled();
  });

  it('shows a web-only fallback without pretending local files are available', async () => {
    api.status.mockRejectedValue(new Error('Personal folders need the image'));
    render(<DiskFilesView onExit={vi.fn()} />);
    expect(await screen.findByRole('alert')).toHaveTextContent('need the image');
    expect(screen.getByRole('button', { name: 'Retry file service' })).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Allow access to personal folders' })).not.toBeInTheDocument();
  });

  it('browses real folders and never opens blocked links', async () => {
    await connected();
    fireEvent.doubleClick(screen.getByRole('button', { name: 'Disk blocked Link.txt' }));
    expect(api.text).not.toHaveBeenCalled();
    fireEvent.doubleClick(screen.getByRole('button', { name: 'Disk folder Work' }));
    await waitFor(() => expect(api.list).toHaveBeenLastCalledWith('documents', ['Work']));
  });

  it('keeps a draft on external-edit conflicts and supports explicit reload', async () => {
    await connected();
    fireEvent.doubleClick(screen.getByRole('button', { name: 'Disk file Draft.txt' }));
    const editor = await screen.findByLabelText('Disk contents of Draft.txt');
    await waitFor(() => expect(editor).toBeEnabled());
    fireEvent.change(editor, { target: { value: 'My unsaved draft' } });
    api.save.mockRejectedValue(new Error('The file changed on disk. Your draft is kept.'));
    fireEvent.click(screen.getByRole('button', { name: 'Save to disk' }));
    expect(await screen.findByRole('alert')).toHaveTextContent('file changed on disk');
    expect(editor).toHaveValue('My unsaved draft');
    expect(api.save).toHaveBeenCalledWith('documents', ['Draft.txt'], 'My unsaved draft', 'a'.repeat(64));
    vi.spyOn(window, 'confirm').mockReturnValue(false);
    fireEvent.click(screen.getByRole('button', { name: 'Reload disk version' }));
    expect(api.text).toHaveBeenCalledTimes(1);
    expect(editor).toHaveValue('My unsaved draft');
  });

  it('saves with the original version and displays disk acknowledgement', async () => {
    await connected();
    fireEvent.doubleClick(screen.getByRole('button', { name: 'Disk file Draft.txt' }));
    const editor = await screen.findByLabelText('Disk contents of Draft.txt');
    await waitFor(() => expect(editor).toBeEnabled());
    fireEvent.change(editor, { target: { value: 'New draft' } });
    fireEvent.click(screen.getByRole('button', { name: 'Save to disk' }));
    expect(await screen.findByText('Text saved to disk.')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Save to disk' })).toBeDisabled();
  });

  it('guards navigation and window close against unsaved changes', async () => {
    await connected();
    fireEvent.doubleClick(screen.getByRole('button', { name: 'Disk file Draft.txt' }));
    const editor = await screen.findByLabelText('Disk contents of Draft.txt');
    await waitFor(() => expect(editor).toBeEnabled());
    fireEvent.change(editor, { target: { value: 'Unsaved' } });
    vi.spyOn(window, 'confirm').mockReturnValue(false);
    fireEvent.click(screen.getByRole('button', { name: 'Downloads' }));
    expect(api.list).toHaveBeenCalledTimes(1);
    const close = new CustomEvent('nova:before-close-window', { detail: { appId: 'files' }, cancelable: true });
    act(() => { window.dispatchEvent(close); });
    expect(close.defaultPrevented).toBe(true);
    expect(editor).toHaveValue('Unsaved');
  });

  it('creates and renames without overwriting or claiming success on failure', async () => {
    await connected();
    fireEvent.click(screen.getByRole('button', { name: 'New folder on disk' }));
    fireEvent.change(screen.getByLabelText('Disk item name'), { target: { value: 'Work' } });
    api.create.mockRejectedValue(new Error('Already exists. Nothing was overwritten.'));
    fireEvent.click(screen.getByRole('button', { name: 'Apply to disk' }));
    expect(await screen.findByRole('alert')).toHaveTextContent('Nothing was overwritten');
    expect(screen.getByRole('dialog')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Cancel' }));
    fireEvent.click(screen.getByRole('button', { name: 'Disk file Draft.txt' }));
    fireEvent.click(screen.getByRole('button', { name: 'Rename disk item' }));
    fireEvent.change(screen.getByLabelText('Disk item name'), { target: { value: 'Renamed.txt' } });
    fireEvent.click(screen.getByRole('button', { name: 'Apply to disk' }));
    await waitFor(() => expect(api.rename).toHaveBeenCalledWith('documents', ['Draft.txt'], 'Renamed.txt'));
  });

  it('confirms moving real items to Trash and restores without a permanent-delete control', async () => {
    await connected();
    vi.spyOn(window, 'confirm').mockReturnValue(false);
    fireEvent.click(screen.getByRole('button', { name: 'Disk file Draft.txt' }));
    fireEvent.click(screen.getByRole('button', { name: 'Move disk item to Trash' }));
    expect(api.trash).not.toHaveBeenCalled();
    vi.mocked(window.confirm).mockReturnValue(true);
    fireEvent.click(screen.getByRole('button', { name: 'Move disk item to Trash' }));
    await waitFor(() => expect(api.trash).toHaveBeenCalledWith('documents', ['Draft.txt']));
    await waitFor(() => expect(screen.getByRole('button', { name: 'NOVA Disk Trash' })).toBeEnabled());
    fireEvent.click(screen.getByRole('button', { name: 'NOVA Disk Trash' }));
    fireEvent.click(await screen.findByRole('button', { name: /Deleted.txt Original/ }));
    fireEvent.click(screen.getByRole('button', { name: 'Restore disk item' }));
    await waitFor(() => expect(api.restore).toHaveBeenCalledWith('documents', 'one'));
    expect(screen.queryByRole('button', { name: /permanently/i })).not.toBeInTheDocument();
  });

  it('revokes access when the view closes', async () => {
    const view = render(<DiskFilesView onExit={vi.fn()} />);
    await screen.findByRole('button', { name: 'Allow access to personal folders' });
    view.unmount();
    expect(api.disconnect).toHaveBeenCalled();
  });
});
