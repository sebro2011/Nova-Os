import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import LinuxAppsPanel from './LinuxAppsPanel';
import type { NativeJob, NativeStatus } from '../lib/nativeApps';

const api = vi.hoisted(() => ({ fetchNativeStatus: vi.fn(), requestNativeAction: vi.fn() }));
vi.mock('../lib/nativeApps', async (original) => ({ ...await original<typeof import('../lib/nativeApps')>(), ...api }));
const app = { id: 'org.videolan.VLC', name: 'VLC', description: 'Native media player', category: 'Media', installed: false, managed: true, version: null };
const job: NativeJob = { id: 'one', action: 'install', appId: app.id, state: 'running', output: 'Downloading runtime', error: null };
const available: NativeStatus = { apiVersion: 1, available: true, apps: [app], job: null };

beforeEach(() => {
  api.fetchNativeStatus.mockReset().mockResolvedValue(available);
  api.requestNativeAction.mockReset().mockResolvedValue(job);
});
afterEach(() => { cleanup(); vi.useRealTimers(); });

describe('Linux apps panel', () => {
  it('explains the web-only fallback and offers no install controls', async () => {
    api.fetchNativeStatus.mockRejectedValue(new Error('No local session'));
    render(<LinuxAppsPanel />);
    expect(await screen.findByText('NOVA OS desktop session required')).toBeInTheDocument();
    expect(screen.getByText(/browser-only version cannot install/)).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Install VLC' })).not.toBeInTheDocument();
    expect(api.requestNativeAction).not.toHaveBeenCalled();
  });

  it('requires confirmation and never auto-opens an install', async () => {
    render(<LinuxAppsPanel />);
    fireEvent.click(await screen.findByRole('button', { name: 'Install VLC' }));
    expect(api.requestNativeAction).not.toHaveBeenCalled();
    expect(screen.getByText(/will not be opened automatically/)).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Confirm install' }));
    await waitFor(() => expect(api.requestNativeAction).toHaveBeenCalledWith('install', app.id));
    expect(api.requestNativeAction).toHaveBeenCalledTimes(1);
  });

  it('cancels without mutating the system', async () => {
    render(<LinuxAppsPanel />);
    fireEvent.click(await screen.findByRole('button', { name: 'Install VLC' }));
    fireEvent.click(screen.getByRole('button', { name: 'Cancel' }));
    expect(screen.queryByRole('region', { name: 'Confirm Linux app change' })).not.toBeInTheDocument();
    expect(api.requestNativeAction).not.toHaveBeenCalled();
  });

  it('opens installed apps and confirms data-preserving removal', async () => {
    api.fetchNativeStatus.mockResolvedValue({ ...available, apps: [{ ...app, installed: true, version: '3.0.21' }] });
    render(<LinuxAppsPanel />);
    fireEvent.click(await screen.findByRole('button', { name: 'Open VLC' }));
    await waitFor(() => expect(api.requestNativeAction).toHaveBeenCalledWith('launch', app.id));
    await waitFor(() => expect(screen.getByRole('button', { name: 'Remove VLC' })).toBeEnabled());
    fireEvent.click(screen.getByRole('button', { name: 'Remove VLC' }));
    expect(screen.getByText(/Its saved data is kept/)).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Confirm remove' }));
    await waitFor(() => expect(api.requestNativeAction).toHaveBeenCalledWith('remove', app.id));
  });

  it('reconnects to running jobs and disables conflicting actions', async () => {
    api.fetchNativeStatus.mockResolvedValue({ ...available, job });
    render(<LinuxAppsPanel />);
    expect(await screen.findByText(/Install · VLC · running/)).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Install VLC' })).toBeDisabled();
    expect(screen.getByText(/Downloading runtime/)).toBeInTheDocument();
  });

  it('polls until success and updates actual installed state', async () => {
    vi.useFakeTimers();
    api.fetchNativeStatus.mockResolvedValueOnce({ ...available, job }).mockResolvedValue({ ...available, apps: [{ ...app, installed: true, version: '3.0.21' }], job: { ...job, state: 'succeeded' } });
    render(<LinuxAppsPanel />);
    await act(async () => { await Promise.resolve(); });
    expect(screen.getByRole('button', { name: 'Install VLC' })).toBeDisabled();
    await act(async () => { await vi.advanceTimersByTimeAsync(3000); });
    expect(screen.getByRole('button', { name: 'Open VLC' })).toBeEnabled();
    expect(screen.getByText('Installed · 3.0.21')).toBeInTheDocument();
  });

  it('displays operation failures and supports filtered catalogs', async () => {
    api.fetchNativeStatus.mockResolvedValue({ ...available, job: { ...job, state: 'failed', error: 'Not enough disk space' } });
    const { rerender } = render(<LinuxAppsPanel query="missing" />);
    expect(await screen.findByRole('alert')).toHaveTextContent('Not enough disk space');
    expect(screen.getByText('No Linux apps match this search.')).toBeInTheDocument();
    rerender(<LinuxAppsPanel query="vlc" />);
    expect(screen.getByRole('button', { name: 'Install VLC' })).toBeInTheDocument();
  });

  it('shows rejected actions even after a successful status refresh', async () => {
    api.requestNativeAction.mockRejectedValue(new Error('Another operation is running'));
    render(<LinuxAppsPanel />);
    fireEvent.click(await screen.findByRole('button', { name: 'Install VLC' }));
    fireEvent.click(screen.getByRole('button', { name: 'Confirm install' }));
    expect(await screen.findByRole('alert')).toHaveTextContent('Another operation is running');
    await waitFor(() => expect(api.fetchNativeStatus).toHaveBeenCalledTimes(2));
    expect(screen.getByRole('alert')).toHaveTextContent('Another operation is running');
  });

  it('does not manage apps installed from another remote', async () => {
    api.fetchNativeStatus.mockResolvedValue({ ...available, apps: [{ ...app, installed: true, managed: false }] });
    render(<LinuxAppsPanel />);
    expect(await screen.findByRole('button', { name: 'Open VLC' })).toBeDisabled();
    expect(screen.getByRole('button', { name: 'Remove VLC' })).toBeDisabled();
  });

  it('stops polling after the panel closes', async () => {
    vi.useFakeTimers();
    const { unmount } = render(<LinuxAppsPanel />);
    await act(async () => { await Promise.resolve(); });
    expect(api.fetchNativeStatus).toHaveBeenCalledTimes(1);
    unmount();
    await act(async () => { await vi.advanceTimersByTimeAsync(6000); });
    expect(api.fetchNativeStatus).toHaveBeenCalledTimes(1);
  });
});
