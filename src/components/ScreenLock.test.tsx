import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ScreenLock } from './ScreenLock';
import { clearPin, setPin } from '../lib/lockScreen';

afterEach(() => {
  cleanup();
  localStorage.clear();
});

describe('ScreenLock without a PIN', () => {
  it('renders the lock overlay and resumes with a single tap', () => {
    const onUnlock = vi.fn();
    render(<ScreenLock onUnlock={onUnlock} />);
    expect(screen.getByRole('dialog', { name: 'Screen locked' })).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Resume NOVA' }));
    expect(onUnlock).toHaveBeenCalledTimes(1);
  });
});

describe('ScreenLock with a PIN', () => {
  beforeEach(async () => {
    localStorage.clear();
    await setPin('4821');
  });

  it('blocks unlock with a wrong PIN and shows feedback', async () => {
    const onUnlock = vi.fn();
    render(<ScreenLock onUnlock={onUnlock} />);
    for (const digit of ['4', '8', '2', '0']) fireEvent.click(screen.getByRole('button', { name: `Digit ${digit}` }));
    fireEvent.click(screen.getByRole('button', { name: 'Unlock' }));
    expect(await screen.findByText('Wrong PIN — try again')).toBeInTheDocument();
    expect(onUnlock).not.toHaveBeenCalled();
  });

  it('accepts the correct PIN via keypad buttons', async () => {
    const onUnlock = vi.fn();
    render(<ScreenLock onUnlock={onUnlock} />);
    for (const digit of ['4', '8', '2', '1']) fireEvent.click(screen.getByRole('button', { name: `Digit ${digit}` }));
    fireEvent.click(screen.getByRole('button', { name: 'Unlock' }));
    await waitFor(() => expect(onUnlock).toHaveBeenCalledTimes(1));
  });

  it('accepts the correct PIN typed on the keyboard and submitted with Enter', async () => {
    const onUnlock = vi.fn();
    render(<ScreenLock onUnlock={onUnlock} />);
    for (const key of ['4', '8', '2', '1']) fireEvent.keyDown(window, { key });
    fireEvent.keyDown(window, { key: 'Enter' });
    await waitFor(() => expect(onUnlock).toHaveBeenCalledTimes(1));
  });

  it('ignores non-digit keys', async () => {
    render(<ScreenLock onUnlock={vi.fn()} />);
    fireEvent.keyDown(window, { key: 'a' });
    fireEvent.keyDown(window, { key: 'Enter' });
    expect(screen.queryByText('Wrong PIN — try again')).toBeNull();
  });

  it('backspace edits the PIN entry before unlock', async () => {
    const onUnlock = vi.fn();
    render(<ScreenLock onUnlock={onUnlock} />);
    // Type 4-8-2-2, delete the last digit, type 1 -> unlocks PIN 4821.
    for (const key of ['4', '8', '2', '2', 'Backspace', '1']) fireEvent.keyDown(window, { key });
    fireEvent.keyDown(window, { key: 'Enter' });
    await waitFor(() => expect(onUnlock).toHaveBeenCalledTimes(1));
  });
});

describe('ScreenLock hygiene', () => {
  it('clears stored PIN state when removed', async () => {
    await setPin('5555');
    clearPin();
    const onUnlock = vi.fn();
    render(<ScreenLock onUnlock={onUnlock} />);
    fireEvent.click(screen.getByRole('button', { name: 'Resume NOVA' }));
    expect(onUnlock).toHaveBeenCalledTimes(1);
  });
});
