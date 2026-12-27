import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { SupabaseClient } from '@supabase/supabase-js';

const readerContext = vi.hoisted(() => ({ sideBarBookKey: 'book-key' }));

vi.mock('@/hooks/useTranslation', async () => {
  const { formatLearningBoredCopy } =
    await import('@/integrations/learningbored/presentation/context');
  return { useTranslation: () => formatLearningBoredCopy };
});

vi.mock('@/store/sidebarStore', () => ({
  useSidebarStore: () => ({ sideBarBookKey: readerContext.sideBarBookKey }),
}));

vi.mock('@/store/bookDataStore', () => ({
  useBookDataStore: () => ({
    getBookData: (bookKey: string) => ({
      book:
        bookKey === 'book-key-b'
          ? {
              hash: 'book-2',
              title: 'Second fictional lesson',
              author: 'B. Example',
              format: 'EPUB',
            }
          : {
              hash: 'book-1',
              title: 'Fictional systems lesson',
              author: 'A. Example',
              format: 'EPUB',
            },
    }),
  }),
}));

vi.mock('@/store/readerStore', () => ({
  useReaderStore: () => ({ getView: () => null }),
}));

import { eventDispatcher } from '@/utils/event';
import { publishLearningBoredCapture } from '@/integrations/learningbored/bridge';
import type { LearningBoredClient } from '@/integrations/learningbored/client';
import LearningBoredPanelHost from '@/integrations/learningbored/LearningBoredPanelHost';
import LearningBoredSdkClientProvider from '@/integrations/learningbored/LearningBoredSdkClientProvider';
import { createLearningBoredPreviewClient } from '@/integrations/learningbored/preview/fixtures';
import {
  LEARNINGBORED_PREVIEW_BOARD,
  LEARNINGBORED_PREVIEW_COMPREHENSION,
} from '@/integrations/learningbored/preview/study-fixtures';
import { createStudyStorage } from '@/integrations/learningbored/study-storage';
import {
  clearDeletedStudyDocument,
  reviewStudyRecovery,
} from '@/integrations/learningbored/study-document-removal';
import {
  getLearningBoredReaderSessionStorageKey,
  getLegacyLearningBoredReaderSessionStorageKey,
  readLearningBoredReaderSession,
  writeLearningBoredReaderSession,
} from '@/integrations/learningbored/session';

function createPassage(selectedText: string) {
  return {
    bookId: 'book-1',
    selectedText,
    surroundingContext: `Before ${selectedText} after`,
    contextOffset: 7,
    location: {
      version: 1 as const,
      kind: 'cfi' as const,
      bookId: 'book-1',
      cfi: 'epubcfi(/6/2!/4/2/1:0)',
      pageIndex: 0,
    },
  };
}

describe('LearningBored panel host', () => {
  const requestLock = vi.fn(async (_key: string, operation: () => unknown) => operation());
  beforeEach(() => {
    vi.stubGlobal('navigator', { locks: { request: requestLock } });
    readerContext.sideBarBookKey = 'book-key';
    localStorage.clear();
  });

  afterEach(() => {
    cleanup();
    vi.useRealTimers();
    vi.unstubAllEnvs();
    vi.unstubAllGlobals();
    requestLock.mockClear();
    localStorage.clear();
  });

  function privateReader(client: LearningBoredClient | null = null) {
    vi.stubEnv('NEXT_PUBLIC_LEARNINGBORED_DEPLOYMENT_PROFILE', 'private_beta');
    type Listener = (
      event: string,
      session: { user: { id: string }; access_token: string } | null,
    ) => void;
    let listener: Listener = vi.fn();
    const auth = {
      onAuthStateChange: (callback: Listener) => {
        listener = callback;
        return { data: { subscription: { unsubscribe: vi.fn() } } };
      },
    } as unknown as Pick<SupabaseClient['auth'], 'onAuthStateChange'>;
    const rendered = render(
      <LearningBoredSdkClientProvider auth={auth}>
        <LearningBoredPanelHost client={client} />
      </LearningBoredSdkClientProvider>,
    );
    return {
      ...rendered,
      setAccount(id: string | null) {
        act(() => {
          if (id) {
            localStorage.setItem('user', JSON.stringify({ id }));
            localStorage.setItem('token', 'token-' + id);
            listener('SIGNED_IN', { user: { id }, access_token: 'token-' + id });
          } else {
            localStorage.removeItem('user');
            localStorage.removeItem('token');
            listener('SIGNED_OUT', null);
          }
        });
      },
    };
  }

  const capture = (text: string) =>
    act(() => publishLearningBoredCapture({ bookKey: 'book-key', passage: createPassage(text) }));

  it('rechecks a queued panel write after another tab deletes the capture', async () => {
    const reader = privateReader();
    reader.setAccount('learner-a');
    capture('A private fictional passage.');
    const storage = createStudyStorage('learner-a', () => true);
    const key = getLearningBoredReaderSessionStorageKey('book-1');
    const before = storage.getItem(key);
    expect(before).toBeTruthy();
    const release = Promise.withResolvers<void>();
    requestLock.mockImplementationOnce(async (_name, operation) => {
      await release.promise;
      return operation();
    });
    fireEvent.click(screen.getByRole('button', { name: 'Close LearningBored panel' }));
    expect(storage.getItem(key)).toBe(before);
    storage.removeItem(key);
    await act(async () => release.resolve());
    expect(storage.getItem(key)).toBeNull();
  });

  it('serializes deletion with replacement and preserves a newer capture before lock acquisition', async () => {
    const reader = privateReader();
    reader.setAccount('learner-a');
    capture('An older private selection.');
    const storage = createStudyStorage('learner-a', () => true);
    const key = getLearningBoredReaderSessionStorageKey('book-1');
    const account = { revision: 1, storage, isCurrent: () => true };
    const document = { id: 'example-document', readerBookId: 'book-1' };
    const review = reviewStudyRecovery(account, document);
    const previous = storage.getItem(key)!;
    const replacement = JSON.stringify({ ...JSON.parse(previous), captureId: 'newer' });
    const lock = requestLock.mock.calls.at(-1)?.[0];
    const release = Promise.withResolvers<void>();
    requestLock.mockImplementationOnce(async (_name, operation) => {
      await release.promise;
      return operation();
    });
    const cleared = clearDeletedStudyDocument(account, document, review);
    expect(storage.getItem(key)).toBe(previous);
    expect(requestLock.mock.calls.at(-2)?.[0]).toBe(lock);
    storage.setItem(key, replacement);
    await act(async () => {
      release.resolve();
      expect(await cleared).toBe(true);
    });
    expect(storage.getItem(key)).toBe(replacement);
  });

  it('keeps new selections in memory only when private capture locking is unavailable', () => {
    vi.stubGlobal('navigator', {});
    const reader = privateReader();
    reader.setAccount('learner-a');
    capture('An unsaved private selection.');
    expect(screen.getByText('An unsaved private selection.')).toBeTruthy();
    expect(screen.getByText(/could not be saved on this device/i)).toBeTruthy();
    expect(JSON.stringify(localStorage)).not.toContain('An unsaved private selection.');
  });

  it('warns when a new capture cannot replace a saved passage and never resumes the stale one', () => {
    const first = privateReader();
    first.setAccount('learner-a');
    capture('The older passage about stars.');
    expect(screen.getByText('The older passage about stars.')).toBeTruthy();
    const write = vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => {
      throw new DOMException('Full', 'QuotaExceededError');
    });
    try {
      capture('The new passage about moons.');
      expect(screen.getByText('The new passage about moons.')).toBeTruthy();
      expect(screen.getByText(/could not be saved on this device/i)).toBeTruthy();
    } finally {
      write.mockRestore();
      first.unmount();
    }
    const next = privateReader();
    next.setAccount('learner-a');
    expect(screen.queryByText('The older passage about stars.')).toBeNull();
  });

  it.each(['automatic', 'reshaped'])(
    'keeps the same generation request after the %s layout',
    async (layout) => {
      const board = LEARNINGBORED_PREVIEW_BOARD;
      const createGeneration = vi.fn<LearningBoredClient['createGeneration']>().mockResolvedValue({
        id: 'existing',
        status: 'completed',
        board,
      });
      const client: LearningBoredClient = {
        ...createLearningBoredPreviewClient(),
        createGeneration,
        getBoardComprehension: async () => LEARNINGBORED_PREVIEW_COMPREHENSION.unanswered,
        rerenderBoard: async (_, { kind }) => ({ ...board, kind }),
      };
      const reader = privateReader(client);
      reader.setAccount('learner-a');
      const text = 'Dense particles settle.';
      // Flush the generation response and its committed storage effect. The shape
      // control can render before the lock protecting the saved kind is acquired.
      await act(async () => {
        capture(text);
      });
      const shape = await screen.findByLabelText('Board shape');
      if (layout === 'reshaped') {
        await act(async () => {
          fireEvent.change(shape, { target: { value: 'timeline' } });
        });
      }
      const storage = createStudyStorage('learner-a', () => true);
      expect(readLearningBoredReaderSession('book-1', { storage })?.kind).toBe(
        layout === 'reshaped' ? 'timeline' : board.kind,
      );
      await act(async () => {
        capture(text);
      });
      expect(createGeneration).toHaveBeenCalledTimes(2);
      const first = createGeneration.mock.calls[0]![0];
      expect(first).not.toHaveProperty('requestedBoardKind');
      expect(createGeneration.mock.calls[1]![0]).toStrictEqual(first);
    },
  );

  it('requires Board it before a saved draft can recreate study material deleted elsewhere', async () => {
    let studyDocumentExists = false;
    const createGeneration = vi.fn<LearningBoredClient['createGeneration']>(async () => {
      studyDocumentExists = true;
      throw new Error('Lost response after creation');
    });
    const client = { ...createLearningBoredPreviewClient(), createGeneration };
    const first = privateReader(client);
    first.setAccount('learner-a');
    capture('A fictional rotor spins.');
    await screen.findByRole('alert');
    expect(createGeneration).toHaveBeenCalledOnce();
    expect(studyDocumentExists).toBe(true);
    first.unmount();

    // Another device deletes the document without access to this browser's saved passage.
    studyDocumentExists = false;
    const restored = privateReader(client);
    restored.setAccount('learner-a');
    expect(screen.getByText('A fictional rotor spins.')).toBeTruthy();
    expect(studyDocumentExists).toBe(false);
    expect(createGeneration).toHaveBeenCalledOnce();
    expect(screen.getByText(/may recreate deleted study material.*1 Chalk/)).toBeTruthy();

    fireEvent.click(screen.getByRole('button', { name: 'Board it' }));
    await screen.findByRole('alert');
    expect(createGeneration).toHaveBeenCalledTimes(2);
    expect(studyDocumentExists).toBe(true);
  });

  it('does not automatically resubmit an interrupted capture when the panel reopens', () => {
    const createGeneration = vi.fn<LearningBoredClient['createGeneration']>(
      () => new Promise(() => {}),
    );
    const reader = privateReader({ ...createLearningBoredPreviewClient(), createGeneration });
    reader.setAccount('learner-a');
    capture('A fictional axle turns.');
    expect(createGeneration).toHaveBeenCalledOnce();
    fireEvent.click(screen.getByRole('button', { name: 'Close LearningBored panel' }));
    expect(createGeneration.mock.calls[0]?.[1]?.signal?.aborted).toBe(true);
    fireEvent.click(screen.getByRole('button', { name: 'Open LearningBored Board panel' }));
    expect(createGeneration).toHaveBeenCalledOnce();
    expect(screen.getByRole('button', { name: 'Board it' })).toBeTruthy();
  });

  it.each([19, 12001])('preserves the previous capture on a %i character selection', (length) => {
    const createGeneration = vi.fn<LearningBoredClient['createGeneration']>(
      () => new Promise(() => {}),
    );
    const reader = privateReader({ ...createLearningBoredPreviewClient(), createGeneration });
    reader.setAccount('learner-a');
    capture('The original selection is valid.');
    const before = JSON.stringify(localStorage);
    capture('x'.repeat(length));
    expect(createGeneration).toHaveBeenCalledOnce();
    expect(JSON.stringify(localStorage)).toBe(before);
    expect(screen.getByText('The original selection is valid.')).toBeTruthy();
  });

  it('keeps the previous capture on invalid evidence and omits overlong chapter labels from storage', () => {
    const createGeneration = vi.fn<LearningBoredClient['createGeneration']>(
      () => new Promise(() => {}),
    );
    const reader = privateReader({ ...createLearningBoredPreviewClient(), createGeneration });
    reader.setAccount('learner-a');
    const passage = createPassage('The original selection is valid.');
    const chapter = 'x'.repeat(513);
    act(() =>
      publishLearningBoredCapture({ bookKey: 'book-key', passage: { ...passage, chapter } }),
    );
    expect(createGeneration).toHaveBeenCalledOnce();
    const before = JSON.stringify(localStorage);
    expect(before).not.toContain(chapter);
    const location = { ...passage.location, sectionHref: 'x'.repeat(4097) };
    const warning = vi.fn();
    eventDispatcher.on('toast', warning);
    try {
      act(() =>
        publishLearningBoredCapture({ bookKey: 'book-key', passage: { ...passage, location } }),
      );
      expect(warning.mock.calls[0]?.[0].detail).toMatchObject({
        type: 'warning',
        message: expect.stringMatching(/not sent/i),
      });
    } finally {
      eventDispatcher.off('toast', warning);
    }
    expect(createGeneration).toHaveBeenCalledOnce();
    expect(JSON.stringify(localStorage)).toBe(before);
    expect(screen.getByText(passage.selectedText)).toBeTruthy();
  });

  it.each([20, 12000])('submits the exact %i character selection', (length) => {
    const createGeneration = vi.fn<LearningBoredClient['createGeneration']>(
      () => new Promise(() => {}),
    );
    const reader = privateReader({ ...createLearningBoredPreviewClient(), createGeneration });
    reader.setAccount('learner-a');
    const text = '🌱'.repeat(length / 2);
    capture(text);
    expect(createGeneration.mock.calls[0]?.[0].selectedText).toBe(text);
  });

  it.each([
    [409, 'insufficient_chalk', { availableChalk: 0, requiredChalk: 1 }, /balance is 0 Chalk/i],
    [
      429,
      'daily_chalk_limit_reached',
      { resetsAt: '2026-12-28T00:00:00.000Z' },
      /2026-12-28 00:00 UTC/,
    ],
  ] as const)(
    'explains %s without promising another grant',
    async (status, code, details, message) => {
      const createGeneration = vi.fn<LearningBoredClient['createGeneration']>().mockRejectedValue({
        status,
        code,
        details,
        message: 'do not echo this',
      });
      const reader = privateReader({ ...createLearningBoredPreviewClient(), createGeneration });
      reader.setAccount('learner-a');
      capture('A fictional gear spins.');
      const alert = await screen.findByRole('alert');
      expect(alert.textContent).toMatch(message);
      expect(alert.textContent).toMatch(/saved Boards and practice.*free/i);
      expect(alert.textContent).not.toMatch(/connection|do not echo/i);
      expect(createGeneration).toHaveBeenCalledOnce();
    },
  );

  it('sends one request per explicit retry even if the second response is lost', async () => {
    const createGeneration = vi
      .fn<LearningBoredClient['createGeneration']>()
      .mockRejectedValue(new Error('Lost response'));
    const reader = privateReader({ ...createLearningBoredPreviewClient(), createGeneration });
    reader.setAccount('learner-a');
    capture('A fictional gear spins.');
    await screen.findByRole('alert');
    expect(createGeneration).toHaveBeenCalledOnce();
    fireEvent.click(screen.getByRole('button', { name: 'Board it' }));
    await screen.findByRole('alert');
    expect(createGeneration).toHaveBeenCalledTimes(2);
  });

  it('keeps checking a known generation when a proxy returns an unconfirmed 404', async () => {
    vi.useFakeTimers();
    const createGeneration = vi.fn<LearningBoredClient['createGeneration']>().mockResolvedValue({
      id: 'existing',
      status: 'queued',
    });
    const getGeneration = vi
      .fn<LearningBoredClient['getGeneration']>()
      .mockRejectedValue(
        Object.assign(new Error('Unknown response'), { status: 404, code: 'http_error' }),
      );
    const retryGeneration = vi.fn<LearningBoredClient['retryGeneration']>();
    const client = {
      ...createLearningBoredPreviewClient(),
      createGeneration,
      getGeneration,
      retryGeneration,
    };
    const first = privateReader(client);
    first.setAccount('learner-a');
    await act(async () => {
      capture('A fictional wheel spins.');
    });
    first.unmount();
    const restored = privateReader(client);
    restored.setAccount('learner-a');
    await act(async () => {
      await vi.advanceTimersByTimeAsync(4000);
    });
    expect(getGeneration).toHaveBeenCalledWith('existing', expect.anything());
    expect(getGeneration).toHaveBeenCalledTimes(2);
    expect(createGeneration).toHaveBeenCalledOnce();
    expect(retryGeneration).not.toHaveBeenCalled();
  });

  it.each([false, true])(
    'retires a removed generation without clearing a newer tab’s capture (newer %s)',
    async (newer) => {
      vi.useFakeTimers();
      const createGeneration = vi.fn<LearningBoredClient['createGeneration']>().mockResolvedValue({
        id: 'existing',
        status: 'queued',
      });
      const getGeneration = vi
        .fn<LearningBoredClient['getGeneration']>()
        .mockRejectedValue(
          Object.assign(new Error('Deleted elsewhere'), { status: 404, code: 'not_found' }),
        );
      const client = { ...createLearningBoredPreviewClient(), createGeneration, getGeneration };
      const first = privateReader(client);
      first.setAccount('learner-a');
      await act(async () => {
        capture('A fictional wheel spins.');
      });
      first.unmount();
      const restored = privateReader(client);
      restored.setAccount('learner-a');
      const storage = createStudyStorage('learner-a', () => true);
      if (newer) {
        const previous = readLearningBoredReaderSession('book-1', { storage })!;
        writeLearningBoredReaderSession(
          {
            ...previous,
            captureId: 'newer',
            generationId: 'newer',
            passage: createPassage('Newer.'),
          },
          { storage },
        );
      }
      await act(async () => {
        await vi.advanceTimersByTimeAsync(8_000);
      });
      expect(getGeneration).toHaveBeenCalledOnce();
      expect(createGeneration).toHaveBeenCalledOnce();
      expect(screen.queryByText('A fictional wheel spins.')).toBeNull();
      const saved = readLearningBoredReaderSession('book-1', { storage });
      if (newer) expect(saved?.generationId).toBe('newer');
      else expect(saved).toBeNull();
    },
  );

  it('discards unowned captures and grades and waits for the private beta account', () => {
    localStorage.setItem('user', JSON.stringify({ id: 'cached' }));
    localStorage.setItem('learningbored.review-grade-outbox.v1', 'unowned grade');
    const oldKey = getLegacyLearningBoredReaderSessionStorageKey('other-book');
    localStorage.setItem(oldKey, 'older unowned capture');
    writeLearningBoredReaderSession({
      bookId: 'book-1',
      panelOpen: true,
      passage: createPassage('Unowned selection.'),
      generationId: null,
      boardId: null,
      showScaffold: true,
      kind: null,
      updatedAt: Date.now(),
    });
    const reader = privateReader();
    expect(screen.queryByText('Unowned selection.')).toBeNull();
    capture('Pending selection.');
    expect(screen.queryByText('Pending selection.')).toBeNull();
    reader.setAccount('learner-a');
    expect(screen.queryByRole('complementary')).toBeNull();
    expect(localStorage.getItem(oldKey)).toBeNull();
    expect(localStorage.getItem('learningbored.review-grade-outbox.v1')).toBeNull();
    expect(readLearningBoredReaderSession('book-1')).toBeNull();
  });

  it('resumes only for the same learner and removes all captures on switch and logout', () => {
    localStorage.setItem('unrelated', 'leave intact');
    const first = privateReader();
    first.setAccount('learner-a');
    capture('Private selection number A.');
    expect(screen.getByText('Private selection number A.')).toBeTruthy();
    expect(readLearningBoredReaderSession('book-1')).toBeNull();
    first.unmount();

    const next = privateReader();
    expect(screen.queryByText('Private selection number A.')).toBeNull();
    next.setAccount('learner-a');
    expect(screen.getByText('Private selection number A.')).toBeTruthy();
    next.setAccount('learner-b');
    expect(screen.queryByText('Private selection number A.')).toBeNull();
    expect(JSON.stringify(localStorage)).not.toContain('Private selection number A.');
    capture('Private selection number B.');
    expect(screen.getByText('Private selection number B.')).toBeTruthy();
    next.setAccount(null);
    expect(screen.queryByText('Private selection number B.')).toBeNull();
    expect(JSON.stringify(localStorage)).not.toContain('Private selection number B.');
    expect(localStorage.getItem('unrelated')).toBe('leave intact');
    next.setAccount('learner-b');
    expect(screen.queryByRole('complementary')).toBeNull();
  });

  it('drops the private panel when a different tab clears the account', () => {
    const reader = privateReader();
    reader.setAccount('learner-a');
    capture('Selection before sign-out.');
    expect(screen.getByText('Selection before sign-out.')).toBeTruthy();
    act(() => {
      localStorage.removeItem('user');
      window.dispatchEvent(new StorageEvent('storage', { key: 'user', newValue: null }));
    });
    expect(screen.queryByRole('complementary')).toBeNull();
    expect(JSON.stringify(localStorage)).not.toContain('Selection before sign-out.');
    capture('Selection after sign-out.');
    expect(screen.queryByRole('complementary')).toBeNull();
  });

  it('lets a newer tab switch owners without losing its new selection or trusting a cached id', () => {
    const reader = privateReader();
    reader.setAccount('learner-a');
    capture('The previous selection.');
    const newValue = JSON.stringify({ id: 'learner-b' });
    localStorage.setItem('user', newValue);
    writeLearningBoredReaderSession(
      {
        bookId: 'book-1',
        panelOpen: true,
        passage: createPassage('Newer selection.'),
        generationId: null,
        boardId: null,
        showScaffold: true,
        kind: null,
        updatedAt: Date.now(),
      },
      { storage: createStudyStorage('learner-b', () => true) },
    );
    act(() => {
      window.dispatchEvent(new StorageEvent('storage', { key: 'user', newValue }));
    });
    expect(screen.queryByRole('complementary')).toBeNull();
    expect(JSON.stringify(localStorage)).not.toContain('The previous selection.');
    reader.setAccount('learner-b');
    expect(screen.getByText('Newer selection.')).toBeTruthy();
  });

  it('owns one panel, replaces its capture, and restores it from a persisted close state', () => {
    const rendered = render(<LearningBoredPanelHost client={null} />);

    act(() => {
      publishLearningBoredCapture({
        bookKey: 'book-key',
        passage: createPassage('First generic selected passage.'),
      });
    });
    const panels = screen.getAllByRole('complementary', { name: 'LearningBored Board panel' });
    expect(panels).toHaveLength(1);
    expect(panels[0]?.getAttribute('data-lb-work-surface-height')).toBe('study');
    expect(panels[0]?.hasAttribute('aria-modal')).toBe(false);
    expect(screen.queryByRole('button', { name: 'Close LearningBored Board panel' })).toBeNull();
    expect(screen.getByText('First generic selected passage.')).toBeTruthy();

    act(() => {
      publishLearningBoredCapture({
        bookKey: 'book-key',
        passage: createPassage('Replacement generic selected passage.'),
      });
    });
    expect(
      screen.getAllByRole('complementary', { name: 'LearningBored Board panel' }),
    ).toHaveLength(1);
    expect(screen.queryByText('First generic selected passage.')).toBeNull();
    expect(screen.getByText('Replacement generic selected passage.')).toBeTruthy();

    fireEvent.click(screen.getByRole('button', { name: 'Close LearningBored panel' }));
    expect(screen.queryByRole('complementary', { name: 'LearningBored Board panel' })).toBeNull();
    expect(readLearningBoredReaderSession('book-1')?.panelOpen).toBe(false);

    fireEvent.click(screen.getByRole('button', { name: 'Open LearningBored Board panel' }));
    expect(screen.getByRole('complementary', { name: 'LearningBored Board panel' })).toBeTruthy();
    expect(readLearningBoredReaderSession('book-1')).toMatchObject({
      version: 2,
      generationId: null,
      boardId: null,
      showScaffold: true,
      kind: null,
      panelOpen: true,
    });

    const persistedSession = readLearningBoredReaderSession('book-1');
    expect(persistedSession).not.toBeNull();
    writeLearningBoredReaderSession({
      ...persistedSession!,
      generationId: 'generation-persisted',
      boardId: 'board-persisted',
    });
    rendered.unmount();
    render(<LearningBoredPanelHost client={null} />);
    expect(
      screen.getAllByRole('complementary', { name: 'LearningBored Board panel' }),
    ).toHaveLength(1);
    expect(screen.getByText('Replacement generic selected passage.')).toBeTruthy();
    expect(readLearningBoredReaderSession('book-1')).toMatchObject({
      generationId: 'generation-persisted',
      boardId: 'board-persisted',
      panelOpen: true,
    });
  });

  it('never carries an open Board into a different active book', () => {
    const rendered = render(<LearningBoredPanelHost client={null} />);

    act(() => {
      publishLearningBoredCapture({
        bookKey: 'book-key',
        passage: createPassage('A passage that belongs only to the first book.'),
      });
    });
    expect(screen.getByText('A passage that belongs only to the first book.')).toBeTruthy();

    act(() => {
      readerContext.sideBarBookKey = 'book-key-b';
      rendered.rerender(<LearningBoredPanelHost client={null} />);
    });

    expect(screen.queryByRole('complementary', { name: 'LearningBored Board panel' })).toBeNull();
    expect(screen.queryByText('A passage that belongs only to the first book.')).toBeNull();

    act(() => {
      readerContext.sideBarBookKey = 'book-key';
      rendered.rerender(<LearningBoredPanelHost client={null} />);
    });
    expect(screen.getByText('A passage that belongs only to the first book.')).toBeTruthy();
  });
});
