'use client';

import React, { useCallback, useContext, useEffect, useMemo, useState } from 'react';
import { LayoutDashboard } from 'lucide-react';
import { nanoid } from 'nanoid';

import { useBookDataStore } from '@/store/bookDataStore';
import { useReaderStore } from '@/store/readerStore';
import { useSidebarStore } from '@/store/sidebarStore';
import type { Book, BookNote } from '@/types/book';
import { eventDispatcher } from '@/utils/event';
import { getLearningBoredBookId } from './book';
import { subscribeToLearningBoredCaptures } from './bridge';
import { withCaptureLock } from './capture-lock';
import type { LearningBoredClient, LearningBoredReaderDocument } from './client';
import { useLearningBoredClient } from './LearningBoredClientContext';
import LearningBoredCapturePanel from './LearningBoredCapturePanel';
import LearningBoredProgressPanel from './LearningBoredProgressPanel';
import LearningBoredReviewPanel from './LearningBoredReviewPanel';
import { isLearningBoredPrivateBetaProfile } from './private-beta-policy';
import { subscribeToStudyDocumentRemoval } from './study-document-removal';
import { CAPTURE_NOT_SENT, prepareCaptureRequest } from './capture-preflight';
import { StudyAccountContext } from './study-storage';
import { resolveLearningBoredCfiLocation } from './location';
import {
  clearLearningBoredReaderSession,
  isCurrentStudyCapture,
  readLearningBoredReaderSession,
  writeLearningBoredReaderSession,
  type LearningBoredReaderSession,
  type LearningBoredReaderSessionOptions,
} from './session';
import { createLearningBoredTemporaryHighlightCallbacks } from './source-span';
import { useLearningBoredTranslation } from './presentation/context';

interface ActiveLearningBoredPanel {
  bookKey: string;
  session: LearningBoredReaderSession;
  // Only a live Board it action can start a request. Never persist this intent.
  freshCapture: boolean;
  recoveryUnavailable?: boolean;
  pendingSave?: boolean;
  revision: number;
}

type LearningBoredPanelView = {
  source: { bookKey: string; bookId: string; captureId?: string };
  documentId: string;
} & ({ kind: 'review'; conceptId?: string } | { kind: 'progress' });

export interface LearningBoredPanelHostProps {
  /** Overrides the context in tests and in shallow application adapters. */
  client?: LearningBoredClient | null;
}

function persistSession(
  session: LearningBoredReaderSession,
  options?: LearningBoredReaderSessionOptions,
  newCapture = false,
): boolean {
  // The deleting tab can already have recaptured the passage before its event arrives.
  if (
    !newCapture &&
    options?.storage &&
    !isCurrentStudyCapture(options.storage, session.bookId, session.captureId)
  )
    return false;
  const { version: _version, ...value } = session;
  return writeLearningBoredReaderSession(value, options);
}

const LearningBoredPanelHost: React.FC<LearningBoredPanelHostProps> = (props) => {
  const account = useContext(StudyAccountContext);
  if (isLearningBoredPrivateBetaProfile() && !account) return null;
  return <StudyPanels key={account?.revision} {...props} />;
};

function captureDocument(bookKey: string, book: Book): LearningBoredReaderDocument {
  return {
    bookId: getLearningBoredBookId(bookKey, book),
    title: book.title,
    ...(book.author?.trim() ? { author: book.author.trim() } : {}),
    format: book.format,
  };
}

const StudyPanels: React.FC<LearningBoredPanelHostProps> = ({ client: clientOverride }) => {
  const account = useContext(StudyAccountContext) ?? undefined;
  const _ = useLearningBoredTranslation();
  const contextClient = useLearningBoredClient();
  const client = clientOverride === undefined ? contextClient : clientOverride;
  const { sideBarBookKey, setSideBarBookKey } = useSidebarStore();
  const { getBookData } = useBookDataStore();
  const { getView } = useReaderStore();
  const activeBookData = sideBarBookKey ? getBookData(sideBarBookKey) : null;
  const [active, setActive] = useState<ActiveLearningBoredPanel | null>(null);
  const [panelView, setPanelView] = useState<LearningBoredPanelView | null>(null);

  useEffect(() => {
    if (!account) return;
    return subscribeToStudyDocumentRemoval(account, (matches) => {
      setActive((current) =>
        current && matches(current.session.bookId, undefined, current.session.captureId)
          ? null
          : current,
      );
      setPanelView((view) =>
        view && matches(view.source.bookId, view.documentId, view.source.captureId) ? null : view,
      );
    });
  }, [account]);

  useEffect(() => {
    return subscribeToLearningBoredCaptures(({ bookKey, passage }) => {
      if (account && !account.isCurrent()) return;
      const book = getBookData(bookKey)?.book;
      const request =
        book &&
        prepareCaptureRequest(
          captureDocument(bookKey, book),
          passage,
          isLearningBoredPrivateBetaProfile(),
        );
      if (!request) {
        void eventDispatcher.dispatch('toast', {
          type: 'warning',
          message: _(CAPTURE_NOT_SENT),
          timeout: 4000,
        });
        return;
      }
      const { chapter: _chapter, ...source } = passage;
      void withCaptureLock(!!account, (available) => {
        if (account && !account.isCurrent()) return;
        const previous = available ? readLearningBoredReaderSession(passage.bookId, account) : null;
        const session: LearningBoredReaderSession = {
          version: 2,
          ...(account ? { captureId: nanoid() } : {}),
          bookId: passage.bookId,
          panelOpen: true,
          passage: request.chapter ? passage : source,
          generationId: null,
          boardId: null,
          showScaffold: previous?.showScaffold ?? true,
          kind: previous?.kind ?? null,
          updatedAt: Date.now(),
        };
        const saved = available && persistSession(session, account, true);
        // A full store can leave the replaced passage in the same slot. Never
        // remove another tab's newer capture when the write could not be verified.
        if (
          !saved &&
          account &&
          previous &&
          isCurrentStudyCapture(account.storage, session.bookId, previous.captureId)
        ) {
          clearLearningBoredReaderSession(session.bookId, account);
        }
        // Board it can come from another pane in the same Reader window.
        if (sideBarBookKey !== bookKey) setSideBarBookKey(bookKey);
        setPanelView(null);
        setActive((current) => ({
          bookKey,
          session,
          freshCapture: true,
          recoveryUnavailable: !saved,
          revision: (current?.revision ?? 0) + 1,
        }));
      });
    });
  }, [_, account, getBookData, sideBarBookKey, setSideBarBookKey]);

  const bookId =
    sideBarBookKey && activeBookData?.book
      ? getLearningBoredBookId(sideBarBookKey, activeBookData.book)
      : null;
  // A detached review can continue until the Reader selects a different book.
  const switchedBook =
    panelView !== null &&
    sideBarBookKey !== null &&
    (panelView.source.bookKey !== sideBarBookKey ||
      (bookId !== null && panelView.source.bookId !== bookId));
  useEffect(() => {
    if (switchedBook) setPanelView(null);
  }, [switchedBook]);

  useEffect(() => {
    if (!sideBarBookKey || !bookId) {
      setActive(null);
      return;
    }

    let cancelled = false;
    void withCaptureLock(!!account, (available) => {
      if (!available || cancelled || (account && !account.isCurrent())) return;
      const restored = readLearningBoredReaderSession(bookId, account);
      setActive((current) => {
        if (current?.bookKey === sideBarBookKey && current.session.bookId === bookId)
          return current;
        if (!restored?.passage) return null;
        return {
          bookKey: sideBarBookKey,
          session: restored,
          freshCapture: false,
          revision: (current?.revision ?? 0) + 1,
        };
      });
    });
    return () => {
      cancelled = true;
    };
  }, [account, bookId, sideBarBookKey]);

  // State updaters may be deferred or replayed by React. Compare and persist
  // the committed patch together inside the lock, outside the updater.
  useEffect(() => {
    if (!active?.pendingSave) return;
    const { session } = active;
    void withCaptureLock(!!account, (available) => {
      if (account && !account.isCurrent()) return;
      const saved = available && persistSession(session, account);
      setActive((current) =>
        current?.session === session
          ? { ...current, pendingSave: false, recoveryUnavailable: !saved }
          : current,
      );
    });
  }, [account, active]);

  const panelBookData = active ? getBookData(active.bookKey) : null;
  const document = useMemo<LearningBoredReaderDocument | null>(() => {
    const book = panelBookData?.book;
    if (!active || !book) return null;
    return captureDocument(active.bookKey, book);
  }, [active, panelBookData?.book]);

  const highlighter = useMemo(() => {
    const passage = active?.session.passage;
    const view = active ? getView(active.bookKey) : null;
    if (!passage || !view) return null;

    return createLearningBoredTemporaryHighlightCallbacks({
      resolveSelectedRange: () => {
        const resolution = resolveLearningBoredCfiLocation(
          passage.location,
          { bookId: passage.bookId, selectedText: passage.selectedText },
          {
            resolveCFI: (cfi) => view.resolveCFI(cfi),
            getDocument: (index) => {
              const contents = view.renderer.getContents?.() ?? [];
              return (
                contents.find((content) => content.index === index)?.doc ??
                (contents.length === 1 ? contents[0]?.doc : undefined)
              );
            },
          },
        );
        return resolution.ok ? resolution.range : null;
      },
      applyHighlight: (range) => {
        const cfi = view.getCFI(passage.location.pageIndex, range);
        if (!cfi) return;

        const now = Date.now();
        const annotation: BookNote = {
          id: `learningbored-anchor-${passage.bookId}`,
          type: 'annotation',
          cfi,
          text: range.toString(),
          style: 'underline',
          color: '#d9a83f',
          note: '',
          createdAt: now,
          updatedAt: now,
        };
        try {
          view.addAnnotation(annotation);
        } catch {
          return;
        }
        return () => {
          try {
            view.addAnnotation(annotation, true);
          } catch {}
        };
      },
    });
  }, [active?.bookKey, active?.session.passage, getView]);

  useEffect(() => () => highlighter?.clear(), [highlighter]);

  const activePassage = active?.session.passage;
  const activeRevision = active?.revision;
  const patchSession = useCallback(
    (
      patch: Partial<
        Pick<LearningBoredReaderSession, 'generationId' | 'boardId' | 'showScaffold' | 'kind'>
      >,
    ) => {
      setActive((current) => {
        // An earlier panel's retry can finish after a new capture in the same book.
        if (
          !current ||
          current.revision !== activeRevision ||
          current.session.passage !== activePassage
        ) {
          return current;
        }
        const session = { ...current.session, ...patch, updatedAt: Date.now() };
        return { ...current, session, pendingSave: true };
      });
    },
    [activePassage, activeRevision],
  );

  const setPanelOpen = useCallback(
    (panelOpen: boolean) => {
      setActive((current) => {
        if (!current || current.session.passage !== activePassage) return current;
        const session = { ...current.session, panelOpen, updatedAt: Date.now() };
        return {
          ...current,
          session,
          freshCapture: false,
          pendingSave: true,
        };
      });
    },
    [activePassage],
  );

  const activeCaptureId = active?.session.captureId;
  const clearPanel = useCallback(() => {
    if (!activePassage) return;
    const { bookId } = activePassage;
    void withCaptureLock(!!account, (available) => {
      if (
        available &&
        (!account || isCurrentStudyCapture(account.storage, bookId, activeCaptureId))
      ) {
        clearLearningBoredReaderSession(bookId, account);
      }
    });
    setActive((current) =>
      current?.session.passage === activePassage && current.session.captureId === activeCaptureId
        ? null
        : current,
    );
    highlighter?.clear();
  }, [account, activeCaptureId, activePassage, highlighter]);

  // Do not display the old document during the render before the effects run.
  if (switchedBook) return null;

  if (panelView?.kind === 'review' && client) {
    return (
      <LearningBoredReviewPanel
        client={client}
        documentId={panelView.documentId}
        {...(panelView.conceptId ? { conceptId: panelView.conceptId } : {})}
        onClose={() => setPanelView(null)}
        onOpenProgress={(documentId) =>
          setPanelView({ kind: 'progress', source: panelView.source, documentId })
        }
      />
    );
  }

  if (panelView?.kind === 'progress' && client) {
    return (
      <LearningBoredProgressPanel
        client={client}
        documentId={panelView.documentId}
        onClose={() => setPanelView(null)}
        onStartReview={(documentId, conceptId) =>
          setPanelView({ kind: 'review', source: panelView.source, documentId, conceptId })
        }
      />
    );
  }

  if (
    !active?.session.passage ||
    active.bookKey !== sideBarBookKey ||
    active.session.bookId !== bookId
  )
    return null;

  if (!active.session.panelOpen) {
    return (
      <button
        type='button'
        className='btn btn-primary relative z-10 h-12 min-h-12 w-full shrink-0 rounded-none p-0 sm:h-12 sm:w-12'
        aria-label={_('Open LearningBored Board panel')}
        title={_('Open LearningBored Board panel')}
        onClick={() => setPanelOpen(true)}
      >
        <LayoutDashboard className='size-5' />
      </button>
    );
  }

  const source = {
    bookKey: active.bookKey,
    bookId: active.session.bookId,
    captureId: active.session.captureId,
  };
  return (
    <LearningBoredCapturePanel
      key={`${active.bookKey}:${active.revision}`}
      isOpen={true}
      freshCapture={active.freshCapture}
      recoveryUnavailable={active.recoveryUnavailable}
      session={active.session}
      document={document}
      client={client}
      onClose={() => setPanelOpen(false)}
      onClear={clearPanel}
      onStartReview={(documentId) => setPanelView({ kind: 'review', source, documentId })}
      onOpenProgress={(documentId) => setPanelView({ kind: 'progress', source, documentId })}
      onSessionPatch={patchSession}
      onSourceSpanEnter={highlighter?.show}
      onSourceSpanLeave={highlighter?.clear}
    />
  );
};

export default LearningBoredPanelHost;
