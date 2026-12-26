import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { deleteBook, uploadBook } from '@/services/cloudService';
import { transferManager as queue } from '@/services/transferManager';
import { useTransferStore } from '@/store/transferStore';
import { useLibraryStore } from '@/store/libraryStore';
import { uploadPrivateReaderFile } from '@/integrations/learningbored/upload-session-client';
import { eventDispatcher } from '@/utils/event';
import { getStorageStats, listFiles, purgeFiles } from '@/libs/storage';
import { removalScope } from '@/integrations/learningbored/cloud-deletion';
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
vi.mock('@/integrations/learningbored/upload-session-client', () => ({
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
    const key = new URL(String(url), 'https://reader.localhost').searchParams.get('fileKey')!;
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
    vi.unstubAllEnvs();
    vi.unstubAllGlobals();
  });

  it('discards queued copies on removal, even after reloading the paused queue', async () => {
    book.uploadedAt = null;
    queue.pauseQueue();
    queue.queueAutoUpload(book, owner, (key) => key);
    queue.queueDownload(book, 10, owner);
    // Neither an unstarted copy nor a cleared marker proves prior objects are absent.
    send.mockResolvedValueOnce(missing()).mockResolvedValueOnce(missing());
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
    send.mockResolvedValueOnce(missing()).mockResolvedValueOnce(deleted());
    const id = queue.queueDelete(book, 1, false, owner)!;
    await vi.waitFor(() => expect(transfers()[id]?.status).toBe('completed'));
    expect(paths()).toEqual(['book.epub', 'cover.png']);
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

  it('keeps a local-only cover until full removal is requested', async () => {
    local.add('book.epub');
    local.add('cover.png');
    await deleteBook(fs, book, 'local');
    expect([...local]).toEqual(['cover.png']);
    await deleteBook(fs, book, 'local', { removeLocalCover: true });
    expect(local.size).toBe(0);
    expect(send).not.toHaveBeenCalled();
  });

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
      const copy = queue.queueUpload(book, 1, owner)!;
      await vi.waitFor(() => expect(transfers()[copy]?.status).toBe('failed'));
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
      send.mockImplementation(async () => (remote.delete(paths().at(-1)!) ? deleted() : missing()));
      book.deletedAt = 4;
      const id = queue.queueDelete(book, 1, false, owner)!;
      await vi.waitFor(() => expect(transfers()[id]?.status).toBe('completed'));
      expect(paths()).toEqual(['book.epub', 'cover.png']);
      expect(remote.size).toBe(0);
      expect(local.size).toBe(0);
    },
  );

  it('keeps an unconfirmed private removal retryable when failed history is cleared', async () => {
    send.mockResolvedValueOnce(deleted()).mockImplementation(async () => Response.error());
    const id = queue.queueDelete(book, 1, false, owner)!;
    await vi.waitFor(() => expect(transfers()[id]?.status).toBe('failed'));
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
      expect(book).toEqual(latest);
      expect(local.size).toBe(stage === 'metadata' ? 2 : 0);
      expect(useLibraryStore.getState().visibleLibrary).toHaveLength(stage === 'metadata' ? 1 : 0);
    },
  );

  it('retries only the lost receipt and accepts an already removed object', async () => {
    send
      .mockRejectedValueOnce(new Error('Lost response'))
      .mockResolvedValueOnce(deleted())
      .mockResolvedValueOnce(missing());
    const id = queue.queueDelete(book, 1, false, owner)!;
    await vi.waitFor(() => expect(transfers()[id]?.status).toBe('completed'));
    expect(paths()).toEqual(['book.epub', 'cover.png', 'book.epub']);
    expect(book.uploadedAt).toBeNull();
  });

  it('accepts a missing optional cover but rejects a generic 404 or a mismatched success body', async () => {
    send.mockResolvedValueOnce(deleted()).mockResolvedValueOnce(missing());
    await deleteBook(fs, book, 'cloud');
    expect(book.uploadedAt).toBeNull();
    for (const invalid of [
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
