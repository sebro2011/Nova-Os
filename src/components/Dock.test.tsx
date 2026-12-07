import { cleanup, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { Dock } from './Dock';
import { PreferencesProvider } from '../context/PreferencesContext';
import { defaultPreferences, savePreferences } from '../lib/preferences';
import type { NovaPreferences, NovaWindow } from '../types';

function windowItem(appId: NovaPreferences['dockPinned'][number], minimized = false): NovaWindow {
  return {
    id: `window-${appId}`, appId, x: 10, y: 10, width: 600, height: 400,
    zIndex: 10, minimized, maximized: false,
  };
}

function renderDock(pinned: string[], windows: NovaWindow[] = [], phone = false) {
  savePreferences({ ...defaultPreferences, dockPinned: pinned as NovaPreferences['dockPinned'] });
  Object.defineProperty(window, 'matchMedia', {
    configurable: true,
    writable: true,
    value: vi.fn().mockImplementation((query: string) => ({
      matches: phone && query.includes('max-width: 767px'),
      media: query,
      onchange: null,
      addEventListener: vi.fn(),
      removeEventListener: vi.fn(),
      addListener: vi.fn(),
      removeListener: vi.fn(),
      dispatchEvent: vi.fn(),
    })),
  });
  return render(
    <PreferencesProvider>
      <Dock windows={windows} activeAppId={windows[0]?.appId} onOpen={() => {}} onLauncher={() => {}} launcherExpanded={false} />
    </PreferencesProvider>,
  );
}

function dockLabels(): string[] {
  return [...document.querySelectorAll('.desktop-dock .dock-icon')]
    .filter((button) => button.getAttribute('aria-label') !== 'Open app launcher')
    .map((button) => button.getAttribute('aria-label') ?? '');
}

beforeEach(() => localStorage.clear());
afterEach(() => { cleanup(); localStorage.clear(); vi.clearAllMocks(); });

describe('Dock running state and slot limits', () => {
  it('marks running apps and opens them from the dock', () => {
    renderDock(['files', 'browser'], [windowItem('notes')]);
    expect(screen.getByRole('navigation', { name: 'NOVA dock' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Open Files' })).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Restore Notes' })).not.toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Focus Notes' })).toHaveAttribute('data-running', 'true');
  });

  it('never drops a running app when the desktop dock is full of pins', () => {
    const pins = ['files', 'browser', 'terminal', 'settings', 'notes', 'calculator', 'calendar', 'media', 'help'];
    renderDock(pins, [windowItem('office')]);
    const labels = dockLabels();
    expect(labels).toHaveLength(9);
    // The ninth slot goes to the running app instead of hiding it.
    expect(labels.some((label) => label.includes('Office Hub'))).toBe(true);
  });

  it('keeps at most nine entries on desktop and four on phone', () => {
    const pins = ['files', 'browser', 'terminal', 'settings', 'notes', 'calculator', 'calendar', 'media', 'help', 'office', 'writer'];
    const { unmount } = renderDock(pins);
    expect(dockLabels()).toHaveLength(9);
    unmount();

    renderDock(pins, [windowItem('slides'), windowItem('pdf')], true);
    expect(dockLabels().length).toBeLessThanOrEqual(4);
    // Phone dock shows running apps first.
    expect(dockLabels()[0]).toContain('Slides');
    expect(dockLabels()[1]).toContain('PDF');
  });

  it('hides removed apps and the App Center launcher entry', () => {
    savePreferences({ ...defaultPreferences, dockPinned: ['files', 'notes', 'app-center'] as NovaPreferences['dockPinned'], removedApps: ['notes'] });
    Object.defineProperty(window, 'matchMedia', {
      configurable: true,
      writable: true,
      value: vi.fn().mockImplementation((query: string) => ({
        matches: false, media: query, onchange: null,
        addEventListener: vi.fn(), removeEventListener: vi.fn(),
        addListener: vi.fn(), removeListener: vi.fn(), dispatchEvent: vi.fn(),
      })),
    });
    render(
      <PreferencesProvider>
        <Dock windows={[]} onOpen={() => {}} onLauncher={() => {}} launcherExpanded={false} />
      </PreferencesProvider>,
    );
    const labels = dockLabels();
    expect(labels.some((label) => label.includes('Files'))).toBe(true);
    expect(labels.some((label) => label.includes('Notes'))).toBe(false);
    expect(labels.some((label) => label.includes('App Center'))).toBe(false);
  });
});
