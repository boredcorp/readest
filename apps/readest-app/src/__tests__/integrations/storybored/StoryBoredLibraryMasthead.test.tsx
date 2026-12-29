import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import type { Book } from '@/types/book';
import StoryBoredLibraryMasthead from '@/integrations/storybored/StoryBoredLibraryMasthead';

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

const story: Book = {
  title: 'The orchard door',
  hash: 'test-hash',
  format: 'EPUB',
  author: 'A. Grey',
  createdAt: 1,
  updatedAt: 5,
};

function setup() {
  return {
    books: [story],
    lastOpenBooks: [story.hash],
    app: { isBookAvailable: vi.fn().mockResolvedValue(true) },
    onImport: vi.fn(),
    onOpen: vi.fn(),
  };
}

describe('StoryBored library masthead', () => {
  afterEach(cleanup);

  it('only offers the illustration sign-in link after the account resolves as signed out', () => {
    auth.isReady = false;
    auth.user = null;
    const library = () => <StoryBoredLibraryMasthead {...setup()} lastOpenBooks={[]} />;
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

  it('presents the import path and passage action when starter books have not been opened', () => {
    const props = setup();
    render(<StoryBoredLibraryMasthead {...props} lastOpenBooks={[]} />);
    expect(screen.getByRole('heading', { name: 'Your Library' })).toBeTruthy();
    expect(screen.getByText(/select a passage/i)).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Import a book' }));
    expect(props.onImport).toHaveBeenCalledOnce();
    expect(props.app.isBookAvailable).not.toHaveBeenCalled();
    expect(props.onOpen).not.toHaveBeenCalled();
  });

  it('resumes the most recently updated available book from the last reading session', async () => {
    const props = setup();
    const recent = { ...story, title: 'The blue gate', hash: 'recent', updatedAt: 9 };
    const unavailable = { ...story, hash: 'unavailable', updatedAt: 11 };
    const books = [story, recent, unavailable, { ...story, hash: 'new-import', updatedAt: 15 }];
    props.app.isBookAvailable.mockResolvedValueOnce(false);
    render(
      <StoryBoredLibraryMasthead
        {...props}
        books={books}
        lastOpenBooks={[story.hash, recent.hash, unavailable.hash]}
      />,
    );

    const resume = await screen.findByRole('button', { name: 'Continue reading' });
    expect(screen.getByText(recent.title)).toBeTruthy();
    expect(props.app.isBookAvailable).toHaveBeenNthCalledWith(1, unavailable);
    expect(props.app.isBookAvailable).toHaveBeenNthCalledWith(2, recent);
    fireEvent.click(resume);
    expect(props.onOpen).toHaveBeenCalledExactlyOnceWith(recent.hash);
    expect(props.onImport).not.toHaveBeenCalled();
  });

  it('only shows a reading position and author for the available book', async () => {
    const props = setup();
    const book: Book = { ...story, progress: [9, 36] };
    const view = render(<StoryBoredLibraryMasthead {...props} books={[book]} />);
    const progress = await screen.findByRole('progressbar', { name: story.title });
    expect(progress.getAttribute('value')).toBe('25');
    expect(screen.getByText(story.author)).toBeTruthy();
    view.rerender(<StoryBoredLibraryMasthead {...props} lastOpenBooks={[]} />);
    expect(screen.queryByRole('progressbar')).toBeNull();
    expect(screen.queryByText(story.author)).toBeNull();
  });

  it('skips deleted, finished, unread, unverified and stale cloud rows', () => {
    const props = setup();
    const books = [
      { ...story, deletedAt: 2 },
      { ...story, readingStatus: 'finished' as const },
      { ...story, readingStatus: 'unread' as const },
      { ...story, marketplaceOwnerMismatchQuarantined: true },
      { ...story, cloudOperation: 'delete_pending' as const },
      { ...story, libraryOrigin: { kind: 'cloud' as const, epoch: 8, ownerKey: 'old' } },
    ].map((book, index) => ({ ...book, hash: String(index) }));
    render(
      <StoryBoredLibraryMasthead
        {...props}
        books={books}
        lastOpenBooks={books.map((book) => book.hash)}
      />,
    );
    expect(props.app.isBookAvailable).not.toHaveBeenCalled();
    expect(screen.queryByRole('button', { name: 'Continue reading' })).toBeNull();
  });

  it('discards delayed availability when the owner or library changes', async () => {
    const props = setup();
    let resolve!: (value: boolean) => void;
    props.app.isBookAvailable.mockReturnValueOnce(
      new Promise<boolean>((done) => {
        resolve = done;
      }),
    );
    const view = render(<StoryBoredLibraryMasthead {...props} />);
    auth.user = { id: 'owner-b' };
    const next = { ...story, hash: 'second', title: 'A different book' };
    view.rerender(
      <StoryBoredLibraryMasthead {...props} books={[next]} lastOpenBooks={[next.hash]} />,
    );
    await screen.findByText(next.title);
    resolve(true);
    await waitFor(() => expect(screen.queryByText(story.title)).toBeNull());
    fireEvent.click(screen.getByRole('button', { name: 'Continue reading' }));
    expect(props.onOpen).toHaveBeenCalledExactlyOnceWith(next.hash);
  });
});
