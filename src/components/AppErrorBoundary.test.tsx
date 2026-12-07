import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { AppErrorBoundary } from './AppErrorBoundary';

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

function Boom({ shouldThrow }: { shouldThrow: boolean }): JSX.Element {
  if (shouldThrow) throw new Error('app exploded');
  return <p>healthy content</p>;
}

describe('AppErrorBoundary', () => {
  it('contains a crash to a retryable fallback instead of unmounting the desktop', () => {
    const spy = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    const { rerender } = render(
      <AppErrorBoundary appId="notes">
        <Boom shouldThrow />
      </AppErrorBoundary>,
    );

    expect(screen.getByRole('alert')).toHaveTextContent('This app needs a fresh start');
    expect(screen.queryByText('healthy content')).not.toBeInTheDocument();
    expect(spy).toHaveBeenCalled();
    expect(screen.getByRole('button', { name: /Retry app/ })).toBeInTheDocument();

    // A healthy tree can return through Retry without reloading the desktop.
    rerender(
      <AppErrorBoundary appId="notes">
        <Boom shouldThrow={false} />
      </AppErrorBoundary>,
    );
    expect(screen.getByRole('alert')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: /Retry app/ }));
    expect(screen.getByText('healthy content')).toBeInTheDocument();
    expect(screen.queryByRole('alert')).not.toBeInTheDocument();
  });

  it('resets automatically when the boundary switches to a different app', () => {
    vi.spyOn(console, 'error').mockImplementation(() => undefined);
    const { rerender } = render(
      <AppErrorBoundary appId="notes">
        <Boom shouldThrow />
      </AppErrorBoundary>,
    );
    expect(screen.getByRole('alert')).toBeInTheDocument();

    rerender(
      <AppErrorBoundary appId="sheets">
        <Boom shouldThrow={false} />
      </AppErrorBoundary>,
    );
    expect(screen.getByText('healthy content')).toBeInTheDocument();
    expect(screen.queryByRole('alert')).not.toBeInTheDocument();
  });

  it('manual retry with a still-broken child shows the fallback again', () => {
    vi.spyOn(console, 'error').mockImplementation(() => undefined);
    render(
      <AppErrorBoundary appId="browser">
        <Boom shouldThrow />
      </AppErrorBoundary>,
    );
    fireEvent.click(screen.getByRole('button', { name: /Retry app/ }));
    expect(screen.getByRole('alert')).toBeInTheDocument();
  });
});
