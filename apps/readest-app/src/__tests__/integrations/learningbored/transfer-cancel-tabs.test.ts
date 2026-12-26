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
const uploadBook = vi.fn();
const updateBook = vi.fn();
const closeTabs: (() => void)[] = [];

// Each tab gets its own singleton manager, session and store, but they share
// the same browser storage. Deliver events explicitly to test delayed delivery.
async function openTab() {
  vi.resetModules();
  const { transferManager: queue } = await import('@/services/transferManager');
  const { useTransferStore } = await import('@/store/transferStore');
  queue.setSession(session);
  closeTabs.push(() => queue.setSession(null));
  await queue.initialize(
    { uploadBook } as unknown as AppService,
    () => [{ ...book }],
    updateBook,
    (key) => key,
  );
  return {
    queue,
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
    for (const close of closeTabs.splice(0)) close();
    vi.unstubAllEnvs();
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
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
