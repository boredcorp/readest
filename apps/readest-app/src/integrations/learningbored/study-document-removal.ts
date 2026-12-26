import { Sha256 } from '@aws-crypto/sha256-js';
import type { LearningBoredDocumentSummary } from './client';
import {
  clearLearningBoredReviewGradeOutbox,
  readLearningBoredReviewGradeOutbox,
} from './review-grade-outbox';
import {
  clearLearningBoredReaderSession,
  getLearningBoredReaderSessionStorageKey,
  getLegacyLearningBoredReaderSessionStorageKey,
  isCurrentStudyCapture,
} from './session';
import type { StudyAccount } from './study-storage';

type RemovedDocument = Pick<LearningBoredDocumentSummary, 'id' | 'readerBookId'>;
type RemovalListener = (
  matches: (bookId: string, documentId?: string, captureId?: string) => boolean,
) => void;
const listeners = new WeakMap<StudyAccount, Set<RemovalListener>>();
const REMOVAL_SIGNAL = 'learningbored.document-removed.v1';

function fingerprint(id: string) {
  const hash = new Sha256();
  hash.update(id);
  return Array.from(hash.digestSync(), (byte) => byte.toString(16).padStart(2, '0')).join('');
}

export function subscribeToStudyDocumentRemoval(account: StudyAccount, listener: RemovalListener) {
  const local = listeners.get(account) ?? new Set<RemovalListener>();
  listeners.set(account, local);
  local.add(listener);

  const onStorage = ({ key, newValue }: StorageEvent) => {
    if (!key || !account.isCurrent()) return;
    if (account.storage.matchesKey?.(key, REMOVAL_SIGNAL)) {
      if (!newValue) return;
      const [document, book] = newValue.split(':');
      listener((bookId, documentId, captureId) =>
        documentId
          ? fingerprint(documentId) === document
          : fingerprint(bookId) === book &&
            !isCurrentStudyCapture(account.storage, bookId, captureId),
      );
      return;
    }

    listener((bookId, documentId, captureId) => {
      // Account practice has no capture. Only an explicit document removal can close it.
      if (documentId && (!captureId || newValue !== null)) return false;
      const sessionKey = getLearningBoredReaderSessionStorageKey(bookId);
      if (!account.storage.matchesKey?.(key, sessionKey)) return false;
      return !isCurrentStudyCapture(account.storage, bookId, captureId);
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
    // Account practice also works without a saved capture. Send an ephemeral scoped
    // signal in that case too, without storing content or raw document identifiers.
    storage.setItem(
      REMOVAL_SIGNAL,
      `${fingerprint(id)}:${readerBookId ? fingerprint(readerBookId) : ''}`,
    );
    storage.removeItem(REMOVAL_SIGNAL);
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
