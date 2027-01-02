import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { deleteBook, uploadBook } from '@/services/cloudService';
import { transferManager as queue } from '@/services/transferManager';
import { useTransferStore } from '@/store/transferStore';
import { useLibraryStore } from '@/store/libraryStore';
import { uploadPrivateReaderFile } from '@/integrations/learningbored/upload-session-client';
import { eventDispatcher } from '@/utils/event';
import { getStorageStats, listFiles, purgeFiles } from '@/libs/storage';
import { removalScope, removeLibraryCopy } from '@/integrations/learningbored/cloud-deletion';
import { removeBothCopies } from '@/integrations/learningbored/library-removal';
import { buildReaderPermanentStorageKey } from '@/integrations/learningbored/permanent-storage-key';
import type { Book } from '@/types/book';
import type { AppService, FileSystem } from '@/types/system';

vi.mock('@/utils/event', () => ({ eventDispatcher: { dispatch: vi.fn() } }));
vi.mock('@/utils/access', () => ({
  getUserID: vi.fn(),
  getAccessToken: async () => localStorage.getItem('token'),
}));
vi.mock('@/utils/book', () => ({
  getLocalBookFilename: () => 'book.epub',
  getRemoteBookFilename: () => 'book.epub',
  getCoverFilename: () => 'cover.png',
}));
vi.mock('@/services/environment', () => ({
  getAPIBaseUrl: () => '/api',
  isTauriAppPlatform: () => false,
}));
vi.mock('@/services/constants', () => ({ CLOUD_BOOKS_SUBDIR: 'Readest/Books' }));
vi.mock('@/utils/transfer', () => ({}));
vi.mock(import('@/integrations/learningbored/upload-session-client'), async (original) => ({
  ...(await original()),
  uploadPrivateReaderFile: vi.fn(),
}));

const owner = '00000000-0000-4000-8000-000000000001';
const other = '00000000-0000-4000-8000-000000000002';
const send = vi.fn<typeof fetch>();
const upload = vi.fn();
const download = vi.fn();
const local = new Set<string>();
const fs = {
  exists: async (name: string) => local.has(name),
  removeFile: async (name: string) => local.delete(name),
  openFile: vi.fn(),
} as unknown as FileSystem;
const deleted = () => Response.json({ state: 'deleted' });
const missing = () => Response.json({ error: 'File not found.' }, { status: 404 });
const transfers = () => useTransferStore.getState().transfers;
const paths = () =>
  send.mock.calls.map(([url]) => {
    const query = new URL(String(url), 'https://reader.localhost').searchParams;
    const key = query.get('bookFileKey') ?? query.get('fileKey')!;
    expect(key.split('/')[0]).toBe(owner);
    return atob(key.split('/')[1]!).split('/').pop();
  });
let book: Book;
let beforeSave: (() => Promise<void>) | undefined;

function signIn(id: string) {
  const session = { user: { id }, access_token: 'fictional-' + id };
  localStorage.setItem('user', JSON.stringify(session.user));
  localStorage.setItem('token', session.access_token);
  queue.setSession(session);
}

describe('private Reader book removal', () => {
  beforeEach(async () => {
    vi.stubEnv('NEXT_PUBLIC_LEARNINGBORED_DEPLOYMENT_PROFILE', 'private_beta');
    vi.stubGlobal('fetch', send);
    vi.clearAllMocks();
    send.mockReset();
    localStorage.clear();
    local.clear();
    beforeSave = undefined;
    book = {
      hash: 'fictional',
      title: 'The Olive Grove',
      author: 'A. Writer',
      format: 'EPUB',
      createdAt: 1,
      updatedAt: 2,
      uploadedAt: 3,
    };
    signIn(owner);
    await queue.initialize(
      {
        uploadBook: upload,
        downloadBook: download,
        deleteBook: deleteBook.bind(null, fs),
      } as unknown as AppService,
      () => [book],
      async (updated, resolve) => {
        const store = useLibraryStore.getState();
        await store.updateBook(
          {
            getAppService: async () => {
              await beforeSave?.();
              useLibraryStore.setState({ library: [book], hashIndex: new Map([[book.hash, 0]]) });
              return { saveLibraryBooks: vi.fn() } as unknown as AppService;
            },
          },
          updated,
          resolve,
        );
        book = useLibraryStore.getState().library[0]!;
      },
      (key) => key,
    );
  });

  afterEach(() => {
    queue.setSession(null);
    vi.useRealTimers();
    vi.unstubAllEnvs();
    vi.unstubAllGlobals();
  });

  it('requests every book filename but keeps the optional cover a separate exact-key deletion', async () => {
    send.mockImplementation(async () => deleted());
    await deleteBook(fs, book, 'cloud');
    const calls = send.mock.calls.map(([url]) => new URL(String(url), 'https://reader.localhost'));
    expect(calls.map((url) => [...url.searchParams.keys()])).toEqual([
      ['bookFileKey'],
      ['fileKey'],
    ]);
    expect(paths()).toEqual(['book.epub', 'cover.png']);
  });

  it('discards queued copies on removal, even after reloading the paused queue', async () => {
    book.uploadedAt = null;
    queue.pauseQueue();
    queue.queueAutoUpload(book, owner, (key) => key);
    queue.queueDownload(book, 10, owner);
    // Neither an unstarted copy nor a cleared marker proves prior objects are absent.
    send.mockResolvedValueOnce(deleted()).mockResolvedValueOnce(missing());
    book.deletedAt = 4;
    const id = queue.queueDelete(book, 1, false, owner)!;
    expect(transfers()[id]?.status).toBe('pending');
    signIn(other);
    signIn(owner);
    queue.resumeQueue();
    await vi.waitFor(() => expect(transfers()[id]?.status).toBe('completed'));
    queue.retryAllFailed();
    expect(upload).not.toHaveBeenCalled();
    expect(download).not.toHaveBeenCalled();
    expect(send.mock.calls.map(([, options]) => options?.method)).toEqual(['DELETE', 'DELETE']);
    expect(paths()).toEqual(['book.epub', 'cover.png']);
    expect(book.deletedAt).toBe(4);
    expect(book.uploadedAt).toBeNull();
  });

  it('checks both private objects when an earlier inventory change cleared the upload marker', async () => {
    book.uploadedAt = null;
    book.deletedAt = 4;
    send.mockResolvedValueOnce(deleted()).mockResolvedValueOnce(deleted());
    const id = queue.queueDelete(book, 1, false, owner)!;
    await vi.waitFor(() => expect(transfers()[id]?.status).toBe('completed'));
    expect(paths()).toEqual(['book.epub', 'cover.png']);
  });

  it('refuses removal before cancelling copies or reporting queued when storage is full', () => {
    queue.pauseQueue();
    const copy = queue.queueDownload(book, 10, owner)!;
    const write = vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => {
      throw new DOMException('Full', 'QuotaExceededError');
    });
    try {
      expect(() => queue.prepareRemoval(book, owner, 'both')).toThrow();
      expect(queue.queueDelete(book, 1, false, owner)).toBeNull();
      expect(Object.keys(transfers())).toEqual([copy]);
      expect(transfers()[copy]?.status).toBe('pending');
      expect(send).not.toHaveBeenCalled();
    } finally {
      write.mockRestore();
    }
  });

  it('recovers a full removal after interruption before the first local write', async () => {
    local.add('book.epub');
    local.add('cover.png');
    queue.prepareRemoval(book, owner, 'both');
    expect(send).not.toHaveBeenCalled();
    signIn(other);
    expect(transfers()).toEqual({});
    send.mockImplementation(async () => deleted());
    signIn(owner);
    await vi.waitFor(() => expect(Object.values(transfers())[0]?.status).toBe('completed'));
    expect(paths()).toEqual(['book.epub', 'cover.png']);
    expect(book.deletedAt).toBeTruthy();
    expect(local.size).toBe(0);
  });

  it.each(['device marker', 'library save'])(
    'keeps the reserved removal visible and retryable when the %s fails',
    async (failure) => {
      local.add('book.epub');
      local.add('cover.png');
      queue.pauseQueue();
      const save = Storage.prototype.setItem;
      let full = false;
      const write = vi.spyOn(Storage.prototype, 'setItem').mockImplementation(function (
        this: Storage,
        key,
        value,
      ) {
        if (failure === 'device marker' && key.startsWith('learningbored:device:')) full = true;
        if (full) throw new DOMException('Full', 'QuotaExceededError');
        save.call(this, key, value);
      });
      try {
        const result = await removeBothCopies(
          book,
          owner,
          async () => {
            await removeLibraryCopy({ deleteBook: deleteBook.bind(null, fs) }, book, 'queue');
            throw new Error('Library unavailable');
          },
          (key) => key,
        );
        expect(result).toBe(false);
        expect(local.size).toBe(failure === 'device marker' ? 2 : 0);
      } finally {
        write.mockRestore();
      }
      const [job] = Object.values(transfers());
      expect(job).toMatchObject({
        type: 'delete',
        status: 'cleanup_pending',
        removalTarget: { deletedAt: expect.any(Number) },
        error: expect.stringMatching(/retry/i),
      });
      expect(eventDispatcher.dispatch).toHaveBeenCalledWith(
        'toast',
        expect.objectContaining({ message: expect.stringMatching(/saved.*transfer queue/i) }),
      );
      expect(queue.queueUpload(book, 10, owner)).toBeNull();
      signIn(other);
      expect(transfers()).toEqual({});
      signIn(owner);
      expect(transfers()[job!.id]?.status).toBe(
        failure === 'device marker' ? 'pending' : 'cleanup_pending',
      );
      expect(send).not.toHaveBeenCalled();
      send.mockImplementation(async () => deleted());
      queue.retryTransfer(job!.id);
      queue.resumeQueue();
      await vi.waitFor(() => expect(transfers()[job!.id]?.status).toBe('completed'));
      expect(paths()).toEqual(['book.epub', 'cover.png']);
      expect(local.size).toBe(0);
      expect(book.deletedAt).toBeTruthy();
    },
  );

  it('shows the removal while saving locally and dispatches it only after that save', async () => {
    const gate = Promise.withResolvers<void>();
    send.mockImplementation(async () => deleted());
    const pending = removeBothCopies(
      book,
      owner,
      () => gate.promise,
      (key) => key,
    );
    const [job] = Object.values(transfers());
    queue.resumeQueue();
    expect(send).not.toHaveBeenCalled();
    gate.resolve();
    expect(await pending).toBe(true);
    expect(job?.status).toBe('in_progress');
    await vi.waitFor(() => expect(transfers()[job!.id]?.status).toBe('completed'));
    expect(paths()).toEqual(['book.epub', 'cover.png']);
  });

  it('retires the original removal UI if the account changes during a failed save', async () => {
    const pending = removeBothCopies(
      book,
      owner,
      async () => {
        signIn(other);
        throw new Error('Interrupted');
      },
      (key) => key,
    );
    expect(await pending).toBe(false);
    expect(transfers()).toEqual({});
    expect(eventDispatcher.dispatch).not.toHaveBeenCalled();
    expect(send).not.toHaveBeenCalled();
  });

  it('recovers a paused removal after a stale tab rewrites its entire queue', async () => {
    const snapshot = 'readest_transfer_queue:v2:' + owner;
    queue.pauseQueue();
    queue.queueUpload(book, 10, owner);
    const stale = JSON.parse(localStorage.getItem(snapshot)!);
    const id = queue.queueDelete(book, 1, false, owner)!;
    const pending = localStorage.getItem(snapshot)!;
    localStorage.setItem(snapshot, JSON.stringify({ ...stale, isQueuePaused: false }));
    signIn(other);
    signIn(owner);
    expect(useTransferStore.getState().isQueuePaused).toBe(true);
    expect(transfers()[id]?.status).toBe('pending');
    expect(queue.queueDownload(book, 1, owner)).toBeNull();
    send.mockImplementation(async () => deleted());
    queue.resumeQueue();
    await vi.waitFor(() => expect(transfers()[id]?.status).toBe('completed'));
    expect(upload).not.toHaveBeenCalled();
    expect(paths()).toEqual(['book.epub', 'cover.png']);
    localStorage.setItem(snapshot, pending);
    signIn(other);
    signIn(owner);
    expect(transfers()[id]).toBeUndefined();
    expect(send).toHaveBeenCalledTimes(2);
  });

  it('retains the unresolved cover if the normal queue is lost between retries', async () => {
    send
      .mockResolvedValueOnce(deleted())
      .mockResolvedValueOnce(Response.json({ state: 'cleanup_pending' }, { status: 202 }));
    const id = queue.queueDelete(book, 1, false, owner)!;
    await vi.waitFor(() => expect(transfers()[id]?.status).toBe('cleanup_pending'));
    localStorage.setItem('readest_transfer_queue:v2:' + owner, '{');
    signIn(other);
    signIn(owner);
    expect(transfers()[id]?.remaining).toEqual(['cover']);
    expect(transfers()[id]?.status).toBe('cleanup_pending');
    send.mockResolvedValueOnce(deleted());
    queue.retryTransfer(id);
    await vi.waitFor(() => expect(transfers()[id]?.status).toBe('completed'));
    expect(paths()).toEqual(['book.epub', 'cover.png', 'cover.png']);
  });

  it('rejects a stale paused upload even after settlement and allows a new upload', async () => {
    queue.pauseQueue();
    const snapshot = 'readest_transfer_queue:v2:' + owner;
    const copy = queue.queueUpload(book, 10, owner)!;
    const stale = localStorage.getItem(snapshot)!;
    const id = queue.queueDelete(book, 1, false, owner)!;
    send.mockImplementation(async () => deleted());
    queue.resumeQueue();
    await vi.waitFor(() => expect(transfers()[id]?.status).toBe('completed'));
    signIn(other);
    localStorage.setItem(snapshot, stale);
    signIn(owner);
    await vi.waitFor(() => expect(transfers()[copy]).toBeUndefined());
    expect(upload).not.toHaveBeenCalled();
    expect(queue.queueUpload(book, 1, owner)).toBeTruthy();
    await vi.waitFor(() => expect(upload).toHaveBeenCalledOnce());
  });

  it('rechecks pause after waiting behind a transfer in another tab', async () => {
    const gate = Promise.withResolvers<void>();
    const lockReleased = Promise.withResolvers<void>();
    const request = vi.fn(async (_: string, run: () => Promise<void>) => {
      await gate.promise;
      await run();
      lockReleased.resolve();
    });
    vi.stubGlobal('navigator', { locks: { request } });
    send.mockImplementation(async () => deleted());
    const id = queue.queueDelete(book, 1, false, owner)!;
    expect(request).toHaveBeenCalledOnce();
    queue.pauseQueue();
    gate.resolve();
    await lockReleased.promise;
    expect(send).not.toHaveBeenCalled();
    expect(transfers()[id]?.status).toBe('pending');
    queue.resumeQueue();
    await vi.waitFor(() => expect(transfers()[id]?.status).toBe('completed'));
    expect(paths()).toEqual(['book.epub', 'cover.png']);
  });

  it('preserves a stronger request that arrived while cloud cleanup was running', async () => {
    const gate = Promise.withResolvers<void>();
    local.add('book.epub');
    send.mockImplementation(async () => {
      await gate.promise;
      return deleted();
    });
    const id = queue.queueDelete(book, 1, false, owner)!;
    await vi.waitFor(() => expect(send).toHaveBeenCalledOnce());
    queue.prepareRemoval(book, owner, 'both');
    gate.resolve();
    await vi.waitFor(() => expect(transfers()[id]?.status).toBe('completed'));
    signIn(other);
    signIn(owner);
    await vi.waitFor(() => expect(local.size).toBe(0));
    expect(book.deletedAt).toBeTruthy();
    expect(paths()).toEqual(['book.epub', 'cover.png']);
  });

  it('keeps the previous queue intact if migrating a removal runs out of storage', async () => {
    signIn(other);
    const snapshot = 'readest_transfer_queue:v2:' + owner;
    const old = JSON.stringify({
      transfers: {
        legacy: {
          id: 'legacy',
          bookHash: book.hash,
          bookTitle: book.title,
          type: 'delete',
          status: 'pending',
          remaining: ['cover'],
          priority: 1,
          retryCount: 0,
          maxRetries: 3,
        },
      },
      isQueuePaused: true,
    });
    localStorage.setItem(snapshot, old);
    const original = Storage.prototype.setItem;
    const write = vi.spyOn(Storage.prototype, 'setItem').mockImplementation(function (
      this: Storage,
      key,
      value,
    ) {
      if (key !== 'user' && key !== 'token' && key !== snapshot)
        throw new DOMException('Full', 'QuotaExceededError');
      original.call(this, key, value);
    });
    try {
      signIn(owner);
    } finally {
      write.mockRestore();
    }
    queue.pauseQueue();
    expect(localStorage.getItem(snapshot)).toBe(old);
    signIn(other);
    signIn(owner);
    send.mockResolvedValueOnce(deleted());
    queue.resumeQueue();
    await vi.waitFor(() => expect(transfers()['legacy']?.status).toBe('completed'));
    expect(paths()).toEqual(['cover.png']);
  });

  it('refuses to upload a cover alone or to resurrect a deleted book', async () => {
    local.add('cover.png');
    await expect(uploadBook(fs, async () => '', book)).rejects.toThrow();
    local.add('book.epub');
    book.deletedAt = 4;
    await expect(uploadBook(fs, async () => '', book)).rejects.toThrow();
    expect(fs.openFile).not.toHaveBeenCalled();
    expect(send).not.toHaveBeenCalled();
  });

  it('cleans up a pending local write that lands after removal', async () => {
    const gate = Promise.withResolvers<void>();
    download.mockImplementationOnce(async () => {
      await gate.promise;
      local.add('book.epub');
      local.add('cover.png');
    });
    send.mockImplementation(async () => deleted());
    queue.queueDownload(book, 1, owner);
    expect(download).toHaveBeenCalledOnce();
    book.deletedAt = 4;
    const id = queue.queueDelete(book, 1, false, owner)!;
    gate.resolve();
    await vi.waitFor(() => expect(transfers()[id]?.status).toBe('completed'));
    expect(book.deletedAt).toBe(4);
    expect(local.size).toBe(0);
  });

  it('removes both device files from the private library action, never the backup', async () => {
    book.coverDownloadedAt = book.downloadedAt = 3;
    book.coverImageUrl = 'blob:fiction';
    local.add('book.epub');
    local.add('cover.png');
    const scope = removalScope('local', owner);
    expect(scope).toBe('device');
    expect(() => removalScope('local', other)).toThrow();
    await removeLibraryCopy({ deleteBook: deleteBook.bind(null, fs) }, book, scope);
    expect(local.size).toBe(0);
    expect(book).toMatchObject({
      downloadedAt: null,
      coverDownloadedAt: null,
      coverImageUrl: null,
      uploadedAt: 3,
    });
    expect(send).not.toHaveBeenCalled();
  });

  it('keeps a local-only cover until full removal is requested', async () => {
    book.coverDownloadedAt = 3;
    local.add('book.epub');
    local.add('cover.png');
    await deleteBook(fs, book, 'local');
    expect([...local]).toEqual(['cover.png']);
    expect(book.coverDownloadedAt).toBe(3);
    await deleteBook(fs, book, 'local', { removeLocalCover: true });
    expect(local.size).toBe(0);
    expect(book.coverDownloadedAt).toBeNull();
    expect(send).not.toHaveBeenCalled();
  });

  it.each(['upload', 'save'])(
    'keeps device removal during a delayed %s while retaining cloud availability',
    async (step) => {
      const gate = Promise.withResolvers<void>();
      const started = Promise.withResolvers<void>();
      const wait = () => {
        started.resolve();
        return gate.promise;
      };
      book.uploadedAt = null;
      book.downloadedAt = book.coverDownloadedAt = 2;
      local.add('book.epub');
      local.add('cover.png');
      if (step === 'save') beforeSave = wait;
      upload.mockImplementationOnce(async (copy: Book) => {
        if (step === 'upload') await wait();
        copy.downloadedAt = copy.coverDownloadedAt = copy.updatedAt = 4;
      });
      const id = queue.queueUpload(book, 1, owner)!;
      await started.promise;
      queue.prepareRemoval(book, owner, 'local');
      await deleteBook(fs, book, 'local', { removeLocalCover: true });
      book = { ...book, title: 'Revised', updatedAt: 5 };
      gate.resolve();
      await vi.waitFor(() => expect(transfers()[id]?.status).toBe('completed'));
      expect(book).toMatchObject({
        title: 'Revised',
        updatedAt: 5,
        downloadedAt: null,
        coverDownloadedAt: null,
      });
      expect(book.uploadedAt).toBeTruthy();
      expect(local.size).toBe(0);
      expect(send).not.toHaveBeenCalled();
    },
  );

  it('discards a queued download waiting to save when local removal wins', async () => {
    const started = Promise.withResolvers<void>();
    const gate = Promise.withResolvers<void>();
    beforeSave = () => {
      started.resolve();
      return gate.promise;
    };
    send.mockImplementation(async () => deleted());
    queue.queueDownload(book, 1, owner);
    await started.promise;
    book = { ...book, deletedAt: 4, downloadedAt: null, coverDownloadedAt: null };
    const id = queue.queueDelete(book, 1, false, owner)!;
    gate.resolve();
    await vi.waitFor(() => expect(transfers()[id]?.status).toBe('completed'));
    expect(book).toMatchObject({ deletedAt: 4, downloadedAt: null, coverDownloadedAt: null });
  });

  it('discards a queued device download without cancelling the cloud upload', async () => {
    queue.pauseQueue();
    const pending = queue.queueDownload(book, 1, owner)!;
    const backup = queue.queueUpload(book, 1, owner)!;
    queue.prepareRemoval(book, owner, 'local');
    await deleteBook(fs, book, 'local');
    queue.retryAllFailed();
    signIn(other);
    signIn(owner);
    expect(transfers()[pending]).toBeUndefined();
    expect(transfers()[backup]?.status).toBe('pending');
    expect(book.downloadedAt).toBeNull();
    expect(book.uploadedAt).toBe(3);
  });

  it('only removes the device copy from the signed-out library, never the active cloud account', () => {
    expect(removalScope('both', owner)).toBe('queue');
    expect(() => removalScope('both', undefined)).toThrow();
    expect(() => removalScope('both', other)).toThrow();
    queue.setSession(null);
    expect(removalScope('both', undefined)).toBe('device');
    expect(() => removalScope('cloud', undefined)).toThrow();
    expect(() => removalScope('both', owner)).toThrow();
    expect(send).not.toHaveBeenCalled();
  });

  it.each([false, true])(
    'waits for an active upload and removes both objects after clearing history (%s)',
    async (clearHistory) => {
      const gate = Promise.withResolvers<void>();
      book.uploadedAt = null;
      upload.mockImplementationOnce(async (copy: Book) => {
        await gate.promise;
        copy.deletedAt = null;
        copy.uploadedAt = 5;
      });
      send.mockImplementation(async () => deleted());
      queue.queueUpload(book, 1, owner);
      expect(upload).toHaveBeenCalledOnce();
      book.deletedAt = 4;
      const id = queue.queueDelete(book, 1, false, owner)!;
      expect(send).not.toHaveBeenCalled();
      if (clearHistory) useTransferStore.getState().clearFailed();
      gate.resolve();
      await vi.waitFor(() => expect(transfers()[id]?.status).toBe('completed'));
      expect(paths()).toEqual(['book.epub', 'cover.png']);
      expect(book.deletedAt).toBe(4);
      expect(book.uploadedAt).toBeNull();
    },
  );

  it.each([false, true])(
    'remembers a partial upload after Clear Failed and account round trip (retry reset: %s)',
    async (retry) => {
      book.uploadedAt = null;
      local.add('cover.png');
      local.add('book.epub');
      const remote = new Set<string>();
      vi.mocked(fs.openFile).mockImplementation(async (name) => new File(['x'], name));
      vi.mocked(uploadPrivateReaderFile).mockImplementation(async (_, file) => {
        if (file.name === 'book.epub') throw new Error('Book rejected');
        remote.add(file.name);
      });
      upload.mockImplementation((copy: Book) => uploadBook(fs, async () => '', copy));
      vi.useFakeTimers();
      const copy = queue.queueUpload(book, 1, owner)!;
      await vi.advanceTimersByTimeAsync(14_000);
      expect(transfers()[copy]?.status).toBe('failed');
      expect(upload).toHaveBeenCalledTimes(4);
      vi.useRealTimers();
      upload.mockReset();
      expect([...remote]).toEqual(['cover.png']);
      expect(book.uploadedAt).toBeNull();
      queue.pauseQueue();
      if (retry) {
        queue.retryTransfer(copy);
        queue.cancelTransfer(copy);
      }
      useTransferStore.getState().clearFailed();
      expect(transfers()[copy]).toBeUndefined();
      queue.resumeQueue();
      signIn(other);
      signIn(owner);
      expect(transfers()[copy]).toBeUndefined();
      send.mockImplementation(async () => {
        const path = paths().at(-1)!;
        return remote.delete(path) || path === 'book.epub' ? deleted() : missing();
      });
      book.deletedAt = 4;
      const id = queue.queueDelete(book, 1, false, owner)!;
      await vi.waitFor(() => expect(transfers()[id]?.status).toBe('completed'));
      expect(paths()).toEqual(['book.epub', 'cover.png']);
      expect(remote.size).toBe(0);
      expect(local.size).toBe(0);
    },
  );

  it('keeps an unconfirmed private removal retryable when failed history is cleared', async () => {
    vi.useFakeTimers();
    send.mockResolvedValueOnce(deleted()).mockImplementation(async () => Response.error());
    const id = queue.queueDelete(book, 1, false, owner)!;
    await vi.advanceTimersByTimeAsync(1999);
    expect(paths()).toEqual(['book.epub', 'cover.png']);
    signIn(other);
    signIn(owner);
    await vi.advanceTimersByTimeAsync(0);
    expect(send).toHaveBeenCalledTimes(2);
    await vi.advanceTimersByTimeAsync(12_001);
    expect(transfers()[id]?.status).toBe('failed');
    expect(send).toHaveBeenCalledTimes(5);
    vi.useRealTimers();
    useTransferStore.getState().clearFailed();
    expect(transfers()[id]?.remaining).toEqual(['cover']);
    expect(queue.queueUpload(book, 1, owner)).toBeNull();
    send.mockResolvedValueOnce(deleted());
    queue.retryTransfer(id);
    await vi.waitFor(() => expect(transfers()[id]?.status).toBe('completed'));
    expect(paths().filter((part) => part === 'book.epub')).toHaveLength(1);
  });

  it('does not discard a pending private removal through cancel or clear', async () => {
    queue.pauseQueue();
    const id = queue.queueDelete(book, 1, false, owner)!;
    queue.cancelTransfer(id);
    useTransferStore.getState().clearAll();
    expect(transfers()[id]?.status).toBe('pending');
    send.mockImplementation(async () => deleted());
    queue.resumeQueue();
    await vi.waitFor(() => expect(transfers()[id]?.status).toBe('completed'));
    useTransferStore.getState().clearCompleted();
    expect(transfers()[id]).toBeUndefined();
  });

  it.each(['receipt', 'save', 'metadata'])(
    'merges cloud-only confirmation with the current device state during %s',
    async (stage) => {
      book.downloadedAt = book.coverDownloadedAt = 1;
      local.add('book.epub');
      local.add('cover.png');
      const gate = Promise.withResolvers<void>();
      const started = Promise.withResolvers<void>();
      if (stage === 'save')
        beforeSave = () => {
          started.resolve();
          return gate.promise;
        };
      send.mockImplementation(async () => {
        if (stage !== 'save') {
          started.resolve();
          await gate.promise;
        }
        return deleted();
      });
      const id = queue.queueDelete(book, 1, false, owner)!;
      await started.promise;
      book = { ...book, title: 'Revised title', updatedAt: 4 };
      if (stage !== 'metadata') {
        await deleteBook(fs, book, 'local', { removeLocalCover: true });
        book = { ...book, deletedAt: 4, downloadedAt: null, coverDownloadedAt: null };
        expect(queue.queueDelete(book, 1, false, owner)).toBe(id);
      }
      const latest = { ...book, uploadedAt: null };
      gate.resolve();
      await vi.waitFor(() => expect(transfers()[id]?.status).toBe('completed'));
      expect(paths()).toEqual(['book.epub', 'cover.png']);
      expect(book.updatedAt).toBeGreaterThan(latest.updatedAt);
      expect(book).toEqual({ ...latest, syncedAt: null, updatedAt: book.updatedAt });
      expect(local.size).toBe(stage === 'metadata' ? 2 : 0);
      expect(useLibraryStore.getState().visibleLibrary).toHaveLength(stage === 'metadata' ? 1 : 0);
    },
  );

  it('retries only the lost receipt and accepts an already removed object', async () => {
    vi.useFakeTimers();
    send
      .mockRejectedValueOnce(new Error('Lost response'))
      .mockResolvedValueOnce(deleted())
      .mockResolvedValueOnce(deleted());
    const id = queue.queueDelete(book, 1, false, owner)!;
    await vi.advanceTimersByTimeAsync(1999);
    expect(paths()).toEqual(['book.epub', 'cover.png']);
    await vi.advanceTimersByTimeAsync(1);
    expect(transfers()[id]?.status).toBe('completed');
    expect(paths()).toEqual(['book.epub', 'cover.png', 'book.epub']);
    expect(book.uploadedAt).toBeNull();
  });

  it('accepts a missing optional cover but rejects a generic 404 or a mismatched success body', async () => {
    send.mockResolvedValueOnce(deleted()).mockResolvedValueOnce(missing());
    await deleteBook(fs, book, 'cloud');
    expect(book.uploadedAt).toBeNull();
    for (const invalid of [
      missing(),
      Response.json({ error: 'Wrong route' }, { status: 404 }),
      Response.json({}),
    ]) {
      book.uploadedAt = 3;
      send.mockResolvedValueOnce(invalid).mockResolvedValueOnce(deleted());
      await expect(deleteBook(fs, book, 'cloud')).rejects.toThrow();
      expect(book.uploadedAt).toBe(3);
    }
  });

  it('shows pending cleanup and preserves per-object receipts through a retry by the same owner', async () => {
    send
      .mockResolvedValueOnce(deleted())
      .mockResolvedValueOnce(Response.json({ state: 'cleanup_pending' }, { status: 202 }));
    const id = queue.queueDelete(book, 1, true, owner)!;
    await vi.waitFor(() => expect(transfers()[id]?.error).toMatch(/cleanup.*pending/i));
    expect(transfers()[id]?.status).toBe('cleanup_pending');
    expect(queue.queueUpload(book, 1, owner)).toBeNull();
    expect(queue.queueDownload(book, 1, owner)).toBeNull();
    expect(book.uploadedAt).toBe(3);
    expect(eventDispatcher.dispatch).toHaveBeenCalledWith(
      'toast',
      expect.objectContaining({ message: expect.stringMatching(/cleanup.*pending/i) }),
    );
    signIn(other);
    queue.retryTransfer(id);
    expect(send).toHaveBeenCalledTimes(2);
    signIn(owner);
    send.mockResolvedValueOnce(deleted());
    queue.retryTransfer(id);
    await vi.waitFor(() => expect(transfers()[id]?.status).toBe('completed'));
    expect(paths()).toEqual(['book.epub', 'cover.png', 'cover.png']);
    expect(book.uploadedAt).toBeNull();
  });

  it('makes a confirmed cloud deletion newer than the last sync even with a slow clock', async () => {
    const revision = Date.now() + 500;
    book.updatedAt = book.syncedAt = revision;
    book.downloadedAt = 2;
    send.mockImplementation(async () => deleted());
    const id = queue.queueDelete(book, 1, false, owner)!;
    await vi.waitFor(() => expect(transfers()[id]?.status).toBe('completed'));
    expect(book).toMatchObject({ uploadedAt: null, downloadedAt: 2 });
    expect(book.updatedAt).toBeGreaterThan(revision);
  });

  it('discards a stale queued download from another tab after device removal', async () => {
    queue.pauseQueue();
    const id = queue.queueDownload(book, 1, owner)!;
    const key = 'readest_transfer_queue:v2:' + owner;
    const stale = localStorage.getItem(key)!;
    await deleteBook(fs, book, 'local', { removeLocalCover: true });
    signIn(other);
    localStorage.setItem(key, stale);
    signIn(owner);
    queue.resumeQueue();
    await vi.waitFor(() => expect(transfers()[id]).toBeUndefined());
    expect(download).not.toHaveBeenCalled();
    expect(queue.queueDownload(book, 1, owner)).toBeTruthy();
    await vi.waitFor(() => expect(download).toHaveBeenCalledOnce());
  });

  it('quarantines one broken removal without losing other jobs or ordinary queue saves', async () => {
    const broken = 'learningbored:remove:v1:' + owner + ':broken';
    queue.pauseQueue();
    localStorage.setItem(broken, '{');
    const id = queue.queueDelete(book, 1, false, owner)!;
    signIn(other);
    signIn(owner);
    expect(transfers()[id]?.status).toBe('pending');
    expect(queue.queueUpload({ ...book, hash: 'broken' }, 1, owner)).toBeNull();
    expect(queue.queueDelete({ ...book, hash: 'broken' }, 1, false, owner)).toBeNull();
    expect(localStorage.getItem(broken)).toBe('{');
    const copy = queue.queueDownload({ ...book, hash: 'intact' }, 1, owner)!;
    expect(localStorage.getItem('readest_transfer_queue:v2:' + owner)).toContain(copy);
    queue.cancelTransfer(copy);
    send.mockImplementation(async () => deleted());
    queue.resumeQueue();
    await vi.waitFor(() => expect(transfers()[id]?.status).toBe('completed'));
    expect(paths()).toEqual(['book.epub', 'cover.png']);
  });

  function inventoryFile(name: string) {
    return {
      book_hash: book.hash,
      file_key: buildReaderPermanentStorageKey(owner, 'Readest/Books/' + book.hash + '/' + name),
      file_size: 20,
      created_at: '2026-12-01',
      updated_at: null,
    };
  }

  it('restores only outstanding inventory keys and prevents a stale upload from republishing', async () => {
    book.hash = 'a'.repeat(32);
    book.downloadedAt = 4;
    const epub = inventoryFile('Grove.epub');
    const cover = inventoryFile('cover.png');
    const snapshot = 'readest_transfer_queue:v2:' + owner;
    queue.pauseQueue();
    const uploadId = queue.queueUpload(book, 10, owner)!;
    const stale = localStorage.getItem(snapshot)!;
    await queue.queueFileRemovals([epub, cover], owner);
    expect(send).not.toHaveBeenCalled();
    const job = Object.values(transfers()).find((t) => t.type === 'delete')!;
    send.mockResolvedValueOnce(
      Response.json(
        {
          success: [epub.file_key],
          pending: [cover.file_key],
          failed: [],
          deletedCount: 1,
          pendingCount: 1,
          failedCount: 0,
        },
        { status: 202 },
      ),
    );
    queue.resumeQueue();
    await vi.waitFor(() => expect(transfers()[job.id]?.status).toBe('cleanup_pending'));
    expect(book).toMatchObject({ uploadedAt: null, downloadedAt: 4 });
    expect(queue.queueUpload(book, 1, owner)).toBeNull();
    signIn(other);
    expect(transfers()).toEqual({});
    localStorage.removeItem(snapshot);
    signIn(owner);
    send.mockResolvedValueOnce(
      Response.json({
        success: [cover.file_key],
        pending: [],
        failed: [],
        deletedCount: 1,
        pendingCount: 0,
        failedCount: 0,
      }),
    );
    queue.retryTransfer(job.id);
    await vi.waitFor(() => expect(transfers()[job.id]?.status).toBe('completed'));
    expect(
      send.mock.calls.map(([, options]) => JSON.parse(String(options?.body)).fileKeys),
    ).toEqual([[epub.file_key, cover.file_key], [cover.file_key]]);
    expect(localStorage.getItem(snapshot)).not.toContain(cover.file_key);
    signIn(other);
    localStorage.setItem(snapshot, stale);
    signIn(owner);
    queue.resumeQueue();
    await vi.waitFor(() => expect(transfers()[uploadId]).toBeUndefined());
    expect(upload).not.toHaveBeenCalled();
  });

  it('keeps a loaded book backed up until the last filename is confirmed removed', async () => {
    book.hash = 'c'.repeat(32);
    const original = { ...book };
    const first = inventoryFile('Grove.epub');
    const second = inventoryFile('Orchard.epub');
    for (const file of [first, second]) {
      send.mockResolvedValueOnce(
        Response.json({
          success: [file.file_key],
          pending: [],
          failed: [],
          deletedCount: 1,
          pendingCount: 0,
          failedCount: 0,
          remainingBookHashes: file === first ? [book.hash] : [],
        }),
      );
      await queue.queueFileRemovals([file], owner);
      await vi.waitFor(() => {
        expect(send).toHaveBeenCalledTimes(file === first ? 1 : 2);
        expect(Object.values(transfers()).every((job) => job.status === 'completed')).toBe(true);
      });
      if (file === first) expect(book).toEqual(original);
    }
    expect(book.uploadedAt).toBeNull();
    expect(
      send.mock.calls.map(([, options]) => JSON.parse(String(options?.body)).fileKeys),
    ).toEqual([[first.file_key], [second.file_key]]);
  });

  it('deletes only the selected cover, preserves the cloud book and refuses foreign keys', async () => {
    book.hash = 'b'.repeat(32);
    const cover = inventoryFile('cover.png');
    await expect(
      queue.queueFileRemovals(
        [{ ...cover, file_key: cover.file_key.replace(owner, other) }],
        owner,
      ),
    ).rejects.toThrow();
    expect(send).not.toHaveBeenCalled();
    send.mockResolvedValueOnce(
      Response.json({
        success: [cover.file_key],
        pending: [],
        failed: [],
        deletedCount: 1,
        pendingCount: 0,
        failedCount: 0,
      }),
    );
    await queue.queueFileRemovals([cover], owner);
    await vi.waitFor(() => expect(Object.values(transfers())[0]?.status).toBe('completed'));
    expect(book.uploadedAt).toBe(3);
    expect(send).toHaveBeenCalledOnce();
    expect(JSON.parse(String(send.mock.calls[0]![1]?.body)).fileKeys).toEqual([cover.file_key]);
  });

  it('settles a standalone file without leaving its encoded name in a journal key', async () => {
    const file = {
      file_key: buildReaderPermanentStorageKey(owner, 'Readest/Books/Example.epub'),
      book_hash: null,
      file_size: 20,
      created_at: '2026-12-01',
      updated_at: null,
    };
    send.mockResolvedValueOnce(
      Response.json({
        success: [file.file_key],
        pending: [],
        failed: [],
        deletedCount: 1,
        pendingCount: 0,
        failedCount: 0,
      }),
    );
    await queue.queueFileRemovals([file], owner);
    await vi.waitFor(() => expect(Object.values(transfers())[0]?.status).toBe('completed'));
    expect(
      Object.keys(localStorage).some((key) => key.includes(encodeURIComponent(file.file_key))),
    ).toBe(false);
    expect(book.uploadedAt).toBe(3);
  });

  it('stops before deleting the second file if the account changed', async () => {
    send.mockImplementationOnce(async () => {
      signIn(other);
      return deleted();
    });
    await expect(deleteBook(fs, book, 'cloud')).rejects.toThrow();
    expect(send).toHaveBeenCalledOnce();
    expect(book.uploadedAt).toBe(3);
  });

  it('blocks stale inventory, statistics and bulk removal before dispatch', async () => {
    signIn(other);
    send.mockImplementation(async () => Response.json({}));
    await expect(getStorageStats(owner)).rejects.toThrow();
    await expect(listFiles({}, owner)).rejects.toThrow();
    await expect(purgeFiles([owner + '/fiction'], true, owner)).rejects.toThrow();
    expect(send).not.toHaveBeenCalled();
  });
});
