import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const readerContext = vi.hoisted(() => ({
  sideBarBookKey: 'book-key' as string | null,
  bookId: 'book-1',
}));

vi.mock('@/hooks/useTranslation', () => ({
  useTranslation: () => (message: string) => message,
}));

vi.mock('@/store/sidebarStore', () => ({
  useSidebarStore: () => ({
    sideBarBookKey: readerContext.sideBarBookKey,
    setSideBarBookKey: (key: string) => {
      readerContext.sideBarBookKey = key;
    },
  }),
}));

vi.mock('@/store/bookDataStore', () => ({
  useBookDataStore: () => ({
    getBookData: (key: string) =>
      key === 'loading'
        ? null
        : {
            book: {
              hash: key === 'other-key' ? 'book-2' : readerContext.bookId,
              title: 'Fictional systems lesson',
              author: 'A. Example',
              format: 'EPUB',
            },
          },
  }),
}));

vi.mock('@/store/readerStore', () => ({
  useReaderStore: () => ({ getView: () => null }),
}));

vi.mock('@/integrations/learningbored/LearningBoredCapturePanel', () => ({
  default: ({
    session,
    freshCapture,
    onStartReview,
    onOpenProgress,
    onSessionPatch,
    onClose,
    onClear,
  }: {
    session: { passage: { selectedText: string } };
    freshCapture: boolean;
    onSessionPatch: (patch: { generationId: string }) => void;
    onStartReview?: (documentId: string) => void;
    onOpenProgress?: (documentId: string) => void;
    onClose: () => void;
    onClear: () => void;
  }) => (
    <aside aria-label='LearningBored Board panel'>
      <span>{session.passage.selectedText}</span>
      <span>{freshCapture ? 'New capture' : 'Restored'}</span>
      <button type='button' onClick={() => pendingRetry.then(onSessionPatch)}>
        Retry
      </button>
      <button type='button' onClick={onClose}>
        Close
      </button>
      <button type='button' onClick={onClear}>
        Clear
      </button>
      <button type='button' onClick={() => onStartReview?.('document-fictional')}>
        Start review
      </button>
      <button type='button' onClick={() => onOpenProgress?.('document-fictional')}>
        Progress
      </button>
    </aside>
  ),
}));

vi.mock('@/integrations/learningbored/LearningBoredReviewPanel', () => ({
  default: ({
    documentId,
    conceptId,
    onClose,
    onOpenProgress,
  }: {
    documentId?: string;
    conceptId?: string;
    onClose: () => void;
    onOpenProgress?: (documentId: string) => void;
  }) => (
    <aside aria-label='LearningBored review panel'>
      <span>{documentId}</span>
      <span>{conceptId}</span>
      <button type='button' onClick={onClose}>
        Close review
      </button>
      <button type='button' onClick={() => documentId && onOpenProgress?.(documentId)}>
        View progress
      </button>
    </aside>
  ),
}));

vi.mock('@/integrations/learningbored/LearningBoredProgressPanel', () => ({
  default: ({
    documentId,
    onClose,
    onStartReview,
  }: {
    documentId: string;
    onClose: () => void;
    onStartReview: (documentId: string, conceptId: string) => void;
  }) => (
    <aside aria-label='LearningBored progress panel'>
      <span>{documentId}</span>
      <button type='button' onClick={onClose}>
        Close progress
      </button>
      <button type='button' onClick={() => onStartReview(documentId, 'concept-fictional')}>
        Review weak concept
      </button>
    </aside>
  ),
}));

import { publishLearningBoredCapture } from '@/integrations/learningbored/bridge';
import type { LearningBoredClient } from '@/integrations/learningbored/client';
import LearningBoredPanelHost from '@/integrations/learningbored/LearningBoredPanelHost';
import {
  clearDeletedStudyDocument,
  reviewStudyRecovery,
  subscribeToStudyDocumentRemoval,
} from '@/integrations/learningbored/study-document-removal';
import {
  getLearningBoredReaderSessionStorageKey,
  readLearningBoredReaderSession,
} from '@/integrations/learningbored/session';
import {
  createStudyStorage,
  StudyAccountContext,
} from '@/integrations/learningbored/study-storage';

let pendingRetry: Promise<{ generationId: string }>;

function passage(bookId = 'book-1', text = 'A generic fictional passage for a review host test.') {
  return {
    bookId,
    selectedText: text,
    surroundingContext: text,
    contextOffset: 0,
    location: {
      version: 1 as const,
      kind: 'cfi' as const,
      bookId,
      cfi: 'epubcfi(/6/2!/4/2/1:0)',
      pageIndex: 0,
    },
  };
}

describe('LearningBored review host', () => {
  beforeEach(() => {
    vi.stubGlobal('navigator', {
      locks: { request: async (_key: string, operation: () => unknown) => operation() },
    });
    readerContext.sideBarBookKey = 'book-key';
    readerContext.bookId = 'book-1';
    localStorage.clear();
  });

  afterEach(() => {
    cleanup();
    vi.unstubAllGlobals();
    localStorage.clear();
    vi.useRealTimers();
  });

  function privateHost() {
    const storage = createStudyStorage('current', () => true);
    const account = { revision: 1, storage, isCurrent: () => true };
    const host = render(
      <StudyAccountContext.Provider value={account}>
        <LearningBoredPanelHost client={{} as LearningBoredClient} />
      </StudyAccountContext.Provider>,
    );
    return { ...host, account, storage };
  }

  function capture(text?: string) {
    act(() =>
      publishLearningBoredCapture({ bookKey: 'book-key', passage: passage('book-1', text) }),
    );
  }

  it.each(['Close', 'Clear', 'Retry'])(
    'does not let a stale %s change another tab’s new capture before storage events arrive',
    async (action) => {
      vi.useFakeTimers();
      const key = getLearningBoredReaderSessionStorageKey('book-1');
      const retry = Promise.withResolvers<{ generationId: string }>();
      pendingRetry = retry.promise;
      const { storage } = privateHost();
      capture();
      if (action === 'Retry') fireEvent.click(screen.getByRole('button', { name: action }));
      const original = storage.getItem(key)!;
      // Another tab removes the document and explicitly captures the same passage again.
      storage.removeItem(key);
      const replacement = JSON.stringify({ ...JSON.parse(original), captureId: 'new-capture' });
      storage.setItem(key, replacement);
      if (action === 'Retry') {
        await act(async () => {
          retry.resolve({ generationId: 'deleted-generation' });
          await retry.promise;
        });
      } else {
        fireEvent.click(screen.getByRole('button', { name: action }));
      }
      expect(storage.getItem(key)).toBe(replacement);
    },
  );

  it('distinguishes identical captures in one millisecond and preserves that identity on restore', () => {
    vi.useFakeTimers();
    const { storage, unmount } = privateHost();
    const key = getLearningBoredReaderSessionStorageKey('book-1');
    capture();
    const first = storage.getItem(key)!;
    capture();
    const second = storage.getItem(key)!;
    expect(second).not.toBe(first);
    unmount();
    privateHost();
    fireEvent.click(screen.getByRole('button', { name: 'Close' }));
    expect(JSON.parse(storage.getItem(key)!)).toEqual({ ...JSON.parse(second), panelOpen: false });
  });

  it('drops the original panel on delayed deletion even when another capture already exists', () => {
    const { storage } = privateHost();
    capture('Previously removed lesson');
    const scopedKey = localStorage.key(0)!;
    const key = getLearningBoredReaderSessionStorageKey('book-1');
    const replacement = JSON.stringify({
      ...JSON.parse(storage.getItem(key)!),
      captureId: 'new-capture',
      passage: passage('book-1', 'Replacement lesson'),
    });
    storage.removeItem(key);
    storage.setItem(key, replacement);
    act(() => {
      window.dispatchEvent(new StorageEvent('storage', { key: scopedKey, newValue: null }));
    });
    expect(screen.queryByText('Previously removed lesson')).toBeNull();
    expect(storage.getItem(key)).toBe(replacement);
  });

  it('matches only the reviewed capture in local and delayed cross-tab notifications', async () => {
    const { account, storage } = privateHost();
    const doc = { id: 'document-fictional', readerBookId: 'book-1' };
    const key = getLearningBoredReaderSessionStorageKey('book-1');
    capture();
    const prior = JSON.parse(storage.getItem(key)!).captureId;
    const review = reviewStudyRecovery(account, doc);
    capture();
    const replacement = storage.getItem(key)!;
    const next = JSON.parse(replacement).captureId;
    expect(next).not.toBe(prior);
    const set = vi.spyOn(storage, 'setItem');
    const results: boolean[][] = [];
    const unsubscribe = subscribeToStudyDocumentRemoval(account, (matches) => {
      results.push([
        matches('book-1', undefined, prior),
        matches('book-1', undefined, next),
        matches('book-1', doc.id),
      ]);
    });
    await act(async () => {
      await clearDeletedStudyDocument(account, doc, review);
    });
    const [signalKey, signal] = set.mock.calls.find(([key]) => key.includes('document-removed'))!;
    expect(signal).not.toContain(prior);
    storage.setItem(signalKey, signal);
    const scoped = Array.from({ length: localStorage.length }, (_, i) => localStorage.key(i)).find(
      (key) => key && storage.matchesKey?.(key, signalKey),
    );
    storage.removeItem(signalKey);
    act(() => {
      window.dispatchEvent(new StorageEvent('storage', { key: scoped, newValue: signal }));
    });
    unsubscribe();
    expect(results).toEqual([
      [true, false, true],
      [true, false, true],
    ]);
    expect(storage.getItem(key)).toBe(replacement);
    expect(screen.getByText(passage().selectedText)).toBeTruthy();
  });

  it('keeps independent Account practice open when only a local capture was cleared', () => {
    const { account, storage } = privateHost();
    capture();
    const key = localStorage.key(0)!;
    const removed = vi.fn();
    const unsubscribe = subscribeToStudyDocumentRemoval(account, (matches) => {
      if (matches('book-1', 'document-fictional')) removed();
    });
    storage.removeItem(getLearningBoredReaderSessionStorageKey('book-1'));
    act(() => {
      window.dispatchEvent(new StorageEvent('storage', { key, newValue: null }));
    });
    unsubscribe();
    expect(screen.queryByRole('complementary')).toBeNull();
    expect(removed).not.toHaveBeenCalled();
  });

  it('signals confirmed deletion to the matching review even without saved recovery', () => {
    const { storage } = privateHost();
    capture();
    fireEvent.click(screen.getByRole('button', { name: 'Start review' }));
    storage.removeItem(getLearningBoredReaderSessionStorageKey('book-1'));
    const removeElsewhere = (owner: string, id: string) => {
      const other = createStudyStorage(owner, () => true);
      const signal = vi.spyOn(other, 'setItem').mockImplementation((key, value) => {
        createStudyStorage(owner, () => true).setItem(key, value);
        window.dispatchEvent(
          new StorageEvent('storage', { key: localStorage.key(0), newValue: value }),
        );
      });
      act(() => {
        clearDeletedStudyDocument(
          { revision: 1, storage: other, isCurrent: () => true },
          { id, readerBookId: id === 'document-fictional' ? 'book-1' : null },
        );
      });
      expect(JSON.stringify(signal.mock.calls)).not.toContain(id);
      expect(localStorage.length).toBe(0);
    };
    removeElsewhere('other', 'document-fictional');
    removeElsewhere('current', 'unrelated-document');
    expect(screen.getByText('document-fictional')).toBeTruthy();
    removeElsewhere('current', 'document-fictional');
    expect(screen.queryByRole('complementary')).toBeNull();
  });

  it('unmounts same-tab progress only for the confirmed document without recreating recovery', () => {
    const storage = createStudyStorage('current', () => true);
    const account = { revision: 1, storage, isCurrent: () => true };
    render(
      <StudyAccountContext.Provider value={account}>
        <LearningBoredPanelHost client={{} as LearningBoredClient} />
      </StudyAccountContext.Provider>,
    );
    act(() => publishLearningBoredCapture({ bookKey: 'book-key', passage: passage() }));
    fireEvent.click(screen.getByRole('button', { name: 'Progress' }));
    act(() => {
      clearDeletedStudyDocument(account, { id: 'other', readerBookId: 'book-2' });
    });
    expect(screen.getByText('document-fictional')).toBeTruthy();
    act(() => {
      clearDeletedStudyDocument(account, { id: 'document-fictional', readerBookId: 'book-1' });
    });
    expect(screen.queryByRole('complementary')).toBeNull();
    expect(localStorage.length).toBe(0);
  });

  it('drops only the removed account and book across tabs and ignores a late retry', async () => {
    const retry = Promise.withResolvers<{ generationId: string }>();
    pendingRetry = retry.promise;
    const storage = createStudyStorage('current', () => true);
    const account = { revision: 1, storage, isCurrent: () => true };
    render(
      <StudyAccountContext.Provider value={account}>
        <LearningBoredPanelHost client={null} />
      </StudyAccountContext.Provider>,
    );
    act(() => publishLearningBoredCapture({ bookKey: 'book-key', passage: passage() }));
    fireEvent.click(screen.getByRole('button', { name: 'Retry' }));
    const scopedKey = localStorage.key(0)!;
    const key = getLearningBoredReaderSessionStorageKey('book-1');
    const notify = (key: string) =>
      act(() => {
        window.dispatchEvent(new StorageEvent('storage', { key, newValue: null }));
      });
    notify(scopedKey.replace('current', 'other'));
    notify(scopedKey.replace('book-1', 'book-2'));
    expect(screen.getByRole('button', { name: 'Retry' })).toBeTruthy();

    storage.removeItem(key);
    // A previous request may finish after removal but before the storage event arrives.
    await act(async () => {
      retry.resolve({ generationId: 'generation-deleted' });
      await retry.promise;
    });
    expect(storage.getItem(key)).toBeNull();
    notify(scopedKey);
    expect(screen.queryByRole('complementary')).toBeNull();
    expect(storage.getItem(key)).toBeNull();
    // A later explicit capture is independent of the old session, even if a stale
    // notification from a different tab is delivered out of order.
    act(() => publishLearningBoredCapture({ bookKey: 'book-key', passage: passage() }));
    notify(scopedKey);
    expect(screen.getByRole('button', { name: 'Retry' })).toBeTruthy();
  });

  it('closes a detached review on scoped removal without restoring the captured passage', () => {
    const storage = createStudyStorage('current', () => true);
    const account = { revision: 1, storage, isCurrent: () => true };
    const host = () => (
      <StudyAccountContext.Provider value={account}>
        <LearningBoredPanelHost client={{} as LearningBoredClient} />
      </StudyAccountContext.Provider>
    );
    const rendered = render(host());
    act(() => publishLearningBoredCapture({ bookKey: 'book-key', passage: passage() }));
    fireEvent.click(screen.getByRole('button', { name: 'Start review' }));
    readerContext.sideBarBookKey = null;
    rendered.rerender(host());
    expect(screen.getByText('document-fictional')).toBeTruthy();
    const key = localStorage.key(0)!;
    act(() => {
      localStorage.removeItem(key);
      window.dispatchEvent(new StorageEvent('storage', { key, newValue: null }));
    });
    expect(screen.queryByRole('complementary')).toBeNull();
    expect(localStorage.length).toBe(0);
  });

  it('ignores a retry result from a replaced passage in the same book', async () => {
    const retry = Promise.withResolvers<{ generationId: string }>();
    pendingRetry = retry.promise;
    render(<LearningBoredPanelHost client={null} />);
    act(() => publishLearningBoredCapture({ bookKey: 'book-key', passage: passage() }));
    fireEvent.click(screen.getByRole('button', { name: 'Retry' }));

    const replacement = {
      ...passage(),
      selectedText: 'Second selected passage.',
      surroundingContext: 'Second selected passage.',
    };
    act(() => publishLearningBoredCapture({ bookKey: 'book-key', passage: replacement }));
    await act(async () => {
      retry.resolve({ generationId: 'generation-from-first-passage' });
      await retry.promise;
    });

    expect(readLearningBoredReaderSession('book-1')).toMatchObject({
      passage: replacement,
      generationId: null,
    });
  });

  it('keeps review mounted when the capture document becomes unavailable', () => {
    const client = {} as LearningBoredClient;
    const rendered = render(<LearningBoredPanelHost client={client} />);

    act(() => {
      publishLearningBoredCapture({ bookKey: 'book-key', passage: passage() });
    });
    fireEvent.click(screen.getByRole('button', { name: 'Start review' }));
    expect(screen.getByRole('complementary', { name: 'LearningBored review panel' })).toBeTruthy();
    expect(screen.getByText('document-fictional')).toBeTruthy();

    act(() => {
      readerContext.sideBarBookKey = null;
      rendered.rerender(<LearningBoredPanelHost client={client} />);
    });

    expect(screen.getByRole('complementary', { name: 'LearningBored review panel' })).toBeTruthy();
    expect(screen.queryByRole('complementary', { name: 'LearningBored Board panel' })).toBeNull();
  });

  function openPanel(action: string) {
    const client = {} as LearningBoredClient;
    const rendered = render(<LearningBoredPanelHost client={client} />);
    act(() => publishLearningBoredCapture({ bookKey: 'book-key', passage: passage() }));
    fireEvent.click(screen.getByRole('button', { name: action }));
    expect(screen.getByText('document-fictional')).toBeTruthy();
    return (key: string | null) => {
      readerContext.sideBarBookKey = key;
      rendered.rerender(<LearningBoredPanelHost client={client} />);
    };
  }

  it.each(['Start review', 'Progress'])('leaves %s behind on a book switch', (action) => {
    const switchTo = openPanel(action);
    switchTo('other-key');
    expect(screen.queryByRole('complementary')).toBeNull();
    switchTo('book-key');
    expect(screen.getByText('Restored')).toBeTruthy();
    expect(screen.getByText(passage().selectedText)).toBeTruthy();
    expect(screen.queryByText('document-fictional')).toBeNull();
  });

  it('ends a detached concept review as soon as another book starts loading', () => {
    const switchTo = openPanel('Progress');
    fireEvent.click(screen.getByRole('button', { name: 'Review weak concept' }));
    switchTo(null);
    expect(screen.getByText('concept-fictional')).toBeTruthy();
    switchTo('loading');
    expect(screen.queryByRole('complementary')).toBeNull();
    switchTo('book-key');
    expect(screen.getByText('Restored')).toBeTruthy();
  });

  it('drops progress and the original capture if a book key resolves to a new book', () => {
    const switchTo = openPanel('Start review');
    fireEvent.click(screen.getByRole('button', { name: 'View progress' }));
    readerContext.bookId = 'book-2';
    switchTo('book-key');
    expect(screen.queryByRole('complementary')).toBeNull();
  });

  it.each(['Start review', 'Progress'])(
    'replaces %s with a new capture in the same book',
    (action) => {
      openPanel(action);
      act(() =>
        publishLearningBoredCapture({
          bookKey: 'book-key',
          passage: passage('book-1', 'An entirely new selection.'),
        }),
      );
      expect(screen.getByText('New capture')).toBeTruthy();
      expect(screen.getByText('An entirely new selection.')).toBeTruthy();
      expect(screen.queryByText('document-fictional')).toBeNull();
    },
  );

  it('follows a capture from a second pane and restores each book independently', () => {
    const switchTo = openPanel('Progress');
    act(() =>
      publishLearningBoredCapture({
        bookKey: 'other-key',
        passage: passage('book-2', 'Another selected book.'),
      }),
    );
    expect(screen.getByText('Another selected book.')).toBeTruthy();
    expect(screen.getByText('New capture')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Start review' }));
    expect(screen.getByRole('button', { name: 'Close review' })).toBeTruthy();
    switchTo('book-key');
    expect(screen.getByText(passage().selectedText)).toBeTruthy();
    switchTo('other-key');
    expect(screen.getByText('Another selected book.')).toBeTruthy();
    expect(screen.getByText('Restored')).toBeTruthy();
  });

  it('opens progress from a completed Board and starts concept-scoped review', () => {
    const client = {} as LearningBoredClient;
    render(<LearningBoredPanelHost client={client} />);

    act(() => {
      publishLearningBoredCapture({ bookKey: 'book-key', passage: passage() });
    });
    fireEvent.click(screen.getByRole('button', { name: 'Progress' }));
    expect(
      screen.getByRole('complementary', { name: 'LearningBored progress panel' }),
    ).toBeTruthy();

    fireEvent.click(screen.getByRole('button', { name: 'Review weak concept' }));
    expect(screen.getByRole('complementary', { name: 'LearningBored review panel' })).toBeTruthy();
    expect(screen.getByText('concept-fictional')).toBeTruthy();

    fireEvent.click(screen.getByRole('button', { name: 'View progress' }));
    expect(
      screen.getByRole('complementary', { name: 'LearningBored progress panel' }),
    ).toBeTruthy();
  });
});
