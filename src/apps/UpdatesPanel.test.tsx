import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import UpdatesPanel from './UpdatesPanel';
import { UpdateHttpError } from '../lib/updates';
const mocks = vi.hoisted(() => ({ request: vi.fn(), notify: vi.fn() }));
vi.mock('../lib/updates', async (original) => ({ ...await original<typeof import('../lib/updates')>(), updateRequest: mocks.request }));
vi.mock('../context/NotificationContext', () => ({ useNotifications: () => ({ notify: mocks.notify }) }));
const idle = { service: 'nova-update', apiVersion: 2, job: null };
const checked = { ...idle, job: { id: 1, action: 'check', state: 'succeeded', error: null, result: { current: 'v1', latest: 'v2', signatureVerified: true, bundleAvailable: true, updateAvailable: true } } };
const running = { ...idle, job: { id: 2, action: 'apply', state: 'running', error: null, result: null } };
beforeEach(() => { mocks.request.mockReset(); mocks.notify.mockReset(); });
afterEach(() => cleanup());

describe('NOVA interface update manager', () => {
  it('distinguishes an unavailable service and offers retry without running shell commands', async () => {
    mocks.request.mockRejectedValueOnce(new Error('Service absent')).mockResolvedValue(idle);
    render(<UpdatesPanel />);
    expect(await screen.findByRole('alert')).toHaveTextContent('Service absent');
    fireEvent.click(screen.getByRole('button', { name: 'Retry update service' }));
    expect(await screen.findByRole('button', { name: 'Check for updates' })).toBeEnabled();
    expect(mocks.request).toHaveBeenCalledWith();
  });

  it('checks via a fixed action and requires explicit installation confirmation', async () => {
    mocks.request.mockResolvedValueOnce(idle).mockResolvedValueOnce(checked).mockResolvedValue(running);
    render(<UpdatesPanel />);
    fireEvent.click(await screen.findByRole('button', { name: 'Check for updates' }));
    fireEvent.click(await screen.findByRole('button', { name: 'Install v2' }));
    expect(mocks.request).toHaveBeenCalledTimes(2);
    fireEvent.click(screen.getByRole('button', { name: 'Yes, install now' }));
    await waitFor(() => expect(mocks.request).toHaveBeenLastCalledWith('apply', 'v2'));
    expect(screen.getByRole('button', { name: 'Downloading and installing…' })).toBeDisabled();
  });

  it('reattaches to running jobs after reopening without resubmitting install', async () => {
    mocks.request.mockResolvedValueOnce(running).mockResolvedValue({ ...running, job: { ...running.job, state: 'succeeded', result: { ok: true, version: 'v2' } } });
    render(<UpdatesPanel />);
    expect(await screen.findByRole('button', { name: 'Check for updates' })).toBeDisabled();
    expect(await screen.findByText('Update installed', {}, { timeout: 2500 })).toBeInTheDocument();
    expect(mocks.request.mock.calls.every((call) => call.length === 0)).toBe(true);
  });

  it('surfaces a failed job instead of claiming the system is current', async () => {
    mocks.request.mockResolvedValue({ ...running, job: { ...running.job, state: 'failed', error: 'checksum mismatch' } });
    render(<UpdatesPanel />);
    expect(await screen.findByRole('alert')).toHaveTextContent('checksum mismatch');
    expect(screen.queryByText(/is up to date/)).not.toBeInTheDocument();
  });

  it('keeps a rejected installation error visible and allows another check', async () => {
    mocks.request.mockResolvedValueOnce(checked).mockRejectedValueOnce(new UpdateHttpError('Check again'));
    render(<UpdatesPanel />);
    fireEvent.click(await screen.findByRole('button', { name: 'Install v2' }));
    fireEvent.click(screen.getByRole('button', { name: 'Yes, install now' }));
    expect(await screen.findByRole('alert')).toHaveTextContent('Check again');
    expect(screen.getByRole('button', { name: 'Check for updates' })).toBeEnabled();
  });
});
