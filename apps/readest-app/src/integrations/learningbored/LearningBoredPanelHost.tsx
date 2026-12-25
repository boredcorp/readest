'use client';

import React, { useCallback, useContext, useEffect, useMemo, useState } from 'react';
import { LayoutDashboard } from 'lucide-react';

import { useBookDataStore } from '@/store/bookDataStore';
import { useReaderStore } from '@/store/readerStore';
import { useSidebarStore } from '@/store/sidebarStore';
import type { BookNote } from '@/types/book';
import { getLearningBoredBookId } from './book';
import { subscribeToLearningBoredCaptures } from './bridge';
import type { LearningBoredClient, LearningBoredReaderDocument } from './client';
import { useLearningBoredClient } from './LearningBoredClientContext';
import LearningBoredCapturePanel from './LearningBoredCapturePanel';
import LearningBoredProgressPanel from './LearningBoredProgressPanel';
import LearningBoredReviewPanel, {
  type LearningBoredReviewOutboxStore,
} from './LearningBoredReviewPanel';
import { isLearningBoredPrivateBetaProfile } from './private-beta-policy';
import { subscribeToStudyDocumentRemoval } from './study-document-removal';
import { StudyAccountContext } from './study-storage';
import {
  clearLearningBoredReviewGradeOutbox,
  readLearningBoredReviewGradeOutbox,
  writeLearningBoredReviewGradeOutbox,
} from './review-grade-outbox';
import { resolveLearningBoredCfiLocation } from './location';
import {
  clearLearningBoredReaderSession,
  getLearningBoredReaderSessionStorageKey,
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
  revision: number;
}

type LearningBoredPanelView =
  | { kind: 'review'; bookId: string; documentId: string; conceptId?: string }
  | { kind: 'progress'; bookId: string; documentId: string };

export interface LearningBoredPanelHostProps {
  /** Overrides the context in tests and in shallow application adapters. */
  client?: LearningBoredClient | null;
}

function persistSession(
  session: LearningBoredReaderSession,
  options?: LearningBoredReaderSessionOptions,
  newCapture = false,
): void {
  // A late response can precede the other tab's storage event. Only an explicit capture
  // may create a new private recovery after the previous one has been removed.
  if (!newCapture && options?.storage) {
    try {
      if (options.storage.getItem(getLearningBoredReaderSessionStorageKey(session.bookId)) === null)
        return;
    } catch {
      return;
    }
  }
  const { version: _version, ...value } = session;
  writeLearningBoredReaderSession(value, options);
}

const LearningBoredPanelHost: React.FC<LearningBoredPanelHostProps> = (props) => {
  const account = useContext(StudyAccountContext);
  if (isLearningBoredPrivateBetaProfile() && !account) return null;
  return <StudyPanels key={account?.revision} {...props} />;
};

const StudyPanels: React.FC<LearningBoredPanelHostProps> = ({ client: clientOverride }) => {
  const account = useContext(StudyAccountContext) ?? undefined;
  const outboxStore = useMemo<LearningBoredReviewOutboxStore | undefined>(() => {
    if (!account) return undefined;
    return {
      read: () => readLearningBoredReviewGradeOutbox(Date.now(), account.storage),
      write: (entry) => writeLearningBoredReviewGradeOutbox(entry, Date.now(), account.storage),
      clear: (id) => clearLearningBoredReviewGradeOutbox(id, Date.now(), account.storage),
    };
  }, [account]);
  const _ = useLearningBoredTranslation();
  const contextClient = useLearningBoredClient();
  const client = clientOverride === undefined ? contextClient : clientOverride;
  const { sideBarBookKey } = useSidebarStore();
  const { getBookData } = useBookDataStore();
  const { getView } = useReaderStore();
  const activeBookData = sideBarBookKey ? getBookData(sideBarBookKey) : null;
  const [active, setActive] = useState<ActiveLearningBoredPanel | null>(null);
  const [panelView, setPanelView] = useState<LearningBoredPanelView | null>(null);

  useEffect(() => {
    if (!account) return;
    return subscribeToStudyDocumentRemoval(account, (matches) => {
      setActive((current) => (current && matches(current.session.bookId) ? null : current));
      setPanelView((view) => (view && matches(view.bookId, view.documentId) ? null : view));
    });
  }, [account]);

  useEffect(() => {
    return subscribeToLearningBoredCaptures(({ bookKey, passage }) => {
      if (account && !account.isCurrent()) return;
      const previous = readLearningBoredReaderSession(passage.bookId, account);
      const session: LearningBoredReaderSession = {
        version: 2,
        bookId: passage.bookId,
        panelOpen: true,
        passage,
        generationId: null,
        boardId: null,
        showScaffold: previous?.showScaffold ?? true,
        kind: previous?.kind ?? null,
        updatedAt: Date.now(),
      };
      persistSession(session, account, true);
      setActive((current) => ({
        bookKey,
        session,
        revision: (current?.revision ?? 0) + 1,
      }));
    });
  }, [account]);

  const bookId =
    sideBarBookKey && activeBookData?.book
      ? getLearningBoredBookId(sideBarBookKey, activeBookData.book)
      : null;
  useEffect(() => {
    if (!sideBarBookKey || !bookId) {
      setActive(null);
      return;
    }

    setActive((current) => {
      if (current?.bookKey === sideBarBookKey) return current;
      const restored = readLearningBoredReaderSession(bookId, account);
      if (!restored?.passage) return null;
      return {
        bookKey: sideBarBookKey,
        session: restored,
        revision: (current?.revision ?? 0) + 1,
      };
    });
  }, [account, bookId, sideBarBookKey]);

  const panelBookData = active ? getBookData(active.bookKey) : null;
  const document = useMemo<LearningBoredReaderDocument | null>(() => {
    const book = panelBookData?.book;
    if (!active || !book) return null;
    return {
      bookId: active.session.bookId,
      title: book.title,
      ...(book.author?.trim() ? { author: book.author.trim() } : {}),
      format: book.format,
    };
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
        persistSession(session, account);
        return { ...current, session };
      });
    },
    [account, activePassage, activeRevision],
  );

  const setPanelOpen = useCallback(
    (panelOpen: boolean) => {
      setActive((current) => {
        if (!current) return current;
        const session = { ...current.session, panelOpen, updatedAt: Date.now() };
        persistSession(session, account);
        return { ...current, session };
      });
    },
    [account],
  );

  const clearPanel = useCallback(() => {
    setActive((current) => {
      if (current) clearLearningBoredReaderSession(current.session.bookId, account);
      return null;
    });
    highlighter?.clear();
  }, [account, highlighter]);

  if (panelView?.kind === 'review' && client) {
    return (
      <LearningBoredReviewPanel
        client={client}
        outboxStore={outboxStore}
        documentId={panelView.documentId}
        {...(panelView.conceptId ? { conceptId: panelView.conceptId } : {})}
        onClose={() => setPanelView(null)}
        onOpenProgress={(documentId) =>
          setPanelView({ kind: 'progress', bookId: panelView.bookId, documentId })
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
          setPanelView({ kind: 'review', bookId: panelView.bookId, documentId, conceptId })
        }
      />
    );
  }

  if (!active?.session.passage) return null;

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

  return (
    <LearningBoredCapturePanel
      key={`${active.bookKey}:${active.revision}`}
      isOpen={true}
      session={active.session}
      document={document}
      client={client}
      onClose={() => setPanelOpen(false)}
      onClear={clearPanel}
      onStartReview={(documentId) =>
        setPanelView({ kind: 'review', bookId: active.session.bookId, documentId })
      }
      onOpenProgress={(documentId) =>
        setPanelView({ kind: 'progress', bookId: active.session.bookId, documentId })
      }
      onSessionPatch={patchSession}
      onSourceSpanEnter={highlighter?.show}
      onSourceSpanLeave={highlighter?.clear}
    />
  );
};

export default LearningBoredPanelHost;
