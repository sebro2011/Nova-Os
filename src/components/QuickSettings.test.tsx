import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { QuickSettings } from './QuickSettings';
const api = vi.hoisted(() => ({ status: vi.fn(), perform: vi.fn(), close: vi.fn() }));
vi.mock('../lib/desktopControls', () => ({ DesktopControlsClient: class { constructor() { return api; } } }));
vi.mock('../lib/novaAgent', () => ({ probeNovaAgentWithTimeout: async () => false }));
vi.mock('../context/PreferencesContext', () => ({ usePreferences: () => ({ preferences: { colorMode: 'dark', reduceMotion: true, performanceMode: false }, updatePreferences: vi.fn() }) }));
vi.mock('../context/LaunchContext', () => ({ useLauncher: () => ({ openApp: vi.fn() }) }));
const notify = vi.hoisted(() => vi.fn());
vi.mock('../context/NotificationContext', () => ({ useNotifications: () => ({ notify }) }));
const idle = { service: 'nova-desktop-controls', apiVersion: 1, active: true, power: { reboot: true, suspend: false, poweroff: true }, wifi: null, job: null, error: null };
const network = { id: 'opaque', ssid: 'Home Wi-Fi', signal: 80, inUse: false, security: 'WPA/WPA2 Personal', supported: true };
const scanned = { ...idle, wifi: { nmAvailable: true, connected: false, ssid: null, wifiDevice: true, canConnect: true, checkedAt: 1, networks: [network] } };
beforeEach(() => { api.status.mockReset().mockResolvedValue(idle); api.perform.mockReset(); api.close.mockClear(); notify.mockClear(); });
afterEach(() => cleanup());
describe('Quick settings desktop session controls', () => {
  it('works independently of the shell agent and respects OS power capabilities', async () => {
    render(<QuickSettings onClose={vi.fn()} onOpenSettings={vi.fn()} />);
    expect(await screen.findByRole('button', { name: 'Restart' })).toBeEnabled();
    expect(screen.getByRole('button', { name: 'Suspend' })).toBeDisabled();
    expect(api.perform).not.toHaveBeenCalled();
  });
  it('requires power confirmation and displays failures without a success notification', async () => {
    api.perform.mockRejectedValue(new Error('Power inhibited by another session'));
    render(<QuickSettings onClose={vi.fn()} onOpenSettings={vi.fn()} />);
    fireEvent.click(await screen.findByRole('button', { name: 'Restart' }));
    expect(api.perform).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole('button', { name: 'Confirm' }));
    expect(await screen.findByRole('alert')).toHaveTextContent('Power inhibited');
    expect(notify).not.toHaveBeenCalled();
    expect(screen.getByRole('button', { name: 'Confirm' })).toBeEnabled();
  });
  it('sends a typed Wi-Fi action and clears the password before connection completes', async () => {
    api.status.mockResolvedValue(scanned);
    let reject: (reason: Error) => void = () => undefined;
    api.perform.mockImplementation(() => new Promise((_, fail) => { reject = fail; }));
    render(<QuickSettings onClose={vi.fn()} onOpenSettings={vi.fn()} />);
    fireEvent.click(await screen.findByRole('button', { name: /Home Wi-Fi/ }));
    fireEvent.change(screen.getByLabelText('Wi-Fi password'), { target: { value: 'test-passphrase' } });
    fireEvent.click(screen.getByRole('button', { name: 'Connect' }));
    await waitFor(() => expect(api.perform).toHaveBeenCalledWith('connect', expect.any(Function), 'opaque', 'test-passphrase'));
    expect(screen.getByLabelText('Wi-Fi password')).toHaveValue('');
    reject(new Error('Wrong password'));
    expect(await screen.findByRole('alert')).toHaveTextContent('Wrong password');
  });
  it('does not offer unsupported or OS-denied network connections', async () => {
    api.status.mockResolvedValue({ ...scanned, wifi: { ...scanned.wifi, networks: [{ ...network, supported: false }] } });
    render(<QuickSettings onClose={vi.fn()} onOpenSettings={vi.fn()} />);
    expect(await screen.findByRole('button', { name: /Home Wi-Fi/ })).toBeDisabled();
  });
  it('shows an unavailable bridge error with refresh rather than fake controls', async () => {
    api.status.mockRejectedValue(new Error('Desktop bridge missing'));
    render(<QuickSettings onClose={vi.fn()} onOpenSettings={vi.fn()} />);
    expect(await screen.findByRole('alert')).toHaveTextContent('bridge missing');
    expect(screen.queryByRole('button', { name: 'Restart' })).not.toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Refresh desktop controls' })).toBeInTheDocument();
  });
});
