import type { LearningBoredDocumentSummary } from './client';
import {
  clearLearningBoredReviewGradeOutbox,
  readLearningBoredReviewGradeOutbox,
} from './review-grade-outbox';
import {
  clearLearningBoredReaderSession,
  getLearningBoredReaderSessionStorageKey,
  getLegacyLearningBoredReaderSessionStorageKey,
} from './session';
import type { StudyAccount } from './study-storage';

type RemovedDocument = Pick<LearningBoredDocumentSummary, 'id' | 'readerBookId'>;
type RemovalListener = (matches: (bookId: string, documentId?: string) => boolean) => void;
const listeners = new WeakMap<StudyAccount, Set<RemovalListener>>();

export function subscribeToStudyDocumentRemoval(account: StudyAccount, listener: RemovalListener) {
  const local = listeners.get(account) ?? new Set<RemovalListener>();
  listeners.set(account, local);
  local.add(listener);

  // Use the existing scoped storage removal. No broadcast of account, book or document IDs.
  const onStorage = ({ key, newValue }: StorageEvent) => {
    if (!key || newValue !== null || !account.isCurrent()) return;
    listener((bookId) => {
      const sessionKey = getLearningBoredReaderSessionStorageKey(bookId);
      if (!account.storage.matchesKey?.(key, sessionKey)) return false;
      try {
        // A later explicit capture may already have replaced this recovery.
        return account.storage.getItem(sessionKey) === null;
      } catch {
        return true;
      }
    });
  };
  window.addEventListener('storage', onStorage);
  return () => {
    local.delete(listener);
    window.removeEventListener('storage', onStorage);
  };
}

/** Call only after the owner-scoped API has confirmed removal. */
export function clearDeletedStudyDocument(
  account: StudyAccount,
  document: RemovedDocument,
): boolean {
  if (!account.isCurrent()) return false;
  const { storage } = account;
  const { readerBookId, id } = document;
  if (readerBookId) clearLearningBoredReaderSession(readerBookId, account);

  // Inspect without pruning expired or malformed records we cannot attribute to this document.
  const now = Date.now();
  const grade = readLearningBoredReviewGradeOutbox(now, {
    ...storage,
    removeItem: () => {},
  });
  let verified = grade.status !== 'unavailable';
  if (grade.status === 'available' && grade.entry.occurrence.documentId === id) {
    verified =
      clearLearningBoredReviewGradeOutbox(grade.entry.request.clientRequestId, now, storage)
        .status === 'cleared';
  }
  if (!account.isCurrent()) return false;
  for (const listener of listeners.get(account) ?? []) {
    listener((bookId, documentId) => (documentId ? documentId === id : bookId === readerBookId));
  }
  try {
    return (
      verified &&
      (!readerBookId ||
        (storage.getItem(getLearningBoredReaderSessionStorageKey(readerBookId)) === null &&
          storage.getItem(getLegacyLearningBoredReaderSessionStorageKey(readerBookId)) === null))
    );
  } catch {
    return false;
  }
}
