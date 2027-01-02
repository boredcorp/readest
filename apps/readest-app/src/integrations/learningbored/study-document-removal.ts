import { Sha256 } from '@aws-crypto/sha256-js';
import { withCaptureLock } from './capture-lock';
import type { LearningBoredDocumentSummary } from './client';
import { createAccountGradeOutbox } from './review-grade-outbox';
import {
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

// Panel state can change during DELETE. Only a new capture replaces its identity.
// For pre-identity or malformed records compare the exact stored value instead.
function recoveryIdentity(raw: string | null) {
  if (raw === null) return null;
  try {
    const data: unknown = JSON.parse(raw);
    if (
      data &&
      typeof data === 'object' &&
      'captureId' in data &&
      typeof data.captureId === 'string' &&
      data.captureId
    ) {
      return fingerprint(data.captureId);
    }
  } catch {
    // An unreadable record still needs to be removed if unchanged.
  }
  return 'legacy-' + fingerprint(raw);
}

export function reviewStudyRecovery(account: StudyAccount, { readerBookId }: RemovedDocument) {
  if (!readerBookId) return [];
  try {
    return [
      getLearningBoredReaderSessionStorageKey(readerBookId),
      getLegacyLearningBoredReaderSessionStorageKey(readerBookId),
    ].map((key) => ({ key, identity: recoveryIdentity(account.storage.getItem(key)) }));
  } catch {
    return null;
  }
}

// Use the same scoped match in this window and when a storage event arrives later.
function removalMatch(account: StudyAccount, signal: string): Parameters<RemovalListener>[0] {
  const [document, book, removedCapture] = signal.split(':');
  return (bookId, documentId, captureId) => {
    if (documentId) return fingerprint(documentId) === document;
    if (fingerprint(bookId) !== book) return false;
    if (removedCapture && captureId) return fingerprint(captureId) === removedCapture;
    return !isCurrentStudyCapture(account.storage, bookId, captureId);
  };
}

export function subscribeToStudyDocumentRemoval(account: StudyAccount, listener: RemovalListener) {
  const local = listeners.get(account) ?? new Set<RemovalListener>();
  listeners.set(account, local);
  local.add(listener);

  const onStorage = ({ key, newValue }: StorageEvent) => {
    if (!key || !account.isCurrent()) return;
    if (account.storage.matchesKey?.(key, REMOVAL_SIGNAL)) {
      if (!newValue) return;
      listener(removalMatch(account, newValue));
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
export async function clearDeletedStudyDocument(
  account: StudyAccount,
  document: RemovedDocument,
  reviewed = reviewStudyRecovery(account, document),
): Promise<boolean> {
  if (!account.isCurrent()) return false;
  const { storage } = account;
  const { readerBookId, id } = document;
  let cleared = reviewed !== null;
  const captureCleanup = withCaptureLock(true, (available) => {
    if (!account.isCurrent()) {
      cleared = false;
      return;
    }
    for (const { key, identity } of reviewed ?? []) {
      if (identity === null) continue;
      if (!available) {
        cleared = false;
        break;
      }
      try {
        if (recoveryIdentity(storage.getItem(key)) !== identity) continue;
        storage.removeItem(key);
        if (recoveryIdentity(storage.getItem(key)) === identity) cleared = false;
      } catch {
        cleared = false;
      }
    }

    if (!account.isCurrent()) {
      cleared = false;
      return;
    }
    const removedCapture = reviewed?.[0]?.identity ?? '';
    const signal = `${fingerprint(id)}:${readerBookId ? fingerprint(readerBookId) : ''}:${removedCapture}`;
    const matches = removalMatch(account, signal);
    for (const listener of listeners.get(account) ?? []) {
      listener(matches);
    }
    try {
      // Account practice also works without a saved capture. Send an ephemeral scoped
      // signal in that case too, without storing content or raw document identifiers.
      storage.setItem(REMOVAL_SIGNAL, signal);
      storage.removeItem(REMOVAL_SIGNAL);
    } catch {
      cleared = false;
    }
  });
  const gradeCleanup = createAccountGradeOutbox(storage).clearDocument(id);
  await captureCleanup;
  return (await gradeCleanup).status === 'cleared' && account.isCurrent() && cleared;
}
