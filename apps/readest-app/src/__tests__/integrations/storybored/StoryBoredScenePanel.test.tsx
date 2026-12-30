import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import type { User } from '@supabase/supabase-js';
import { useCallback, useState } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import useShortcuts from '@/hooks/useShortcuts';
import type {
  StoryBoredOwnedLibraryScenePack,
  StoryBoredPassage,
  StoryBoredSceneGeneration,
} from '@/integrations/storybored/types';
import type { MarketplaceScenePackSummary } from '@/types/book';

const authMocks = vi.hoisted(() => ({
  current: {
    isReady: true,
    token: 'account-a-token' as string | null,
    user: { id: 'account-a' } as User | null,
  },
}));

const clientMocks = vi.hoisted(() => ({
  createClient: vi.fn(),
}));

const sessionMocks = vi.hoisted(() => ({
  clear: vi.fn(),
  write: vi.fn(),
}));

vi.mock('@/context/AuthContext', () => ({
  useAuth: () => authMocks.current,
}));

vi.mock('@/hooks/useTranslation', () => ({
  useTranslation: () => (value: string) => value,
}));

vi.mock('@/integrations/storybored/client', () => ({
  createStoryBoredReaderClient: (options: unknown) => clientMocks.createClient(options),
  isStoryBoredReaderEnabled: () => true,
}));

vi.mock('@/integrations/storybored/StoryBoredLogo', () => ({
  StoryBoredLogoMarkIcon: () => null,
}));

vi.mock('@/integrations/storybored/session', () => ({
  clearStoryBoredSceneSession: sessionMocks.clear,
  isStoryBoredSceneActive: (status: string) =>
    status === 'queued' || status === 'prompting' || status === 'generating',
  writeStoryBoredSceneSession: sessionMocks.write,
}));

import StoryBoredScenePanel from '@/integrations/storybored/StoryBoredScenePanel';

function deferred<T>() {
  let resolve!: (value: T | PromiseLike<T>) => void;
  const promise = new Promise<T>((resolvePromise) => {
    resolve = resolvePromise;
  });
  return { promise, resolve };
}

function generation(id: string, status: StoryBoredSceneGeneration['status'], bookId = 'book-1') {
  return {
    id,
    status,
    bookId,
    prompt: 'A lantern-lit path through the woods.',
    createdAt: '2026-08-03T00:00:00.000Z',
  } satisfies StoryBoredSceneGeneration;
}

const passage: StoryBoredPassage = {
  bookId: 'book-1',
  selectedText: 'The lantern revealed a path beneath the silver leaves.',
  stylePreset: 'cinematic-literary',
};

const marketplaceScenePack: MarketplaceScenePackSummary = {
  id: 'scene-pack-1',
  version: 'v1',
  label: 'Collector scenes',
  sceneCount: 1,
};

function ownedScenePack(
  libraryItemId: string,
  options: {
    packId?: string;
    title?: string;
    imageUrl?: string;
    imageUrlExpiresAt?: string;
  } = {},
): StoryBoredOwnedLibraryScenePack {
  const packId = options.packId ?? 'scene-pack-1';
  return {
    libraryItemId,
    listingId: `listing-${libraryItemId}`,
    scenePack: {
      id: packId,
      listingId: `listing-${libraryItemId}`,
      label: 'Collector scenes',
      version: 'v1',
      scenes: [
        {
          id: `scene-${libraryItemId}`,
          title: options.title ?? 'Moonlit bridge',
          selectedText: 'A bridge appeared beneath the moonlight.',
          imageUrl: options.imageUrl ?? 'https://assets.storybored.test/moonlit-bridge.webp',
          imageUrlExpiresAt:
            options.imageUrlExpiresAt ?? new Date(Date.now() + 60_000).toISOString(),
          sortOrder: 0,
        },
      ],
    },
  };
}

function readerClient(overrides: Record<string, unknown> = {}) {
  return {
    cancelSceneGeneration: vi.fn(),
    createSceneGeneration: vi.fn(),
    getSceneGeneration: vi.fn(),
    getOwnedLibraryScenePack: vi.fn(),
    listBookSceneGenerations: vi.fn().mockResolvedValue([]),
    retrySceneGeneration: vi.fn(),
    submitFeedback: vi.fn(),
    ...overrides,
  };
}

function ReadingView({ advance }: { advance: () => void }) {
  const [open, setOpen] = useState(false);
  useShortcuts({ onGoRight: advance, onGoDown: advance });
  return (
    <div role='toolbar' tabIndex={-1}>
      {!open && (
        <button type='button' onClick={() => setOpen(true)}>
          Open scene
        </button>
      )}
      <StoryBoredScenePanel isOpen={open} passage={passage} onClose={() => setOpen(false)} />
    </div>
  );
}

describe('StoryBored scene panel auth epoch', () => {
  beforeEach(() => {
    authMocks.current = {
      isReady: true,
      token: 'account-a-token',
      user: { id: 'account-a' } as User,
    };
    clientMocks.createClient.mockReset().mockReturnValue(readerClient());
    sessionMocks.clear.mockReset();
    sessionMocks.write.mockReset();
  });

  afterEach(() => {
    cleanup();
    vi.useRealTimers();
  });

  it('labels the illustration and its feedback separately from the history strip', async () => {
    const scene: StoryBoredSceneGeneration = {
      ...generation('visible', 'completed'),
      selectedTextPreview: passage.selectedText,
      stylePreset: 'soft-storybook',
      image: {
        id: 'illustration',
        generationId: 'visible',
        url: 'https://assets.storybored.test/illustration.webp',
        urlExpiresAt: new Date(Date.now() + 60_000).toISOString(),
        createdAt: new Date().toISOString(),
        contentType: 'image/webp',
        byteSize: 1024,
      },
    };
    clientMocks.createClient.mockReturnValue(
      readerClient({
        listBookSceneGenerations: vi.fn().mockResolvedValue([scene]),
      }),
    );
    render(<StoryBoredScenePanel isOpen passage={null} bookId='book-1' onClose={vi.fn()} />);

    const image = await screen.findByRole('img', { name: 'Generated scene' });
    const illustration = screen.getByRole('figure', { name: 'Illustration' });
    const history = screen.getByRole('region', { name: 'Scene history' });
    const feedback = screen.getByRole('region', { name: 'Did this match your passage?' });
    expect(illustration.contains(image)).toBe(true);
    expect(history.contains(image)).toBe(false);
    expect(feedback.contains(screen.getByRole('button', { name: 'Matched' }))).toBe(true);
    expect(
      screen.getByRole('button', { name: /Open saved scene/ }).getAttribute('aria-pressed'),
    ).toBe('true');
  });

  it('lets a keyboard user enter the panel and return to reading without submitting', async () => {
    const onClose = vi.fn();
    const createSceneGeneration = vi.fn();
    clientMocks.createClient.mockReturnValue(readerClient({ createSceneGeneration }));
    const readerView = (open: boolean) => (
      <>
        <button type='button'>Book</button>
        <StoryBoredScenePanel isOpen={open} passage={passage} onClose={onClose} />
      </>
    );
    const view = render(readerView(false));
    const book = screen.getByRole('button', { name: 'Book' });
    book.focus();
    view.rerender(readerView(true));
    await screen.findByText('No saved scenes yet');
    const heading = screen.getByRole('heading', { name: 'StoryBored' });
    expect(document.activeElement).toBe(heading);
    fireEvent.keyDown(heading, { key: 'Escape' });
    expect(onClose).toHaveBeenCalledTimes(1);
    expect(createSceneGeneration).not.toHaveBeenCalled();
    view.rerender(readerView(false));
    expect(document.activeElement).toBe(book);
  });

  it('keeps style and return keys local to the panel, then restores reading shortcuts', async () => {
    const advance = vi.fn();
    const saved = { ...generation('old', 'completed'), selectedTextPreview: 'Earlier that day.' };
    clientMocks.createClient.mockReturnValue(
      readerClient({ listBookSceneGenerations: vi.fn().mockResolvedValue([saved]) }),
    );

    render(<ReadingView advance={advance} />);
    const opener = screen.getByRole('button', { name: 'Open scene' });
    opener.focus();
    expect(fireEvent.keyDown(opener, { key: ' ' })).toBe(true);
    expect(advance).not.toHaveBeenCalled();
    fireEvent.click(opener);
    const savedScene = await screen.findByRole('button', { name: /Open saved scene/ });
    const style = screen.getByRole('combobox', { name: 'Style' });
    style.focus();
    expect(fireEvent.keyDown(style, { key: 'ArrowDown' })).toBe(true);
    fireEvent.click(savedScene);
    const back = await screen.findByRole('button', { name: 'Back to book' });
    back.focus();
    expect(fireEvent.keyDown(back, { key: ' ' })).toBe(true);
    fireEvent.click(back);

    expect(advance).not.toHaveBeenCalled();
    const toolbar = screen.getByRole('toolbar');
    expect(document.activeElement).toBe(toolbar);
    fireEvent.keyDown(toolbar, { key: 'ArrowDown' });
    expect(advance).toHaveBeenCalledTimes(1);
    fireEvent.keyDown(toolbar, { key: ' ' });
    expect(advance).toHaveBeenCalledTimes(2);
  });

  it('puts the selection before history and explains the cost and context before sending', async () => {
    const selection = {
      ...passage,
      chapter: 'Moonrise',
      contextPolicy: 'preceding-only-v1' as const,
      surroundingContext: 'Before.',
    };
    const createSceneGeneration = vi.fn().mockResolvedValue(generation('new', 'queued'));
    clientMocks.createClient.mockReturnValue(readerClient({ createSceneGeneration }));

    render(<StoryBoredScenePanel isOpen passage={selection} onClose={vi.fn()} />);

    const style = screen.getByRole('combobox', { name: 'Style' });
    const quote = screen.getByText(selection.selectedText);
    const history = screen.getByRole('region', { name: 'Scene history' });
    expect(quote.compareDocumentPosition(style) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(style.compareDocumentPosition(history) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    const generate = screen.getByRole('button', { name: 'Generate', description: /1 Ink/ });
    expect(screen.getByText(/2,400 characters of earlier text/i)).toBeTruthy();
    const prompt = screen.getByRole('textbox', { name: /Illustration prompt/i });
    expect(prompt.getAttribute('maxlength')).toBe('4000');
    fireEvent.change(prompt, { target: { value: '  Paint the lantern gold.  ' } });
    expect(createSceneGeneration).not.toHaveBeenCalled();
    fireEvent.change(style, { target: { value: 'soft-storybook' } });
    fireEvent.click(generate);

    await screen.findByRole('button', { name: 'Cancel' });
    expect(createSceneGeneration).toHaveBeenCalledExactlyOnceWith({
      ...selection,
      stylePreset: 'soft-storybook',
      userPromptOverride: 'Paint the lantern gold.',
    });
    expect(screen.queryByText('1 Ink')).toBeNull();
  });

  it('preserves old scenes but requires reselection before another charge', async () => {
    const old = { ...generation('old', 'failed'), requiresReselection: true };
    const retrySceneGeneration = vi.fn();
    clientMocks.createClient.mockReturnValue(
      readerClient({
        getSceneGeneration: vi.fn().mockResolvedValue(old),
        retrySceneGeneration,
      }),
    );
    render(<StoryBoredScenePanel isOpen passage={passage} generationId='old' onClose={vi.fn()} />);
    await screen.findByText(/select this passage again/i);
    expect(screen.getByRole('button', { name: 'Back to book' })).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Retry' })).toBeNull();
    expect(screen.queryByText('1 Ink')).toBeNull();
    expect(retrySceneGeneration).not.toHaveBeenCalled();
  });

  it('clears unsent directions when selecting another passage', () => {
    clientMocks.createClient.mockReturnValue(readerClient({}));
    const view = render(<StoryBoredScenePanel isOpen passage={passage} onClose={vi.fn()} />);
    const textbox = () =>
      screen.getByRole('textbox', { name: /Illustration prompt/i }) as HTMLTextAreaElement;
    fireEvent.change(textbox(), { target: { value: 'private draft' } });
    view.rerender(
      <StoryBoredScenePanel
        isOpen
        passage={{ ...passage, selectedText: 'New selection' }}
        onClose={vi.fn()}
      />,
    );
    expect(textbox().value).toBe('');
  });

  it('keeps the original style and discloses the reservation on retry', async () => {
    const failed = { ...generation('old', 'failed'), stylePreset: 'dark-fantasy' };
    const retrySceneGeneration = vi.fn().mockResolvedValue(generation('old', 'queued'));
    clientMocks.createClient.mockReturnValue(
      readerClient({ getSceneGeneration: vi.fn().mockResolvedValue(failed), retrySceneGeneration }),
    );
    render(<StoryBoredScenePanel isOpen passage={passage} generationId='old' onClose={vi.fn()} />);

    const retry = await screen.findByRole('button', { name: 'Retry', description: /1 Ink/ });
    expect(screen.queryByRole('combobox', { name: 'Style' })).toBeNull();
    expect(screen.getByText('Dark fantasy')).toBeTruthy();
    fireEvent.click(retry);
    await screen.findByRole('button', { name: 'Cancel' });
    expect(retrySceneGeneration).toHaveBeenCalledExactlyOnceWith('old');
  });

  it('never pairs a historical scene with the chapter of a different selection', async () => {
    const saved = { ...generation('old', 'completed'), selectedTextPreview: 'Earlier that day.' };
    const onClose = vi.fn();
    clientMocks.createClient.mockReturnValue(
      readerClient({ listBookSceneGenerations: vi.fn().mockResolvedValue([saved]) }),
    );
    render(
      <StoryBoredScenePanel
        isOpen
        passage={{ ...passage, chapter: 'A different chapter' }}
        onClose={onClose}
      />,
    );

    fireEvent.click(await screen.findByRole('button', { name: /Open saved scene/ }));
    const back = await screen.findByRole('button', { name: 'Back to book' });
    expect(document.activeElement).toBe(screen.getByRole('region', { name: 'Scene' }));
    fireEvent.click(screen.getByRole('button', { name: 'Saved' }));
    expect(document.activeElement).toBe(screen.getByRole('heading', { name: 'History' }));
    expect(screen.queryByText('A different chapter')).toBeNull();
    expect(screen.queryByText(passage.selectedText)).toBeNull();
    expect(screen.queryByText('1 Ink')).toBeNull();
    fireEvent.click(back);
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it('offers a way back to the book instead of an unusable generator in empty history', async () => {
    render(<StoryBoredScenePanel isOpen passage={null} bookId='book-1' onClose={vi.fn()} />);

    await screen.findByText('No saved scenes yet');
    expect(screen.queryByRole('button', { name: 'Generate' })).toBeNull();
    expect(screen.getByRole('button', { name: 'Back to book' })).toBeTruthy();
  });

  it('waits for initial auth resolution before clearing scene state', () => {
    authMocks.current = {
      isReady: false,
      token: null,
      user: null,
    };
    const view = render(<StoryBoredScenePanel isOpen passage={passage} onClose={vi.fn()} />);

    expect(sessionMocks.clear).not.toHaveBeenCalled();

    authMocks.current = {
      isReady: true,
      token: 'account-a-token',
      user: { id: 'account-a' } as User,
    };
    view.rerender(<StoryBoredScenePanel isOpen passage={passage} onClose={vi.fn()} />);

    expect(sessionMocks.clear).not.toHaveBeenCalled();
  });

  it('rejects and clears a restored generation that belongs to another book', async () => {
    const mismatchedGeneration = generation('generation-1', 'queued', 'book-1');
    clientMocks.createClient.mockReturnValue(
      readerClient({ getSceneGeneration: vi.fn().mockResolvedValue(mismatchedGeneration) }),
    );
    const otherPassage = { ...passage, bookId: 'book-2' };
    const onGenerationChange = vi.fn();

    render(
      <StoryBoredScenePanel
        isOpen
        passage={otherPassage}
        generationId='generation-1'
        onGenerationChange={onGenerationChange}
        onClose={vi.fn()}
      />,
    );

    await waitFor(() => {
      expect(sessionMocks.clear).toHaveBeenCalledWith('generation-1');
    });
    expect(sessionMocks.write).not.toHaveBeenCalled();
    expect(onGenerationChange).toHaveBeenCalledWith(null);
    expect(screen.queryByText('Queued')).toBeNull();
  });

  it('writes only a matching active generation without erasing it for a replacement passage', async () => {
    const activeGeneration = generation('generation-1', 'queued');
    clientMocks.createClient.mockReturnValue(
      readerClient({ getSceneGeneration: vi.fn().mockResolvedValue(activeGeneration) }),
    );
    const onGenerationChange = vi.fn();

    const view = render(
      <StoryBoredScenePanel
        isOpen
        passage={passage}
        generationId='generation-1'
        onGenerationChange={onGenerationChange}
        onClose={vi.fn()}
      />,
    );

    await waitFor(() => {
      expect(sessionMocks.write).toHaveBeenCalledWith(
        expect.objectContaining({
          ownerUserId: 'account-a',
          bookId: 'book-1',
          generationId: 'generation-1',
          passage,
        }),
      );
    });

    sessionMocks.clear.mockClear();
    view.rerender(
      <StoryBoredScenePanel
        isOpen
        passage={{ ...passage, selectedText: 'A newly selected passage.' }}
        generationId='generation-1'
        onGenerationChange={onGenerationChange}
        onClose={vi.fn()}
      />,
    );

    await waitFor(() => expect(screen.getByText('A newly selected passage.')).toBeTruthy());
    expect(sessionMocks.write).toHaveBeenCalledTimes(1);
    expect(sessionMocks.clear).not.toHaveBeenCalledWith('generation-1');
  });

  it('keeps a completed generation in the durable reader session', async () => {
    const completedGeneration = generation('generation-1', 'completed');
    clientMocks.createClient.mockReturnValue(
      readerClient({ getSceneGeneration: vi.fn().mockResolvedValue(completedGeneration) }),
    );

    render(
      <StoryBoredScenePanel
        isOpen
        passage={passage}
        generationId='generation-1'
        onGenerationChange={vi.fn()}
        onClose={vi.fn()}
      />,
    );

    await waitFor(() => {
      expect(sessionMocks.write).toHaveBeenCalledWith(
        expect.objectContaining({
          generationId: 'generation-1',
          generationStatus: 'completed',
        }),
      );
    });
    expect(sessionMocks.clear).not.toHaveBeenCalledWith('generation-1');
  });

  it('discovers completed book history while closed and restores it when opened', async () => {
    const completedGeneration = generation('generation-history', 'completed');
    const listBookSceneGenerations = vi.fn().mockResolvedValue([completedGeneration]);
    clientMocks.createClient.mockReturnValue(readerClient({ listBookSceneGenerations }));
    const onHistoryChange = vi.fn();
    const view = render(
      <StoryBoredScenePanel
        isOpen={false}
        bookId='book-1'
        passage={null}
        onHistoryChange={onHistoryChange}
        onClose={vi.fn()}
      />,
    );

    await waitFor(() => {
      expect(listBookSceneGenerations).toHaveBeenCalledWith('book-1');
      expect(onHistoryChange).toHaveBeenCalledWith(true, false);
    });
    expect(screen.queryByRole('complementary')).toBeNull();

    view.rerender(
      <StoryBoredScenePanel
        isOpen
        bookId='book-1'
        passage={null}
        onHistoryChange={onHistoryChange}
        onClose={vi.fn()}
      />,
    );

    await waitFor(() => expect(listBookSceneGenerations).toHaveBeenCalledTimes(2));
    expect(await screen.findByText('Scene image expired')).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Save feedback' })).toBeTruthy();

    fireEvent.click(screen.getByRole('button', { name: 'Refresh scene history' }));
    await waitFor(() => expect(listBookSceneGenerations).toHaveBeenCalledTimes(3));
  });

  it('reports a closed-panel discovery failure so the reader can expose a retry affordance', async () => {
    clientMocks.createClient.mockReturnValue(
      readerClient({
        listBookSceneGenerations: vi.fn().mockRejectedValue(new Error('History unavailable')),
      }),
    );
    const onHistoryChange = vi.fn();

    render(
      <StoryBoredScenePanel
        isOpen={false}
        bookId='book-1'
        passage={null}
        onHistoryChange={onHistoryChange}
        onClose={vi.fn()}
      />,
    );

    await waitFor(() => expect(onHistoryChange).toHaveBeenCalledWith(false, true));
  });

  it('keeps a newly selected passage ready to generate while still showing its book history', async () => {
    const completedGeneration = generation('generation-history', 'completed');
    const listBookSceneGenerations = vi.fn().mockResolvedValue([completedGeneration]);
    clientMocks.createClient.mockReturnValue(readerClient({ listBookSceneGenerations }));

    render(
      <StoryBoredScenePanel
        isOpen
        bookId='book-1'
        passage={passage}
        onHistoryChange={vi.fn()}
        onClose={vi.fn()}
      />,
    );

    await waitFor(() => expect(listBookSceneGenerations).toHaveBeenCalledWith('book-1'));
    expect(screen.getByRole('button', { name: 'Generate' })).toBeTruthy();
    expect(screen.getByRole('button', { name: /Open saved scene/ })).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Save feedback' })).toBeNull();
  });

  it('keeps a history selection detached from an unrelated restored passage', async () => {
    const restoredGeneration = {
      ...generation('generation-restored', 'completed'),
      selectedTextPreview: 'The restored passage.',
    };
    const historyGeneration = {
      ...generation('generation-history', 'completed'),
      selectedTextPreview: 'A different historical passage.',
    };
    clientMocks.createClient.mockReturnValue(
      readerClient({
        getSceneGeneration: vi.fn(async (id: string) =>
          id === restoredGeneration.id ? restoredGeneration : historyGeneration,
        ),
        listBookSceneGenerations: vi
          .fn()
          .mockResolvedValue([restoredGeneration, historyGeneration]),
      }),
    );
    const onHistoryChange = vi.fn();
    const onClose = vi.fn();

    function HistorySelectionHarness() {
      const [currentGenerationId, setCurrentGenerationId] = useState(restoredGeneration.id);
      const handleGenerationChange = useCallback(
        (nextGeneration: StoryBoredSceneGeneration | null) =>
          setCurrentGenerationId(nextGeneration?.id ?? ''),
        [],
      );
      return (
        <StoryBoredScenePanel
          isOpen
          bookId='book-1'
          passage={passage}
          generationId={currentGenerationId}
          onGenerationChange={handleGenerationChange}
          onHistoryChange={onHistoryChange}
          onClose={onClose}
        />
      );
    }

    render(<HistorySelectionHarness />);
    fireEvent.click(await screen.findByRole('button', { name: /A different historical passage/ }));

    await waitFor(() => {
      expect(screen.getAllByText('A different historical passage.')).toHaveLength(2);
    });
    expect(screen.queryByText(passage.selectedText)).toBeNull();
    expect(sessionMocks.write).not.toHaveBeenCalledWith(
      expect.objectContaining({ generationId: historyGeneration.id, passage }),
    );
  });

  it('does not let a pending history refresh override a newer row selection', async () => {
    const activeGeneration = {
      ...generation('generation-active', 'generating'),
      selectedTextPreview: 'The active passage.',
    };
    const selectedGeneration = {
      ...generation('generation-selected', 'completed'),
      selectedTextPreview: 'The scene selected during refresh.',
    };
    const replacementGeneration = {
      ...generation('generation-replacement', 'completed'),
      selectedTextPreview: 'A stale refresh replacement.',
    };
    const pendingRefresh = deferred<StoryBoredSceneGeneration[]>();
    const listBookSceneGenerations = vi
      .fn()
      .mockResolvedValueOnce([activeGeneration, selectedGeneration])
      .mockImplementationOnce(() => pendingRefresh.promise);
    clientMocks.createClient.mockReturnValue(readerClient({ listBookSceneGenerations }));

    render(
      <StoryBoredScenePanel
        isOpen
        bookId='book-1'
        passage={null}
        onGenerationChange={vi.fn()}
        onHistoryChange={vi.fn()}
        onClose={vi.fn()}
      />,
    );

    const selectedRow = await screen.findByRole('button', {
      name: /The scene selected during refresh/,
    });
    fireEvent.click(screen.getByRole('button', { name: 'Refresh scene history' }));
    fireEvent.click(selectedRow);

    await act(async () => {
      pendingRefresh.resolve([activeGeneration, replacementGeneration]);
      await pendingRefresh.promise;
    });

    await waitFor(() => {
      expect(screen.getByText('The scene selected during refresh.')).toBeTruthy();
    });
    expect(screen.queryByText('A stale refresh replacement.')).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Save feedback' })).toBeTruthy();
  });

  it('discards an expired-URL history selection after the reader passage changes', async () => {
    const expiredGeneration = {
      ...generation('generation-expired-selection', 'completed'),
      selectedTextPreview: 'The historical passage.',
      image: {
        id: 'image-expired-selection',
        generationId: 'generation-expired-selection',
        url: 'https://assets.example.test/expired-selection.png',
        urlExpiresAt: '2026-08-01T00:05:00.000Z',
        createdAt: '2026-08-01T00:00:00.000Z',
      },
    } satisfies StoryBoredSceneGeneration;
    const refreshedGeneration = {
      ...expiredGeneration,
      image: {
        ...expiredGeneration.image,
        url: 'https://assets.example.test/refreshed-selection.png',
        urlExpiresAt: '2099-08-01T00:05:00.000Z',
      },
    } satisfies StoryBoredSceneGeneration;
    const pendingRefresh = deferred<StoryBoredSceneGeneration>();
    clientMocks.createClient.mockReturnValue(
      readerClient({
        getSceneGeneration: vi.fn(() => pendingRefresh.promise),
        listBookSceneGenerations: vi.fn().mockResolvedValue([expiredGeneration]),
      }),
    );
    const onGenerationChange = vi.fn();
    const onHistoryChange = vi.fn();
    const onClose = vi.fn();
    const view = render(
      <StoryBoredScenePanel
        isOpen
        bookId='book-1'
        passage={passage}
        onGenerationChange={onGenerationChange}
        onHistoryChange={onHistoryChange}
        onClose={onClose}
      />,
    );

    fireEvent.click(await screen.findByRole('button', { name: /The historical passage/ }));
    const replacementPassage = {
      ...passage,
      selectedText: 'A newly selected passage while history refreshes.',
    };
    view.rerender(
      <StoryBoredScenePanel
        isOpen
        bookId='book-1'
        passage={replacementPassage}
        onGenerationChange={onGenerationChange}
        onHistoryChange={onHistoryChange}
        onClose={onClose}
      />,
    );

    await act(async () => {
      pendingRefresh.resolve(refreshedGeneration);
      await pendingRefresh.promise;
    });

    expect(screen.getByText(replacementPassage.selectedText)).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Generate' })).toBeTruthy();
    expect(onGenerationChange).not.toHaveBeenCalledWith(refreshedGeneration);
  });

  it('refetches a completed generation when its signed image URL has expired', async () => {
    const expiredGeneration = {
      ...generation('generation-history', 'completed'),
      image: {
        id: 'image-1',
        generationId: 'generation-history',
        url: 'https://assets.example.test/expired.png',
        urlExpiresAt: '2026-08-01T00:05:00.000Z',
        createdAt: '2026-08-01T00:00:00.000Z',
      },
    } satisfies StoryBoredSceneGeneration;
    const refreshedGeneration = {
      ...expiredGeneration,
      image: {
        ...expiredGeneration.image,
        url: 'https://assets.example.test/refreshed.png',
        urlExpiresAt: '2099-08-01T00:05:00.000Z',
      },
    } satisfies StoryBoredSceneGeneration;
    const getSceneGeneration = vi.fn().mockResolvedValue(refreshedGeneration);
    clientMocks.createClient.mockReturnValue(
      readerClient({
        getSceneGeneration,
        listBookSceneGenerations: vi.fn().mockResolvedValue([expiredGeneration]),
      }),
    );

    render(
      <StoryBoredScenePanel
        isOpen
        bookId='book-1'
        passage={null}
        onHistoryChange={vi.fn()}
        onClose={vi.fn()}
      />,
    );

    await waitFor(() => expect(getSceneGeneration).toHaveBeenCalledWith('generation-history'));
    expect((await screen.findByAltText('Generated scene')).getAttribute('src')).toBe(
      'https://assets.example.test/refreshed.png',
    );
    expect(screen.getByAltText('Generated scene').getAttribute('crossorigin')).toBe('anonymous');
  });

  it('caps consecutive signed-URL recovery attempts for a scene image', async () => {
    const initialGeneration = {
      ...generation('generation-history', 'completed'),
      image: {
        id: 'image-1',
        generationId: 'generation-history',
        url: 'https://assets.example.test/initial.png',
        urlExpiresAt: '2099-08-01T00:05:00.000Z',
        createdAt: '2026-08-01T00:00:00.000Z',
      },
    } satisfies StoryBoredSceneGeneration;
    const refreshedGeneration = {
      ...initialGeneration,
      image: {
        ...initialGeneration.image,
        url: 'https://assets.example.test/refreshed-on-error.png',
      },
    } satisfies StoryBoredSceneGeneration;
    const secondRefreshGeneration = {
      ...refreshedGeneration,
      image: {
        ...refreshedGeneration.image,
        url: 'https://assets.example.test/second-refresh.png',
      },
    } satisfies StoryBoredSceneGeneration;
    const getSceneGeneration = vi
      .fn()
      .mockResolvedValueOnce(refreshedGeneration)
      .mockResolvedValue(secondRefreshGeneration);
    clientMocks.createClient.mockReturnValue(
      readerClient({
        getSceneGeneration,
        listBookSceneGenerations: vi.fn().mockResolvedValue([initialGeneration]),
      }),
    );

    render(
      <StoryBoredScenePanel
        isOpen
        bookId='book-1'
        passage={null}
        onHistoryChange={vi.fn()}
        onClose={vi.fn()}
      />,
    );

    const initialImage = await screen.findByAltText('Generated scene');
    fireEvent.error(initialImage);
    await waitFor(() => expect(getSceneGeneration).toHaveBeenCalledTimes(1));
    const refreshedImage = await screen.findByAltText('Generated scene');
    expect(refreshedImage.getAttribute('src')).toBe(
      'https://assets.example.test/refreshed-on-error.png',
    );

    fireEvent.error(refreshedImage);
    await waitFor(() => expect(getSceneGeneration).toHaveBeenCalledTimes(2));
    const secondRefreshImage = await screen.findByAltText('Generated scene');
    expect(secondRefreshImage.getAttribute('src')).toBe(
      'https://assets.example.test/second-refresh.png',
    );

    fireEvent.error(secondRefreshImage);
    expect(await screen.findByText('Scene image unavailable')).toBeTruthy();
    expect(getSceneGeneration).toHaveBeenCalledTimes(2);
  });

  it('discards a stale image refresh after navigating away and back', async () => {
    const initialGeneration = {
      ...generation('generation-history', 'completed'),
      image: {
        id: 'image-1',
        generationId: 'generation-history',
        url: 'https://assets.example.test/initial.png',
        urlExpiresAt: '2099-08-01T00:05:00.000Z',
        createdAt: '2026-08-01T00:00:00.000Z',
      },
    } satisfies StoryBoredSceneGeneration;
    const refreshedGeneration = {
      ...initialGeneration,
      image: {
        ...initialGeneration.image,
        url: 'https://assets.example.test/stale-refresh.png',
      },
    } satisfies StoryBoredSceneGeneration;
    const pendingRefresh = deferred<StoryBoredSceneGeneration>();
    const getSceneGeneration = vi
      .fn()
      .mockResolvedValueOnce(initialGeneration)
      .mockImplementationOnce(() => pendingRefresh.promise);
    clientMocks.createClient.mockReturnValue(readerClient({ getSceneGeneration }));

    const view = render(
      <StoryBoredScenePanel
        isOpen
        passage={passage}
        generationId={initialGeneration.id}
        onGenerationChange={vi.fn()}
        onClose={vi.fn()}
      />,
    );

    const initialImage = await screen.findByAltText('Generated scene');
    fireEvent.error(initialImage);
    await waitFor(() => expect(getSceneGeneration).toHaveBeenCalledTimes(2));

    view.rerender(
      <StoryBoredScenePanel
        isOpen
        passage={{ ...passage, selectedText: 'A temporary passage.' }}
        generationId={initialGeneration.id}
        onGenerationChange={vi.fn()}
        onClose={vi.fn()}
      />,
    );
    view.rerender(
      <StoryBoredScenePanel
        isOpen
        passage={passage}
        generationId={initialGeneration.id}
        onGenerationChange={vi.fn()}
        onClose={vi.fn()}
      />,
    );

    await act(async () => {
      pendingRefresh.resolve(refreshedGeneration);
      await pendingRefresh.promise;
    });

    expect((await screen.findByAltText('Generated scene')).getAttribute('src')).toBe(
      initialGeneration.image.url,
    );
  });

  it('refetches a lazy history thumbnail when its signed URL fails', async () => {
    const historyGeneration = {
      ...generation('generation-thumbnail', 'completed'),
      selectedTextPreview: 'A scene with a lazy thumbnail.',
      image: {
        id: 'image-thumbnail',
        generationId: 'generation-thumbnail',
        url: 'https://assets.example.test/full.png',
        thumbnailUrl: 'https://assets.example.test/thumbnail.png',
        urlExpiresAt: '2099-08-01T00:05:00.000Z',
        createdAt: '2026-08-01T00:00:00.000Z',
      },
    } satisfies StoryBoredSceneGeneration;
    const refreshedGeneration = {
      ...historyGeneration,
      image: {
        ...historyGeneration.image,
        thumbnailUrl: 'https://assets.example.test/refreshed-thumbnail.png',
      },
    } satisfies StoryBoredSceneGeneration;
    const getSceneGeneration = vi.fn().mockResolvedValue(refreshedGeneration);
    clientMocks.createClient.mockReturnValue(
      readerClient({
        getSceneGeneration,
        listBookSceneGenerations: vi.fn().mockResolvedValue([historyGeneration]),
      }),
    );

    const view = render(
      <StoryBoredScenePanel
        isOpen
        bookId='book-1'
        passage={passage}
        onHistoryChange={vi.fn()}
        onClose={vi.fn()}
      />,
    );

    await screen.findByRole('button', { name: /A scene with a lazy thumbnail/ });
    const thumbnail = view.container.querySelector<HTMLImageElement>('img[loading="lazy"]');
    expect(thumbnail?.src).toBe('https://assets.example.test/thumbnail.png');
    expect(thumbnail?.crossOrigin).toBe('anonymous');
    fireEvent.error(thumbnail as HTMLImageElement);

    await waitFor(() => expect(getSceneGeneration).toHaveBeenCalledWith('generation-thumbnail'));
    expect(view.container.querySelector<HTMLImageElement>('img[loading="lazy"]')?.src).toBe(
      'https://assets.example.test/refreshed-thumbnail.png',
    );
    expect(view.container.querySelector<HTMLImageElement>('img[loading="lazy"]')?.crossOrigin).toBe(
      'anonymous',
    );
  });

  it('does not expose the previous owner generation after an account switch', async () => {
    const completedGeneration = generation('generation-1', 'completed');
    const accountAClient = readerClient({
      getSceneGeneration: vi.fn().mockResolvedValue(completedGeneration),
    });
    const accountBClient = readerClient();
    clientMocks.createClient.mockImplementation((options: { accessToken?: string }) =>
      options.accessToken === 'account-a-token' ? accountAClient : accountBClient,
    );
    const view = render(
      <StoryBoredScenePanel
        isOpen
        passage={passage}
        generationId='generation-1'
        onGenerationChange={vi.fn()}
        onClose={vi.fn()}
      />,
    );
    await screen.findAllByText('Completed');

    authMocks.current = {
      isReady: true,
      token: 'account-b-token',
      user: { id: 'account-b' } as User,
    };
    view.rerender(
      <StoryBoredScenePanel
        isOpen
        passage={passage}
        generationId='generation-1'
        onGenerationChange={vi.fn()}
        onClose={vi.fn()}
      />,
    );

    expect(screen.queryByText('Completed')).toBeNull();
    expect(screen.getByText('Choose a style and generate a scene.')).toBeTruthy();
  });

  it('discards a stale book-history response after an account switch', async () => {
    const accountAHistory = deferred<StoryBoredSceneGeneration[]>();
    const accountAClient = readerClient({
      listBookSceneGenerations: vi.fn(() => accountAHistory.promise),
    });
    const accountBClient = readerClient({
      listBookSceneGenerations: vi.fn().mockResolvedValue([]),
    });
    clientMocks.createClient.mockImplementation((options: { accessToken?: string }) =>
      options.accessToken === 'account-a-token' ? accountAClient : accountBClient,
    );
    const onHistoryChange = vi.fn();
    const view = render(
      <StoryBoredScenePanel
        isOpen
        bookId='book-1'
        passage={null}
        onHistoryChange={onHistoryChange}
        onClose={vi.fn()}
      />,
    );

    authMocks.current = {
      isReady: true,
      token: 'account-b-token',
      user: { id: 'account-b' } as User,
    };
    view.rerender(
      <StoryBoredScenePanel
        isOpen
        bookId='book-1'
        passage={null}
        onHistoryChange={onHistoryChange}
        onClose={vi.fn()}
      />,
    );
    await waitFor(() => expect(accountBClient.listBookSceneGenerations).toHaveBeenCalled());

    await act(async () => {
      accountAHistory.resolve([
        {
          ...generation('account-a-history', 'completed'),
          selectedTextPreview: 'Account A private scene',
        },
      ]);
      await accountAHistory.promise;
    });

    expect(screen.queryByRole('button', { name: /Account A private scene/ })).toBeNull();
    expect(onHistoryChange).not.toHaveBeenCalledWith(true, false);
  });

  it('discards an in-flight generation after the selected passage changes', async () => {
    const pendingGeneration = deferred<StoryBoredSceneGeneration>();
    clientMocks.createClient.mockReturnValue(
      readerClient({ createSceneGeneration: vi.fn(() => pendingGeneration.promise) }),
    );
    const onGenerationChange = vi.fn();
    const view = render(
      <StoryBoredScenePanel
        isOpen
        passage={passage}
        onGenerationChange={onGenerationChange}
        onClose={vi.fn()}
      />,
    );

    fireEvent.click(screen.getByRole('button', { name: 'Generate' }));
    const replacementPassage = {
      ...passage,
      selectedText: 'A different passage beneath a different moon.',
    };
    view.rerender(
      <StoryBoredScenePanel
        isOpen
        passage={replacementPassage}
        onGenerationChange={onGenerationChange}
        onClose={vi.fn()}
      />,
    );

    const staleGeneration = generation('stale-generation', 'queued');
    await act(async () => {
      pendingGeneration.resolve(staleGeneration);
      await pendingGeneration.promise;
    });

    expect(onGenerationChange).not.toHaveBeenCalledWith(staleGeneration);
    expect(sessionMocks.write).not.toHaveBeenCalled();
    expect(screen.queryByText('Queued')).toBeNull();
  });

  it('discards an in-flight generation after a newer history generation is restored', async () => {
    const pendingGeneration = deferred<StoryBoredSceneGeneration>();
    const historyGeneration = {
      ...generation('history-generation', 'completed'),
      selectedTextPreview: 'The newer saved scene.',
    };
    const createSceneGeneration = vi.fn(() => pendingGeneration.promise);
    clientMocks.createClient.mockReturnValue(
      readerClient({
        createSceneGeneration,
        getSceneGeneration: vi.fn().mockResolvedValue(historyGeneration),
        listBookSceneGenerations: vi.fn().mockResolvedValue([historyGeneration]),
      }),
    );
    const onGenerationChange = vi.fn();
    const view = render(
      <StoryBoredScenePanel
        isOpen
        passage={passage}
        onGenerationChange={onGenerationChange}
        onClose={vi.fn()}
      />,
    );

    const historyRow = await screen.findByRole('button', { name: /The newer saved scene/ });
    fireEvent.click(screen.getByRole('button', { name: 'Generate' }));
    expect((historyRow as HTMLButtonElement).disabled).toBe(true);

    view.rerender(
      <StoryBoredScenePanel
        isOpen
        passage={passage}
        generationId={historyGeneration.id}
        onGenerationChange={onGenerationChange}
        onClose={vi.fn()}
      />,
    );
    await waitFor(() => expect(onGenerationChange).toHaveBeenCalledWith(historyGeneration));

    const staleGeneration = generation('stale-generated-scene', 'queued');
    await act(async () => {
      pendingGeneration.resolve(staleGeneration);
      await pendingGeneration.promise;
    });

    expect(onGenerationChange).not.toHaveBeenCalledWith(staleGeneration);
    expect(screen.getByText('The newer saved scene.')).toBeTruthy();
  });

  it('discards an account-A action result after switching to account B', async () => {
    const pendingGeneration = deferred<StoryBoredSceneGeneration>();
    const accountAClient = readerClient({
      createSceneGeneration: vi.fn(() => pendingGeneration.promise),
    });
    const accountBClient = readerClient();
    clientMocks.createClient.mockImplementation((options: { accessToken?: string }) =>
      options.accessToken === 'account-a-token' ? accountAClient : accountBClient,
    );
    const onGenerationChange = vi.fn();
    const view = render(
      <StoryBoredScenePanel
        isOpen
        passage={passage}
        onGenerationChange={onGenerationChange}
        onClose={vi.fn()}
      />,
    );

    fireEvent.click(screen.getByRole('button', { name: 'Generate' }));
    authMocks.current = {
      isReady: true,
      token: 'account-b-token',
      user: { id: 'account-b' } as User,
    };
    view.rerender(
      <StoryBoredScenePanel
        isOpen
        passage={passage}
        onGenerationChange={onGenerationChange}
        onClose={vi.fn()}
      />,
    );

    const accountAResult = generation('account-a-generation', 'queued');
    await act(async () => {
      pendingGeneration.resolve(accountAResult);
      await pendingGeneration.promise;
    });

    expect(onGenerationChange).not.toHaveBeenCalledWith(accountAResult);
  });

  it('keeps a successful action result when the same user token rotates', async () => {
    const pendingGeneration = deferred<StoryBoredSceneGeneration>();
    const originalTokenClient = readerClient({
      createSceneGeneration: vi.fn(() => pendingGeneration.promise),
    });
    const rotatedTokenClient = readerClient();
    clientMocks.createClient.mockImplementation((options: { accessToken?: string }) =>
      options.accessToken === 'account-a-token' ? originalTokenClient : rotatedTokenClient,
    );
    const onGenerationChange = vi.fn();
    const view = render(
      <StoryBoredScenePanel
        isOpen
        passage={passage}
        onGenerationChange={onGenerationChange}
        onClose={vi.fn()}
      />,
    );

    fireEvent.click(screen.getByRole('button', { name: 'Generate' }));
    authMocks.current = {
      isReady: true,
      token: 'account-a-rotated-token',
      user: { id: 'account-a' } as User,
    };
    view.rerender(
      <StoryBoredScenePanel
        isOpen
        passage={passage}
        onGenerationChange={onGenerationChange}
        onClose={vi.fn()}
      />,
    );
    expect((screen.getByRole('button', { name: 'Generating' }) as HTMLButtonElement).disabled).toBe(
      true,
    );

    const successfulResult = generation('account-a-generation', 'queued');
    await act(async () => {
      pendingGeneration.resolve(successfulResult);
      await pendingGeneration.promise;
    });

    expect(onGenerationChange).toHaveBeenCalledWith(successfulResult);
  });

  it('discards an action result after session loss even when the same account signs in again', async () => {
    const pendingGeneration = deferred<StoryBoredSceneGeneration>();
    const accountAClient = readerClient({
      createSceneGeneration: vi.fn(() => pendingGeneration.promise),
    });
    clientMocks.createClient.mockReturnValue(accountAClient);
    const onGenerationChange = vi.fn();
    const view = render(
      <StoryBoredScenePanel
        isOpen
        passage={passage}
        onGenerationChange={onGenerationChange}
        onClose={vi.fn()}
      />,
    );

    fireEvent.click(screen.getByRole('button', { name: 'Generate' }));
    authMocks.current = {
      isReady: true,
      token: null,
      user: null,
    };
    view.rerender(
      <StoryBoredScenePanel
        isOpen
        passage={passage}
        onGenerationChange={onGenerationChange}
        onClose={vi.fn()}
      />,
    );
    authMocks.current = {
      isReady: true,
      token: 'account-a-new-session-token',
      user: { id: 'account-a' } as User,
    };
    view.rerender(
      <StoryBoredScenePanel
        isOpen
        passage={passage}
        onGenerationChange={onGenerationChange}
        onClose={vi.fn()}
      />,
    );

    const staleResult = generation('stale-account-a-generation', 'queued');
    await act(async () => {
      pendingGeneration.resolve(staleResult);
      await pendingGeneration.promise;
    });

    expect(onGenerationChange).not.toHaveBeenCalledWith(staleResult);
  });

  it('does not apply feedback completion to a replacement passage and generation', async () => {
    const pendingFeedback = deferred<void>();
    const firstGeneration = generation('generation-1', 'completed');
    const replacementGeneration = generation('generation-2', 'completed');
    const client = readerClient({
      getSceneGeneration: vi
        .fn()
        .mockResolvedValueOnce(firstGeneration)
        .mockResolvedValueOnce(replacementGeneration),
      submitFeedback: vi.fn(() => pendingFeedback.promise),
    });
    clientMocks.createClient.mockReturnValue(client);
    const onGenerationChange = vi.fn();
    const view = render(
      <StoryBoredScenePanel
        isOpen
        passage={passage}
        generationId='generation-1'
        onGenerationChange={onGenerationChange}
        onClose={vi.fn()}
      />,
    );
    await screen.findAllByText('Completed');

    fireEvent.click(screen.getByRole('button', { name: 'Matched' }));
    fireEvent.click(screen.getByRole('button', { name: 'Save feedback' }));
    expect(client.submitFeedback).toHaveBeenCalledWith(
      'generation-1',
      expect.objectContaining({ matchedScene: true }),
    );

    const replacementPassage = {
      ...passage,
      selectedText: 'A replacement passage for a second scene.',
    };
    view.rerender(
      <StoryBoredScenePanel
        isOpen
        passage={replacementPassage}
        generationId='generation-2'
        onGenerationChange={onGenerationChange}
        onClose={vi.fn()}
      />,
    );
    await waitFor(() => {
      expect(onGenerationChange).toHaveBeenCalledWith(replacementGeneration);
    });

    await act(async () => {
      pendingFeedback.resolve();
      await pendingFeedback.promise;
    });

    expect(screen.queryByText('Feedback saved')).toBeNull();
    expect(screen.getByRole('button', { name: 'Save feedback' })).toBeTruthy();
  });

  it('does not overlap polls or poll again after a terminal response', async () => {
    vi.useFakeTimers();
    const pendingPoll = deferred<StoryBoredSceneGeneration>();
    const initialGeneration = generation('generation-1', 'generating');
    const completedGeneration = generation('generation-1', 'completed');
    const getSceneGeneration = vi
      .fn()
      .mockResolvedValueOnce(initialGeneration)
      .mockImplementationOnce(() => pendingPoll.promise);
    clientMocks.createClient.mockReturnValue(readerClient({ getSceneGeneration }));
    const onGenerationChange = vi.fn();

    render(
      <StoryBoredScenePanel
        isOpen
        passage={passage}
        generationId='generation-1'
        onGenerationChange={onGenerationChange}
        onClose={vi.fn()}
      />,
    );
    await act(async () => {
      await Promise.resolve();
    });

    await act(async () => {
      vi.advanceTimersByTime(2000);
      await Promise.resolve();
    });
    expect(getSceneGeneration).toHaveBeenCalledTimes(2);

    await act(async () => {
      vi.advanceTimersByTime(6000);
      await Promise.resolve();
    });
    expect(getSceneGeneration).toHaveBeenCalledTimes(2);

    await act(async () => {
      pendingPoll.resolve(completedGeneration);
      await pendingPoll.promise;
    });
    expect(onGenerationChange).toHaveBeenCalledWith(completedGeneration);

    await act(async () => {
      vi.advanceTimersByTime(4000);
      await Promise.resolve();
    });
    expect(getSceneGeneration).toHaveBeenCalledTimes(2);
  });

  it('discards an old-token polling result after token rotation', async () => {
    vi.useFakeTimers();
    const stalePoll = deferred<StoryBoredSceneGeneration>();
    const currentTokenLoad = deferred<StoryBoredSceneGeneration>();
    const initialGeneration = generation('generation-1', 'generating');
    const accountAClient = readerClient({
      getSceneGeneration: vi
        .fn()
        .mockResolvedValueOnce(initialGeneration)
        .mockImplementationOnce(() => stalePoll.promise),
    });
    const rotatedClient = readerClient({
      getSceneGeneration: vi.fn(() => currentTokenLoad.promise),
    });
    clientMocks.createClient.mockImplementation((options: { accessToken?: string }) =>
      options.accessToken === 'account-a-token' ? accountAClient : rotatedClient,
    );
    const onGenerationChange = vi.fn();
    const view = render(
      <StoryBoredScenePanel
        isOpen
        passage={passage}
        generationId='generation-1'
        onGenerationChange={onGenerationChange}
        onClose={vi.fn()}
      />,
    );
    await act(async () => {
      await Promise.resolve();
    });
    expect(onGenerationChange).toHaveBeenCalledWith(initialGeneration);

    await act(async () => {
      vi.advanceTimersByTime(2000);
      await Promise.resolve();
    });
    authMocks.current = {
      isReady: true,
      token: 'account-a-rotated-token',
      user: { id: 'account-a' } as User,
    };
    view.rerender(
      <StoryBoredScenePanel
        isOpen
        passage={passage}
        generationId='generation-1'
        onGenerationChange={onGenerationChange}
        onClose={vi.fn()}
      />,
    );

    const staleResult = generation('generation-1', 'completed');
    await act(async () => {
      stalePoll.resolve(staleResult);
      await stalePoll.promise;
    });

    expect(onGenerationChange).not.toHaveBeenCalledWith(staleResult);
  });

  it('fetches and renders entitled scenes only when the panel opens', async () => {
    const getOwnedLibraryScenePack = vi.fn().mockResolvedValue(ownedScenePack('library-item-1'));
    clientMocks.createClient.mockReturnValue(readerClient({ getOwnedLibraryScenePack }));

    const view = render(
      <StoryBoredScenePanel
        isOpen={false}
        bookId='book-1'
        marketplaceLibraryItemId='library-item-1'
        marketplaceScenePack={marketplaceScenePack}
        passage={null}
        onClose={vi.fn()}
      />,
    );
    expect(getOwnedLibraryScenePack).not.toHaveBeenCalled();

    view.rerender(
      <StoryBoredScenePanel
        isOpen
        bookId='book-1'
        marketplaceLibraryItemId='library-item-1'
        marketplaceScenePack={marketplaceScenePack}
        passage={null}
        onClose={vi.fn()}
      />,
    );

    expect(await screen.findByRole('region', { name: 'Included scenes' })).toBeTruthy();
    expect((await screen.findByRole('img', { name: 'Moonlit bridge' })).getAttribute('src')).toBe(
      'https://assets.storybored.test/moonlit-bridge.webp',
    );
    expect(screen.getByRole('img', { name: 'Moonlit bridge' }).getAttribute('crossorigin')).toBe(
      'anonymous',
    );
    expect(getOwnedLibraryScenePack).toHaveBeenCalledTimes(1);
    expect(getOwnedLibraryScenePack).toHaveBeenCalledWith('library-item-1');
  });

  it('discards a stale scene-pack response after the active book and entitlement change', async () => {
    const firstResponse = deferred<StoryBoredOwnedLibraryScenePack>();
    const getOwnedLibraryScenePack = vi
      .fn()
      .mockImplementationOnce(() => firstResponse.promise)
      .mockResolvedValueOnce(
        ownedScenePack('library-item-2', {
          packId: 'scene-pack-2',
          title: 'Current entitled scene',
        }),
      );
    clientMocks.createClient.mockReturnValue(readerClient({ getOwnedLibraryScenePack }));
    const view = render(
      <StoryBoredScenePanel
        isOpen
        bookId='book-1'
        marketplaceLibraryItemId='library-item-1'
        marketplaceScenePack={marketplaceScenePack}
        passage={null}
        onClose={vi.fn()}
      />,
    );
    await waitFor(() => expect(getOwnedLibraryScenePack).toHaveBeenCalledWith('library-item-1'));

    view.rerender(
      <StoryBoredScenePanel
        isOpen
        bookId='book-2'
        marketplaceLibraryItemId='library-item-2'
        marketplaceScenePack={{ ...marketplaceScenePack, id: 'scene-pack-2' }}
        passage={null}
        onClose={vi.fn()}
      />,
    );
    expect(await screen.findByRole('img', { name: 'Current entitled scene' })).toBeTruthy();

    await act(async () => {
      firstResponse.resolve(
        ownedScenePack('library-item-1', {
          title: 'Stale entitled scene',
        }),
      );
      await firstResponse.promise;
    });

    expect(screen.queryByText('Stale entitled scene')).toBeNull();
    expect(screen.getByText('Current entitled scene')).toBeTruthy();
  });

  it('refetches the scene pack when a signed included-scene URL is expired', async () => {
    const getOwnedLibraryScenePack = vi
      .fn()
      .mockResolvedValueOnce(
        ownedScenePack('library-item-1', {
          imageUrl: 'https://assets.storybored.test/expired.webp',
          imageUrlExpiresAt: '2020-01-01T00:00:00.000Z',
        }),
      )
      .mockResolvedValueOnce(
        ownedScenePack('library-item-1', {
          imageUrl: 'https://assets.storybored.test/refreshed.webp',
          imageUrlExpiresAt: new Date(Date.now() + 60_000).toISOString(),
        }),
      );
    clientMocks.createClient.mockReturnValue(readerClient({ getOwnedLibraryScenePack }));

    render(
      <StoryBoredScenePanel
        isOpen
        bookId='book-1'
        marketplaceLibraryItemId='library-item-1'
        marketplaceScenePack={marketplaceScenePack}
        passage={null}
        onClose={vi.fn()}
      />,
    );

    await waitFor(() => expect(getOwnedLibraryScenePack).toHaveBeenCalledTimes(2));
    expect((await screen.findByRole('img', { name: 'Moonlit bridge' })).getAttribute('src')).toBe(
      'https://assets.storybored.test/refreshed.webp',
    );
  });

  it('refetches the scene pack after an included scene image fails to load', async () => {
    const getOwnedLibraryScenePack = vi
      .fn()
      .mockResolvedValueOnce(
        ownedScenePack('library-item-1', {
          imageUrl: 'https://assets.storybored.test/broken.webp',
        }),
      )
      .mockResolvedValueOnce(
        ownedScenePack('library-item-1', {
          imageUrl: 'https://assets.storybored.test/recovered.webp',
        }),
      );
    clientMocks.createClient.mockReturnValue(readerClient({ getOwnedLibraryScenePack }));

    render(
      <StoryBoredScenePanel
        isOpen
        bookId='book-1'
        marketplaceLibraryItemId='library-item-1'
        marketplaceScenePack={marketplaceScenePack}
        passage={null}
        onClose={vi.fn()}
      />,
    );

    fireEvent.error(await screen.findByRole('img', { name: 'Moonlit bridge' }));
    await waitFor(() => expect(getOwnedLibraryScenePack).toHaveBeenCalledTimes(2));
    expect((await screen.findByRole('img', { name: 'Moonlit bridge' })).getAttribute('src')).toBe(
      'https://assets.storybored.test/recovered.webp',
    );
  });

  it('does not fetch full scene data without an active scene-pack entitlement summary', async () => {
    const getOwnedLibraryScenePack = vi.fn();
    clientMocks.createClient.mockReturnValue(readerClient({ getOwnedLibraryScenePack }));

    render(
      <StoryBoredScenePanel
        isOpen
        bookId='book-1'
        marketplaceLibraryItemId='library-item-1'
        passage={null}
        onClose={vi.fn()}
      />,
    );

    await act(async () => {
      await Promise.resolve();
    });
    expect(getOwnedLibraryScenePack).not.toHaveBeenCalled();
    expect(screen.queryByRole('region', { name: 'Included scenes' })).toBeNull();
  });
});
