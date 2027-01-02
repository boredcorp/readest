import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Book } from '@/types/book';
import type { AppService } from '@/types/system';

vi.mock('@/utils/event', () => ({ eventDispatcher: { dispatch: vi.fn() } }));
vi.mock('@/utils/access', () => ({ getUserID: async () => owner }));

const owner = 'learner';
const session = { user: { id: owner }, access_token: 'fictional' };
const queueKey = 'readest_transfer_queue:v2:' + owner;
const book: Book = {
  hash: 'a'.repeat(32),
  title: 'The Olive Grove',
  author: 'A. Writer',
  format: 'EPUB',
  createdAt: 1,
  updatedAt: 2,
};
const otherBook = { ...book, hash: 'b'.repeat(32), title: 'The Paper Mill' };
const uploadBook = vi.fn();
const updateBook = vi.fn();
const closeTabs: (() => void)[] = [];

// Each tab gets its own singleton manager, session and store, but they share
// the same browser storage. Deliver events explicitly to test delayed delivery.
async function openTab() {
  vi.resetModules();
  const { transferManager: queue } = await import('@/services/transferManager');
  const { DeletedReaderUpload } =
    await import('@/integrations/learningbored/upload-session-client');
  const { useTransferStore } = await import('@/store/transferStore');
  queue.setSession(session);
  closeTabs.push(() => queue.setSession(null));
  await queue.initialize(
    { uploadBook } as unknown as AppService,
    () => [{ ...book }, { ...otherBook }],
    updateBook,
    (key) => key,
  );
  return {
    queue,
    DeletedReaderUpload,
    status: (id: string) => useTransferStore.getState().transfers[id]?.status,
    paused: () => useTransferStore.getState().isQueuePaused,
  };
}

async function pausedUpload() {
  const first = await openTab();
  first.queue.pauseQueue();
  const id = first.queue.queueUpload(book, 10, owner)!;
  const stale = localStorage.getItem(queueKey)!;
  const second = await openTab();
  expect(second.status(id)).toBe('pending');
  return { first, second, id, stale };
}

describe('cross-tab private upload cancellation', () => {
  beforeEach(() => {
    vi.stubEnv('NEXT_PUBLIC_LEARNINGBORED_DEPLOYMENT_PROFILE', 'private_beta');
    vi.clearAllMocks();
    localStorage.clear();
    localStorage.setItem('user', JSON.stringify(session.user));
    localStorage.setItem('token', session.access_token);
  });

  afterEach(() => {
    vi.useRealTimers();
    for (const close of closeTabs.splice(0)) close();
    vi.unstubAllEnvs();
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  it('honors a peer’s retry deadline after waiting on the same book lock', async () => {
    const { first, second } = await pausedUpload();
    vi.useFakeTimers();
    uploadBook.mockRejectedValueOnce(new Error('Unavailable'));
    const gate = Promise.withResolvers<void>();
    vi.stubGlobal('navigator', {
      locks: { request: (_key: string, run: () => Promise<void>) => gate.promise.then(run) },
    });
    second.queue.resumeQueue();
    vi.unstubAllGlobals();
    first.queue.resumeQueue();
    await vi.advanceTimersByTimeAsync(0);
    gate.resolve();
    await vi.advanceTimersByTimeAsync(1999);
    expect(uploadBook).toHaveBeenCalledOnce();
    await vi.advanceTimersByTimeAsync(1);
    expect(uploadBook).toHaveBeenCalledTimes(2);
  });

  it('retires a deleted upload before a waiting tab or Retry All can start a fresh copy', async () => {
    const { first, second, id } = await pausedUpload();
    const gate = Promise.withResolvers<void>();
    vi.useFakeTimers();
    vi.stubGlobal('navigator', {
      locks: { request: (_key: string, run: () => Promise<void>) => gate.promise.then(run) },
    });
    second.queue.resumeQueue();
    vi.unstubAllGlobals();
    uploadBook.mockRejectedValueOnce(new first.DeletedReaderUpload());
    first.queue.resumeQueue();
    await vi.advanceTimersByTimeAsync(0);
    expect(uploadBook).toHaveBeenCalledOnce();
    gate.resolve();
    await vi.advanceTimersByTimeAsync(0);
    expect(second.status(id)).toBe('cancelled');
    first.queue.retryAllFailed();
    await vi.advanceTimersByTimeAsync(10_000);
    expect(uploadBook).toHaveBeenCalledOnce();
    expect(updateBook).not.toHaveBeenCalled();
    first.queue.retryTransfer(id);
    await vi.advanceTimersByTimeAsync(0);
    expect(first.status(id)).toBe('completed');
    expect(uploadBook).toHaveBeenCalledTimes(2);
  });
  it('holds a new automatic upload in a second open tab until an explicit shared resume', async () => {
    const first = await openTab();
    const second = await openTab();
    first.queue.pauseQueue();
    second.queue.queueAutoUpload(book, owner, (key) => key);
    expect(uploadBook).not.toHaveBeenCalled();
    expect(second.paused()).toBe(true);
    first.queue.resumeQueue();
    // Delivery can be out of order. Reread the current preference.
    window.dispatchEvent(
      new StorageEvent('storage', { key: queueKey + ':paused', newValue: 'true' }),
    );
    expect(second.paused()).toBe(false);
    await vi.waitFor(() => expect(uploadBook).toHaveBeenCalledOnce());
  });

  it('checks a pause that arrives while waiting for the book lock before dispatch', async () => {
    const first = await openTab();
    const second = await openTab();
    const lock = Promise.withResolvers<void>();
    vi.stubGlobal('navigator', {
      locks: { request: (_key: string, run: () => Promise<void>) => lock.promise.then(run) },
    });
    const id = second.queue.queueUpload(book, 10, owner)!;
    first.queue.pauseQueue();
    lock.resolve();
    await vi.waitFor(() => expect(second.paused()).toBe(true));
    expect(second.status(id)).toBe('pending');
    expect(uploadBook).not.toHaveBeenCalled();
    second.queue.resumeQueue();
    await vi.waitFor(() => expect(second.status(id)).toBe('completed'));
    expect(uploadBook).toHaveBeenCalledOnce();
  });

  it('refreshes idle tabs on pause without applying another account’s events', async () => {
    const first = await openTab();
    const second = await openTab();
    first.queue.pauseQueue();
    window.dispatchEvent(
      new StorageEvent('storage', { key: queueKey + '2:paused', newValue: 'true' }),
    );
    expect(second.paused()).toBe(false);
    window.dispatchEvent(
      new StorageEvent('storage', { key: queueKey + ':paused', newValue: 'true' }),
    );
    expect(second.paused()).toBe(true);
  });

  it('does not replace another tab’s pending queue when pausing or resuming', async () => {
    const first = await openTab();
    const second = await openTab();
    second.queue.pauseQueue();
    second.queue.queueUpload(book, 10, owner);
    const pending = localStorage.getItem(queueKey);
    first.queue.pauseQueue();
    expect(localStorage.getItem(queueKey)).toBe(pending);
    first.queue.resumeQueue();
    expect(localStorage.getItem(queueKey)).toBe(pending);
  });

  it('recovers both paused uploads after two independent tabs close before storage events', async () => {
    const first = await openTab();
    const second = await openTab();
    first.queue.pauseQueue();
    const a = first.queue.queueUpload(book, 10, owner)!;
    const b = second.queue.queueUpload(otherBook, 10, owner)!;
    expect(a).toBeTruthy();
    expect(b).toBeTruthy();
    for (const close of closeTabs.splice(0)) close();

    const restored = await openTab();
    expect(restored.paused()).toBe(true);
    expect(restored.status(a)).toBe('pending');
    expect(restored.status(b)).toBe('pending');
    expect(uploadBook).not.toHaveBeenCalled();
    restored.queue.resumeQueue();
    await vi.waitFor(() => {
      expect(restored.status(a)).toBe('completed');
      expect(restored.status(b)).toBe('completed');
    });
    expect(uploadBook.mock.calls.map(([copy]) => copy.hash).sort()).toEqual([
      book.hash,
      otherBook.hash,
    ]);
    localStorage.removeItem(queueKey);
    const reopened = await openTab();
    expect(reopened.status(a)).toBeUndefined();
    expect(reopened.status(b)).toBeUndefined();
  });

  it('recovers a paused download after a stale tab writes a different queue', async () => {
    const first = await openTab();
    const second = await openTab();
    first.queue.pauseQueue();
    const id = first.queue.queueDownload(book, 10, owner)!;
    second.queue.queueUpload(otherBook, 10, owner);
    const restored = await openTab();
    expect(restored.status(id)).toBe('pending');
    restored.queue.cancelTransfer(id);
    localStorage.removeItem(queueKey);
    expect((await openTab()).status(id)).toBeUndefined();
  });

  it('restores only the new individual Retry after a stale snapshot and cancellation', async () => {
    const { first, second, id, stale } = await pausedUpload();
    first.queue.cancelTransfer(id);
    first.queue.retryTransfer(id);
    second.queue.cancelTransfer(id);
    localStorage.setItem(queueKey, stale);
    const restored = await openTab();
    expect(restored.status(id)).toBe('pending');
    restored.queue.resumeQueue();
    await vi.waitFor(() => expect(restored.status(id)).toBe('completed'));
    expect(uploadBook).toHaveBeenCalledOnce();
  });

  it('requires the matching account and active attempt when recovering a missing snapshot', async () => {
    const { first, id } = await pausedUpload();
    const snapshot = JSON.parse(localStorage.getItem(queueKey)!);
    const attempt = snapshot.transfers[id].copyAttempt;
    const key = 'learningbored:copy-job:v1:' + owner + ':' + attempt;
    expect(localStorage.getItem(key)).toContain(id);
    expect(localStorage.getItem(key)).not.toContain(session.access_token);
    localStorage.removeItem(queueKey);
    const other = { user: { id: owner + '2' }, access_token: 'other' };
    localStorage.setItem('user', JSON.stringify(other.user));
    localStorage.setItem('token', other.access_token);
    first.queue.setSession(other);
    expect(first.status(id)).toBeUndefined();
    localStorage.setItem('user', JSON.stringify(session.user));
    localStorage.setItem('token', session.access_token);
    first.queue.setSession(session);
    expect(first.status(id)).toBe('pending');
    localStorage.removeItem('learningbored:copy:v1:' + owner + ':' + attempt);
    expect((await openTab()).status(id)).toBeUndefined();
    expect(uploadBook).not.toHaveBeenCalled();
  });

  it.each([
    ['upload', 'snapshot'],
    ['download', 'snapshot'],
    ['upload', 'job'],
  ])(
    'rejects %s when saving the %s fails and leaves no resumable attempt',
    async (type, record) => {
      const tab = await openTab();
      const write = Storage.prototype.setItem;
      vi.spyOn(Storage.prototype, 'setItem').mockImplementation(function (
        this: Storage,
        key,
        value,
      ) {
        if (record === 'snapshot' ? key === queueKey : key.startsWith('learningbored:copy-job:'))
          throw new DOMException('Full', 'QuotaExceededError');
        write.call(this, key, value);
      });
      const id =
        type === 'upload'
          ? tab.queue.queueUpload(book, 10, owner)
          : tab.queue.queueDownload(book, 10, owner);
      expect(id).toBeNull();
      expect(Object.keys(localStorage).sort()).toEqual(['token', 'user']);
      expect(uploadBook).not.toHaveBeenCalled();
      vi.restoreAllMocks();
      const again = tab.queue.queueUpload(book, 10, owner);
      expect(again).toBeTruthy();
      await vi.waitFor(() => expect(tab.status(again!)).toBe('completed'));
    },
  );

  it('holds a new dispatch when reading the shared pause fails', async () => {
    const tab = await openTab();
    const read = Storage.prototype.getItem;
    vi.spyOn(Storage.prototype, 'getItem').mockImplementation(function (this: Storage, key) {
      if (key === queueKey + ':paused') throw new DOMException('Denied', 'SecurityError');
      return read.call(this, key);
    });
    const id = tab.queue.queueUpload(book, 10, owner)!;
    expect(tab.status(id)).toBe('pending');
    expect(tab.paused()).toBe(true);
    expect(uploadBook).not.toHaveBeenCalled();
  });

  it('prevents stale resume and reload, allowing only an individual retry of the stopped copy', async () => {
    const { first, second, id, stale } = await pausedUpload();
    first.queue.cancelTransfer(id);
    second.queue.resumeQueue();
    expect(second.status(id)).toBe('cancelled');
    localStorage.setItem(queueKey, stale);
    const restored = await openTab();
    restored.queue.retryAllFailed();
    expect(restored.status(id)).toBe('cancelled');
    expect(uploadBook).not.toHaveBeenCalled();
    restored.queue.retryTransfer(id);
    await vi.waitFor(() => expect(restored.status(id)).toBe('completed'));
    localStorage.setItem(queueKey, stale);
    const old = await openTab();
    expect(old.status(id)).toBe('cancelled');
    expect(uploadBook).toHaveBeenCalledOnce();
  });

  it('rechecks after acquiring the book lock even before a storage event arrives', async () => {
    const { first, second, id } = await pausedUpload();
    const lock = Promise.withResolvers<void>();
    vi.stubGlobal('navigator', {
      locks: { request: (_key: string, run: () => Promise<void>) => lock.promise.then(run) },
    });
    second.queue.resumeQueue();
    first.queue.cancelTransfer(id);
    lock.resolve();
    await vi.waitFor(() => expect(second.status(id)).toBe('cancelled'));
    expect(uploadBook).not.toHaveBeenCalled();
  });

  it('keeps the cancellation effective when a full device cannot save the queue snapshot', async () => {
    const { first, second, id } = await pausedUpload();
    const write = vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => {
      throw new DOMException('Full', 'QuotaExceededError');
    });
    first.queue.cancelTransfer(id);
    write.mockRestore();
    const paused = await openTab();
    expect(paused.status(id)).toBe('cancelled');
    second.queue.resumeQueue();
    expect(second.status(id)).toBe('cancelled');
    expect(uploadBook).not.toHaveBeenCalled();
  });

  it('requires individual Retry for an old private queue without attempt records', async () => {
    const { id, stale } = await pausedUpload();
    const legacy = JSON.parse(stale);
    delete legacy.transfers[id].copyAttempt;
    localStorage.setItem(queueKey, JSON.stringify(legacy));
    const restored = await openTab();
    restored.queue.retryAllFailed();
    restored.queue.resumeQueue();
    expect(restored.status(id)).toBe('cancelled');
    expect(uploadBook).not.toHaveBeenCalled();
    restored.queue.retryTransfer(id);
    await vi.waitFor(() => expect(restored.status(id)).toBe('completed'));
    expect(uploadBook).toHaveBeenCalledOnce();
  });

  it('fails closed when the browser denies access to a copy attempt', async () => {
    const { second, id } = await pausedUpload();
    const read = Storage.prototype.getItem;
    vi.spyOn(Storage.prototype, 'getItem').mockImplementation(function (this: Storage, key) {
      if (key.startsWith('learningbored:copy:')) throw new DOMException('Denied', 'SecurityError');
      return read.call(this, key);
    });
    second.queue.resumeQueue();
    expect(second.status(id)).toBe('cancelled');
    expect(uploadBook).not.toHaveBeenCalled();
  });

  it('aborts the active tab and ignores its late success when the other tab cancels', async () => {
    const { first, second, id } = await pausedUpload();
    const request = Promise.withResolvers<void>();
    uploadBook.mockReturnValueOnce(request.promise);
    second.queue.resumeQueue();
    const signal: AbortSignal = uploadBook.mock.calls[0]![2];
    const before = { ...localStorage };
    first.queue.cancelTransfer(id);
    for (const key of new Set([...Object.keys(before), ...Object.keys(localStorage)])) {
      if (before[key] !== localStorage[key]) {
        window.dispatchEvent(
          new StorageEvent('storage', {
            key,
            oldValue: before[key],
            newValue: localStorage.getItem(key),
          }),
        );
      }
    }
    const aborted = signal.aborted;
    request.resolve();
    await request.promise;
    expect(aborted).toBe(true);
    expect(second.status(id)).toBe('cancelled');
    expect(updateBook).not.toHaveBeenCalled();
  });
});
