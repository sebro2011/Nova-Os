import 'fake-indexeddb/auto';
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import HostFolderView from './HostFolderView';
import { NotificationProvider } from '../context/NotificationContext';

class FakeFileHandle {
  readonly kind = 'file' as const;
  written: string[] = [];
  constructor(public name: string, private content: string) {}
  async getFile() {
    // jsdom's Blob lacks arrayBuffer(); return a File-shaped object like the browser would.
    const bytes = new TextEncoder().encode(this.content);
    return {
      name: this.name,
      size: bytes.byteLength,
      type: 'text/plain',
      lastModified: 1700000000000,
      arrayBuffer: async () => bytes.buffer,
      text: async () => this.content,
    } as unknown as File;
  }
  async createWritable() {
    const chunks: string[] = [];
    this.written = chunks;
    return {
      write: async (data: string) => { chunks.push(typeof data === 'string' ? data : new TextDecoder().decode(data as unknown as ArrayBuffer)); },
      close: async () => { this.content = chunks.join(''); },
    };
  }
}

class FakeDirectoryHandle {
  readonly kind = 'directory' as const;
  removed: { name: string; recursive: boolean }[] = [];
  createdFiles: string[] = [];
  createdDirs: string[] = [];
  constructor(public name: string, private children: (FakeFileHandle | FakeDirectoryHandle)[]) {}
  async *values() {
    for (const child of this.children) yield child;
  }
  async getFileHandle(name: string, _options?: { create?: boolean }) {
    const existing = this.children.find((child): child is FakeFileHandle => child.kind === 'file' && child.name === name);
    if (existing) return existing;
    const created = new FakeFileHandle(name, '');
    this.children.push(created);
    this.createdFiles.push(name);
    return created;
  }
  async getDirectoryHandle(name: string, _options?: { create?: boolean }) {
    const existing = this.children.find((child): child is FakeDirectoryHandle => child.kind === 'directory' && child.name === name);
    if (existing) return existing;
    const created = new FakeDirectoryHandle(name, []);
    this.children.push(created);
    this.createdDirs.push(name);
    return created;
  }
  async removeEntry(name: string, options?: { recursive?: boolean }) {
    this.removed.push({ name, recursive: Boolean(options?.recursive) });
    this.children = this.children.filter((child) => child.name !== name);
  }
}

const renderHost = (onExit: () => void = () => {}) => render(<NotificationProvider><HostFolderView onExit={onExit} /></NotificationProvider>);

beforeEach(async () => {
  await new Promise<void>((resolve, reject) => {
    const request = indexedDB.deleteDatabase('nova-web-os');
    request.onsuccess = () => resolve();
    request.onerror = () => reject(request.error);
    request.onblocked = () => reject(new Error('blocked'));
  });
});

afterEach(() => {
  cleanup();
  delete (window as { showDirectoryPicker?: unknown }).showDirectoryPicker;
  vi.restoreAllMocks();
});

describe('HostFolderView', () => {
  it('explains the Chromium requirement when the API is missing', () => {
    renderHost();
    expect(screen.getByText('Host folders need a Chromium browser')).toBeInTheDocument();
  });

  it('lists, opens, edits and saves a real folder through the picker', async () => {
    const notes = new FakeFileHandle('notes.txt', 'hello disk');
    const photos = new FakeDirectoryHandle('Photos', []);
    const root = new FakeDirectoryHandle('Documents', [notes, photos]);
    const picker = vi.fn().mockResolvedValue(root);
    (window as { showDirectoryPicker?: unknown }).showDirectoryPicker = picker;

    renderHost();
    fireEvent.click(await screen.findByRole('button', { name: /Open folder/ }));

    // Listing: directories first, file with size
    expect(await screen.findByText('Photos')).toBeInTheDocument();
    expect(screen.getByText('notes.txt')).toBeInTheDocument();
    expect(picker).toHaveBeenCalledWith(expect.objectContaining({ mode: 'readwrite' }));

    // Open the text file in the editor
    const row = screen.getByRole('button', { name: /File notes\.txt/ });
    fireEvent.doubleClick(row);
    const textarea = await screen.findByLabelText('Contents of notes.txt');
    expect(textarea).toHaveValue('hello disk');

    // Edit + save writes back to the fake disk
    fireEvent.change(textarea, { target: { value: 'hello disk v2' } });
    fireEvent.click(screen.getByRole('button', { name: 'Save' }));
    await waitFor(() => expect(notes.written.join('')).toBe('hello disk v2'));
  });

  it('creates and deletes entries in the connected folder', async () => {
    const root = new FakeDirectoryHandle('Documents', [new FakeFileHandle('keep.txt', 'stay')]);
    (window as { showDirectoryPicker?: unknown }).showDirectoryPicker = vi.fn().mockResolvedValue(root);
    const confirmSpy = vi.spyOn(window, 'confirm').mockReturnValue(true);

    renderHost();
    fireEvent.click(await screen.findByRole('button', { name: /Open folder/ }));
    expect(await screen.findByText('keep.txt')).toBeInTheDocument();

    // Create a new text file through the dialog
    fireEvent.click(screen.getByRole('button', { name: 'New text file' }));
    const dialog = await screen.findByRole('dialog');
    fireEvent.change(within(dialog).getByLabelText('Item name'), { target: { value: 'fresh.md' } });
    fireEvent.click(within(dialog).getByRole('button', { name: 'Create' }));
    await waitFor(() => expect(root.createdFiles).toContain('fresh.md'));

    // Delete it again with confirmation
    const deleteButton = screen.getByRole('button', { name: 'Delete selected item' });
    fireEvent.click(screen.getByRole('button', { name: /File fresh\.md/ }));
    fireEvent.click(deleteButton);
    await waitFor(() => expect(root.removed).toEqual([{ name: 'fresh.md', recursive: false }]));
    expect(confirmSpy).toHaveBeenCalled();
  });

  it('exits to virtual files and guards unsaved edits', async () => {
    const notes = new FakeFileHandle('notes.txt', 'hello');
    const root = new FakeDirectoryHandle('Documents', [notes]);
    (window as { showDirectoryPicker?: unknown }).showDirectoryPicker = vi.fn().mockResolvedValue(root);
    const onExit = vi.fn();
    const confirmSpy = vi.spyOn(window, 'confirm').mockReturnValue(false);

    renderHost(onExit);
    fireEvent.click(await screen.findByRole('button', { name: /Open folder/ }));
    expect(await screen.findByText('notes.txt')).toBeInTheDocument();

    fireEvent.doubleClick(screen.getByRole('button', { name: /File notes\.txt/ }));
    const textarea = await screen.findByLabelText('Contents of notes.txt');
    fireEvent.change(textarea, { target: { value: 'dirty edits' } });

    // Unsaved changes -> confirm is consulted, exit blocked when declined
    fireEvent.click(screen.getByRole('button', { name: 'Back to NOVA virtual files' }));
    expect(confirmSpy).toHaveBeenCalled();
    expect(onExit).not.toHaveBeenCalled();

    // Confirming discard lets the user out
    confirmSpy.mockReturnValue(true);
    fireEvent.click(screen.getByRole('button', { name: 'Back to NOVA virtual files' }));
    expect(onExit).toHaveBeenCalledTimes(1);
  });
});
