import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import StoryBoredLibraryWelcome from '@/integrations/storybored/StoryBoredLibraryWelcome';

const auth = vi.hoisted(() => ({
  isReady: true,
  user: { id: 'owner-a' } as { id: string } | null,
}));

vi.mock('@/context/AuthContext', () => ({ useAuth: () => auth }));

beforeEach(() => {
  auth.isReady = true;
  auth.user = { id: 'owner-a' };
});

vi.mock('@/hooks/useTranslation', () => ({
  useTranslation: () => (value: string) => value,
}));

describe('StoryBored library welcome', () => {
  afterEach(cleanup);

  it('only offers the illustration sign-in link after the account resolves as signed out', () => {
    auth.isReady = false;
    auth.user = null;
    const library = () => (
      <StoryBoredLibraryWelcome updating={false} onImport={vi.fn()} onMarketplace={vi.fn()} />
    );
    const view = render(library());
    expect(screen.queryByRole('link')).toBeNull();
    expect(screen.queryByText(/choose StoryBored/i)).toBeNull();

    auth.isReady = true;
    view.rerender(library());
    const signIn = screen.getByRole('link', { name: /Sign in to illustrate a passage/i });
    expect(signIn.getAttribute('href')).toBe('/auth');
    expect(screen.getByText(/read without signing in/i)).toBeTruthy();
    expect(screen.queryByText(/choose StoryBored/i)).toBeNull();

    auth.user = { id: 'owner-private' };
    view.rerender(library());
    expect(screen.queryByRole('link')).toBeNull();
    expect(screen.getByText(/choose StoryBored/i)).toBeTruthy();
    expect(screen.queryByText(/owner-private/)).toBeNull();
  });

  it('keeps import available during refresh and distinguishes marketplace navigation', () => {
    const onImport = vi.fn();
    const onMarketplace = vi.fn();
    const props = { onImport, onMarketplace };
    const view = render(<StoryBoredLibraryWelcome {...props} updating />);

    expect(screen.getByRole('status').textContent).toContain('Updating');
    fireEvent.click(screen.getByRole('button', { name: 'Import Books' }));
    expect(onImport).toHaveBeenCalledTimes(1);
    expect(onMarketplace).not.toHaveBeenCalled();

    view.rerender(<StoryBoredLibraryWelcome {...props} updating={false} />);
    expect(screen.queryByRole('status')).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Browse marketplace' }));
    expect(onMarketplace).toHaveBeenCalledTimes(1);
    expect(onImport).toHaveBeenCalledTimes(1);
  });
});
