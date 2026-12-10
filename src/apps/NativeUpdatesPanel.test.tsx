import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import NativeUpdatesPanel from './NativeUpdatesPanel';
import type { NativeStatus } from '../lib/nativeApps';

const app = { id: 'org.videolan.VLC', name: 'VLC', description: 'Media', category: 'Media', installed: true, managed: true, version: '3.0' };
const status: NativeStatus = { apiVersion: 1, available: true, apps: [app], job: null,
  capabilities: ['flatpak-updates-v1'],
  updates: { checkedAt: 1700000000, refs: [{ appId: app.id, ref: `app/${app.id}/x86_64/stable` }], error: null, stale: false },
  updatePolicy: { mode: 'off', intervalHours: 24, lastAttemptAt: null, error: null } };
const onAction = vi.fn();
const onPolicy = vi.fn();
const panel = (value = status, busy = false) => <NativeUpdatesPanel status={value} disabled={busy} starting={false} onAction={onAction} onPolicy={onPolicy} />;

beforeEach(() => { onAction.mockReset().mockResolvedValue(true); onPolicy.mockReset().mockResolvedValue(true); });
afterEach(cleanup);

describe('Flatpak app updates', () => {
  it('does not check, install, or enable automatic work by opening the panel', () => {
    render(panel());
    expect(screen.getByLabelText('Automatic Flatpak updates')).toHaveValue('off');
    expect(screen.getByText('1 catalog app update available.')).toBeInTheDocument();
    expect(onAction).not.toHaveBeenCalled();
    expect(onPolicy).not.toHaveBeenCalled();
  });

  it('starts an explicit update check without installation', () => {
    render(panel());
    fireEvent.click(screen.getByRole('button', { name: 'Check for app updates' }));
    expect(onAction).toHaveBeenCalledWith('check-updates', 'catalog');
    expect(onAction).toHaveBeenCalledTimes(1);
  });

  it('requires confirmation to update an individual app', async () => {
    render(panel());
    fireEvent.click(screen.getByRole('button', { name: 'Update VLC' }));
    expect(onAction).not.toHaveBeenCalled();
    expect(screen.getByText(/New updates since the last check may be included/)).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Confirm app update' }));
    await waitFor(() => expect(onAction).toHaveBeenCalledWith('update', app.id));
    await waitFor(() => expect(screen.queryByRole('region', { name: 'Confirm app updates' })).not.toBeInTheDocument());
  });

  it('confirms catalog-only update all and supports cancellation', async () => {
    render(panel());
    fireEvent.click(screen.getByRole('button', { name: 'Update all catalog apps' }));
    fireEvent.click(screen.getByRole('button', { name: 'Cancel' }));
    expect(onAction).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole('button', { name: 'Update all catalog apps' }));
    fireEvent.click(screen.getByRole('button', { name: 'Confirm app update' }));
    await waitFor(() => expect(onAction).toHaveBeenCalledWith('update-all', 'catalog'));
  });

  it('requires a separate explicit opt-in before saving unattended updates', async () => {
    render(panel());
    fireEvent.change(screen.getByLabelText('Automatic Flatpak updates'), { target: { value: 'update' } });
    expect(onPolicy).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole('button', { name: 'Save update preference' }));
    expect(screen.getByText(/Updates may change app permissions/)).toBeInTheDocument();
    expect(onPolicy).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole('button', { name: 'Enable automatic updates' }));
    await waitFor(() => expect(onPolicy).toHaveBeenCalledWith('update'));
  });

  it('can save check-only mode without authorizing installs', async () => {
    render(panel());
    fireEvent.change(screen.getByLabelText('Automatic Flatpak updates'), { target: { value: 'check' } });
    fireEvent.click(screen.getByRole('button', { name: 'Save update preference' }));
    await waitFor(() => expect(onPolicy).toHaveBeenCalledWith('check'));
    expect(onAction).not.toHaveBeenCalled();
  });

  it('allows turning off future automatic work even when a job is running', async () => {
    render(panel({ ...status, updatePolicy: { ...status.updatePolicy!, mode: 'update' } }, true));
    expect(screen.getByRole('button', { name: 'Check for app updates' })).toBeDisabled();
    fireEvent.change(screen.getByLabelText('Automatic Flatpak updates'), { target: { value: 'off' } });
    fireEvent.click(screen.getByRole('button', { name: 'Save update preference' }));
    await waitFor(() => expect(onPolicy).toHaveBeenCalledWith('off'));
  });

  it('preserves a failed confirmation so it can be retried deliberately', async () => {
    onAction.mockResolvedValue(false);
    render(panel());
    fireEvent.click(screen.getByRole('button', { name: 'Update VLC' }));
    fireEvent.click(screen.getByRole('button', { name: 'Confirm app update' }));
    await waitFor(() => expect(onAction).toHaveBeenCalled());
    expect(screen.getByRole('region', { name: 'Confirm app updates' })).toBeInTheDocument();
  });

  it('does not call stale or failed results up to date, or allow applying them', () => {
    render(panel({ ...status, updates: { ...status.updates!, stale: true, error: 'offline' } }));
    expect(screen.getByText(/last update check failed/)).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Update VLC' })).toBeDisabled();
    expect(screen.queryByText(/No updates found/)).not.toBeInTheDocument();
  });

  it('explains an older bridge without offering unsupported update actions', () => {
    render(panel({ apiVersion: 1, available: true, apps: [app], job: null }));
    expect(screen.getByText(/require a newer NOVA desktop bridge/)).toBeInTheDocument();
    expect(screen.queryByRole('button')).not.toBeInTheDocument();
  });
});
