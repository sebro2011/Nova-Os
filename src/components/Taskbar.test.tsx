import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { Taskbar } from './Taskbar';
import { NotificationProvider } from '../context/NotificationContext';
import { PreferencesProvider } from '../context/PreferencesContext';
import { defaultPreferences, savePreferences } from '../lib/preferences';
import type { NovaPreferences } from '../types';

function renderTaskbar(overrides: Partial<NovaPreferences> = {}) {
  savePreferences({ ...defaultPreferences, ...overrides });
  return render(
    <PreferencesProvider>
      <NotificationProvider>
        <Taskbar
          activeTitle="Files"
          expandedPanel={null}
          onStart={() => {}}
          onSearch={() => {}}
          onNotifications={() => {}}
          onQuickSettings={() => {}}
          onCalendar={() => {}}
          onOpenMenu={() => {}}
        />
      </NotificationProvider>
    </PreferencesProvider>,
  );
}

beforeEach(() => {
  localStorage.clear();
  Object.defineProperty(window, 'matchMedia', {
    configurable: true,
    writable: true,
    value: vi.fn().mockImplementation((query: string) => ({
      matches: false, media: query, onchange: null,
      addEventListener: vi.fn(), removeEventListener: vi.fn(),
      addListener: vi.fn(), removeListener: vi.fn(), dispatchEvent: vi.fn(),
    })),
  });
});

afterEach(() => {
  cleanup();
  localStorage.clear();
});

describe('Taskbar clock and controls', () => {
  it('shows the active window title and the clock when enabled', () => {
    renderTaskbar();
    expect(screen.getByText('Files')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: /Open Calendar/ })).toBeInTheDocument();
  });

  it('hides the clock completely when the preference is off', () => {
    renderTaskbar({ showClock: false });
    expect(screen.queryByRole('button', { name: /Open Calendar/ })).not.toBeInTheDocument();
  });

  it('switches the theme button label with the current color mode', () => {
    renderTaskbar({ colorMode: 'dark' });
    fireEvent.click(screen.getByRole('button', { name: 'Switch to light mode' }));
    expect(screen.getByRole('button', { name: 'Switch to dark mode' })).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Switch to light mode' })).not.toBeInTheDocument();
  });

  it('exposes start, search, notifications and quick settings with expanded state', () => {
    renderTaskbar();
    expect(screen.getByRole('button', { name: 'Open NOVA launcher' })).toHaveAttribute('aria-expanded', 'false');
    expect(screen.getByRole('button', { name: /Search your universe/ })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: /^Notifications/ })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Quick settings' })).toBeInTheDocument();
    expect(screen.getByRole('navigation', { name: 'System tray' })).toBeInTheDocument();
  });
});
