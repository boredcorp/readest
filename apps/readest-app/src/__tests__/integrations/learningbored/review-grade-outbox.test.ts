import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import type {
  LearningBoredDueReviewItem,
  LearningBoredSubmitReviewGradeInput,
} from '@/integrations/learningbored/client';
import {
  clearLearningBoredReviewGradeOutbox,
  createAccountGradeOutbox,
  createLearningBoredReviewGradeOutboxEntry,
  readLearningBoredReviewGradeOutbox,
  writeLearningBoredReviewGradeOutbox,
} from '@/integrations/learningbored/review-grade-outbox';
import { createStudyStorage } from '@/integrations/learningbored/study-storage';
import { clearDeletedStudyDocument } from '@/integrations/learningbored/study-document-removal';
import {
  getLearningBoredReaderSessionStorageKey,
  getLegacyLearningBoredReaderSessionStorageKey,
} from '@/integrations/learningbored/session';

const NOW = Date.parse('2026-08-02T12:00:00.000Z');
const SEVEN_DAYS_MS = 7 * 24 * 60 * 60 * 1_000;

function dueItem(): LearningBoredDueReviewItem {
  return {
    recallItem: {
      id: 'recall-fictional',
      documentId: 'document-fictional',
      kind: 'short_answer',
      stem: 'Which fictional component moves?',
      conceptIds: ['concept-fictional'],
    },
    reviewState: {
      state: 'new',
      dueAt: null,
      reps: 0,
      lapses: 0,
      overdueDays: 0,
    },
    intervalPreviews: {
      again: { intervalSeconds: 60, intervalDays: 0, dueAt: '2026-08-02T12:01:00.000Z' },
      hard: { intervalSeconds: 600, intervalDays: 0, dueAt: '2026-08-02T12:10:00.000Z' },
      good: { intervalSeconds: 86_400, intervalDays: 1, dueAt: '2026-08-03T12:00:00.000Z' },
      easy: {
        intervalSeconds: 604_800,
        intervalDays: 7,
        dueAt: '2026-08-09T12:00:00.000Z',
      },
    },
    source: {
      documentTitle: 'Fictional mechanics notes',
      chapter: null,
      pageLabel: null,
      passageId: 'passage-fictional',
    },
  };
}

function request(clientRequestId = 'request-fictional'): LearningBoredSubmitReviewGradeInput {
  return {
    clientRequestId,
    recallItemId: 'recall-fictional',
    reviewOccurrence: { state: 'new', dueAt: null, reps: 0, lapses: 0 },
    grade: 'good',
    elapsedMs: 420,
    answeredOptionId: 'choice-2',
  };
}

describe('LearningBored review grade outbox', () => {
  beforeEach(() => localStorage.clear());

  afterEach(() => {
    localStorage.clear();
    vi.unstubAllGlobals();
  });

  function installLocks() {
    let tail = Promise.resolve();
    const request = vi.fn((_name: string, operation: () => unknown) => {
      const current = tail.then(operation);
      tail = current.then(() => {});
      return current;
    });
    vi.stubGlobal('navigator', { locks: { request } });
    return request;
  }

  it('serializes competing reservations, pruning and late clears across tabs', async () => {
    const lock = installLocks();
    const storage = () => createStudyStorage('current', () => true);
    const first = createAccountGradeOutbox(storage());
    const second = createAccountGradeOutbox(storage());
    const a = createLearningBoredReviewGradeOutboxEntry(dueItem(), undefined, request('a'));
    const b = createLearningBoredReviewGradeOutboxEntry(dueItem(), undefined, request('b'));
    storage().setItem('learningbored.review-grade-outbox.v1', '{');
    const attempts = [first.read(), first.write(a), second.write(b)];
    expect(storage().getItem('learningbored.review-grade-outbox.v1')).toBe('{');
    expect(await Promise.all(attempts)).toEqual([
      { status: 'empty' },
      { status: 'stored' },
      { status: 'conflict', entry: a },
    ]);
    expect(await second.write(a)).toEqual({ status: 'stored' });
    expect(await first.clear('a')).toEqual({ status: 'cleared' });
    expect(await second.write(b)).toEqual({ status: 'stored' });
    expect(await first.clear('a')).toEqual({ status: 'conflict', entry: b });
    expect(await first.clearDocument('other')).toEqual({ status: 'cleared' });
    expect(await second.read()).toEqual({ status: 'available', entry: b });
    expect(lock).toHaveBeenCalledTimes(9);
    expect(new Set(lock.mock.calls.map(([name]) => name)).size).toBe(1);
  });

  it('fails closed without exclusive access or if the owner changed while waiting', async () => {
    let current = true;
    const storage = createStudyStorage('current', () => current);
    const outbox = createAccountGradeOutbox(storage);
    const entry = createLearningBoredReviewGradeOutboxEntry(dueItem(), undefined, request());
    vi.stubGlobal('navigator', {});
    expect(await outbox.write(entry)).toEqual({ status: 'unavailable' });
    const lock = installLocks();
    lock.mockRejectedValueOnce(new Error('blocked'));
    expect(await outbox.write(entry)).toEqual({ status: 'unavailable' });
    const queued = outbox.write(entry);
    current = false;
    expect(await queued).toEqual({ status: 'unavailable' });
    current = true;
    expect(await outbox.read()).toEqual({ status: 'empty' });
  });

  it('clears only the deleted document’s recovery and grade for the current account', async () => {
    installLocks();
    const isCurrent = () => true;
    const storage = createStudyStorage('current', isCurrent);
    const other = createStudyStorage('other', isCurrent);
    const account = { revision: 1, storage, isCurrent };
    const document = { id: 'document-fictional', readerBookId: 'book:1' };
    const key = getLearningBoredReaderSessionStorageKey(document.readerBookId);
    const legacy = getLegacyLearningBoredReaderSessionStorageKey(document.readerBookId);
    const unrelated = getLearningBoredReaderSessionStorageKey('book:2');
    const entry = createLearningBoredReviewGradeOutboxEntry(dueItem(), undefined, request());
    for (const owner of [storage, other]) {
      owner.setItem(key, 'capture');
      owner.setItem(legacy, 'legacy');
      owner.setItem(unrelated, 'keep');
      expect(writeLearningBoredReviewGradeOutbox(entry, Date.now(), owner).status).toBe('stored');
    }

    expect(await clearDeletedStudyDocument(account, document)).toBe(true);
    expect(storage.getItem(key)).toBeNull();
    expect(storage.getItem(legacy)).toBeNull();
    expect(storage.getItem(unrelated)).toBe('keep');
    expect(readLearningBoredReviewGradeOutbox(Date.now(), storage).status).toBe('empty');
    expect(other.getItem(key)).toBe('capture');
    expect(other.getItem(legacy)).toBe('legacy');
    expect(readLearningBoredReviewGradeOutbox(Date.now(), other)).toEqual({
      status: 'available',
      entry,
    });
  });

  it.each(['document-fictional', 'another-document'])(
    'checks ownership before cleaning up an expired grade on deletion of %s',
    async (id) => {
      installLocks();
      const isCurrent = () => true;
      const storage = createStudyStorage('current', isCurrent);
      const other = createStudyStorage('other', isCurrent);
      const key = 'learningbored.review-grade-outbox.v1';
      const created = Date.now() - SEVEN_DAYS_MS;
      const entry = createLearningBoredReviewGradeOutboxEntry(
        dueItem(),
        undefined,
        request(),
        created,
      );
      for (const owner of [storage, other]) {
        expect(writeLearningBoredReviewGradeOutbox(entry, created, owner).status).toBe('stored');
      }
      const original = storage.getItem(key);
      expect(original).toBeTruthy();
      const account = { revision: 1, storage, isCurrent };
      expect(await clearDeletedStudyDocument(account, { id, readerBookId: null })).toBe(true);
      expect(storage.getItem(key)).toBe(id === entry.occurrence.documentId ? null : original);
      expect(other.getItem(key)).toBe(original);
    },
  );

  it('preserves unattributable grades and reports unsuccessful removal', async () => {
    installLocks();
    const storage = createStudyStorage('current', () => true);
    const key = 'learningbored.review-grade-outbox.v1';
    const entry = createLearningBoredReviewGradeOutboxEntry(dueItem(), undefined, request());
    const outbox = createAccountGradeOutbox(storage);
    for (const raw of ['{', JSON.stringify({ ...entry, documentScope: 'another-document' })]) {
      storage.setItem(key, raw);
      expect(await outbox.clearDocument(entry.occurrence.documentId)).toEqual({
        status: 'unavailable',
      });
      expect(storage.getItem(key)).toBe(raw);
    }
    storage.setItem(key, JSON.stringify(entry));
    const blocked = createAccountGradeOutbox({ ...storage, removeItem: () => {} });
    expect(await blocked.clearDocument(entry.occurrence.documentId)).toEqual({
      status: 'unavailable',
    });
    expect(storage.getItem(key)).toBe(JSON.stringify(entry));
  });

  it('keeps an unrelated grade and rejects stale or unverifiable cleanup', async () => {
    installLocks();
    const storage = createStudyStorage('current', () => true);
    const account = { revision: 1, storage, isCurrent: () => true };
    const entry = createLearningBoredReviewGradeOutboxEntry(dueItem(), undefined, request());
    expect(writeLearningBoredReviewGradeOutbox(entry, Date.now(), storage).status).toBe('stored');
    const key = getLearningBoredReaderSessionStorageKey('book-a');
    storage.setItem(key, 'capture');
    const document = { id: 'document-other', readerBookId: 'book-a' };
    expect(await clearDeletedStudyDocument({ ...account, isCurrent: () => false }, document)).toBe(
      false,
    );
    expect(storage.getItem(key)).toBe('capture');
    const blocked = { ...account, storage: { ...storage, removeItem: () => {} } };
    expect(await clearDeletedStudyDocument(blocked, document)).toBe(false);
    expect(await clearDeletedStudyDocument(account, { ...document, readerBookId: null })).toBe(
      true,
    );
    expect(storage.getItem(key)).toBe('capture');
    expect(readLearningBoredReviewGradeOutbox(Date.now(), storage)).toEqual({
      status: 'available',
      entry,
    });
  });

  it('keeps an uncertain private grade for its owner only and rejects stale operations', () => {
    let current = 'learner-a';
    const storageFor = (id: string) => createStudyStorage(id, () => current === id);
    const a = storageFor('learner-a');
    const entry = createLearningBoredReviewGradeOutboxEntry(
      dueItem(),
      'document-fictional',
      request(),
      NOW,
    );
    expect(writeLearningBoredReviewGradeOutbox(entry, NOW, a)).toEqual({ status: 'stored' });
    expect(readLearningBoredReviewGradeOutbox(NOW)).toEqual({ status: 'empty' });
    current = 'learner-b';
    const b = storageFor('learner-b');
    expect(readLearningBoredReviewGradeOutbox(NOW, b)).toEqual({ status: 'empty' });
    expect(clearLearningBoredReviewGradeOutbox(entry.request.clientRequestId, NOW, a)).toEqual({
      status: 'unavailable',
    });
    expect(writeLearningBoredReviewGradeOutbox(entry, NOW, a)).toEqual({ status: 'unavailable' });
    current = 'learner-a';
    expect(readLearningBoredReviewGradeOutbox(NOW, storageFor(current))).toEqual({
      status: 'available',
      entry,
    });
  });

  it('round-trips only the validated request, occurrence fingerprint, and document scope', () => {
    const entry = createLearningBoredReviewGradeOutboxEntry(
      dueItem(),
      'document-fictional',
      request(),
      NOW,
    );

    expect(writeLearningBoredReviewGradeOutbox(entry, NOW)).toEqual({ status: 'stored' });
    expect(readLearningBoredReviewGradeOutbox(NOW + 1)).toEqual({
      status: 'available',
      entry,
    });
    const raw = localStorage.getItem(localStorage.key(0)!);
    expect(raw).not.toContain('"answer":');
    expect(raw).not.toContain('"source":');
    expect(raw).not.toContain('"sourceText":');
    expect(raw).not.toContain('"selectedText":');
  });

  it('drops an entry with unexpected answer material instead of trusting it', () => {
    const entry = createLearningBoredReviewGradeOutboxEntry(
      dueItem(),
      'document-fictional',
      request(),
      NOW,
    );
    expect(writeLearningBoredReviewGradeOutbox(entry, NOW)).toEqual({ status: 'stored' });
    const key = localStorage.key(0)!;
    localStorage.setItem(key, JSON.stringify({ ...entry, answer: 'Leaked answer.' }));

    expect(readLearningBoredReviewGradeOutbox(NOW + 1)).toEqual({ status: 'empty' });
    expect(localStorage).toHaveLength(0);
  });

  it('expires old entries and refuses to write an already-expired request', () => {
    const entry = createLearningBoredReviewGradeOutboxEntry(
      dueItem(),
      'document-fictional',
      request(),
      NOW,
    );
    expect(writeLearningBoredReviewGradeOutbox(entry, NOW)).toEqual({ status: 'stored' });

    expect(readLearningBoredReviewGradeOutbox(NOW + SEVEN_DAYS_MS)).toEqual({
      status: 'empty',
    });
    expect(localStorage).toHaveLength(0);
    expect(writeLearningBoredReviewGradeOutbox(entry, NOW + SEVEN_DAYS_MS)).toEqual({
      status: 'unavailable',
    });
    expect(localStorage).toHaveLength(0);
  });

  it('protects an existing request from a second request ID', () => {
    const first = createLearningBoredReviewGradeOutboxEntry(
      dueItem(),
      'document-fictional',
      request('request-first'),
      NOW,
    );
    const second = createLearningBoredReviewGradeOutboxEntry(
      dueItem(),
      'document-fictional',
      request('request-second'),
      NOW,
    );
    expect(writeLearningBoredReviewGradeOutbox(first, NOW)).toEqual({ status: 'stored' });

    expect(writeLearningBoredReviewGradeOutbox(second, NOW)).toEqual({
      status: 'conflict',
      entry: first,
    });
    expect(readLearningBoredReviewGradeOutbox(NOW + 1)).toEqual({
      status: 'available',
      entry: first,
    });
  });
});
