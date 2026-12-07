import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { StartMenu } from './StartMenu';
import { PreferencesProvider } from '../context/PreferencesContext';
import { defaultPreferences, savePreferences } from '../lib/preferences';
import type { NovaPreferences } from '../types';

function renderMenu(overrides: Partial<NovaPreferences> = {}, onOpen = vi.fn(), onClose = vi.fn()) {
  savePreferences({ ...defaultPreferences, ...overrides });
  const view = render(
    <PreferencesProvider>
      <StartMenu onClose={onClose} onOpen={onOpen} />
    </PreferencesProvider>,
  );
  return { view, onOpen, onClose };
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

describe('StartMenu launcher', () => {
  it('lists every non-removed app and opens the clicked one', () => {
    const { onOpen, onClose } = renderMenu();
    expect(screen.getByRole('dialog', { name: 'NOVA app launcher' })).toBeInTheDocument();
    // Featured and full-list sections can both show the same app.
    expect(screen.getAllByRole('button', { name: /Files/ }).length).toBeGreaterThan(0);
    expect(screen.getAllByRole('button', { name: /NOVA Browser/ }).length).toBeGreaterThan(0);

    fireEvent.click(screen.getAllByRole('button', { name: /Calculator/ })[0]);
    expect(onOpen).toHaveBeenCalledWith('calculator');
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it('filters the list as the query changes', () => {
    renderMenu();
    const search = screen.getByPlaceholderText('Find an app…');
    fireEvent.change(search, { target: { value: 'term' } });
    expect(screen.getByRole('button', { name: /Terminal/ })).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /Files/ })).not.toBeInTheDocument();

    fireEvent.change(search, { target: { value: 'zzz-no-match' } });
    expect(screen.getByText(/No apps match/)).toBeInTheDocument();
  });

  it('hides removed apps from the list', () => {
    renderMenu({ removedApps: ['notes', 'calculator'] });
    expect(screen.queryByRole('button', { name: /Notes/ })).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /Calculator/ })).not.toBeInTheDocument();
    expect(screen.getAllByRole('button', { name: /Files/ }).length).toBeGreaterThan(0);
  });

  it('closes when the backdrop is clicked', () => {
    const { onClose } = renderMenu();
    fireEvent.click(document.querySelector('.search-overlay, .fixed.inset-0') ?? document.body);
    expect(onClose).toHaveBeenCalled();
  });
});
