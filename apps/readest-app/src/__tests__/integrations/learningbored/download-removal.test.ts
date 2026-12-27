import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, renderHook } from '@testing-library/react';
import { useBooksSync } from '@/app/library/hooks/useBooksSync';
import { useLibraryStore } from '@/store/libraryStore';
import { useBookDataStore } from '@/store/bookDataStore';
import { deleteBook, downloadBook, downloadBookCovers } from '@/services/cloudService';
import { transferManager as queue } from '@/services/transferManager';
import { useTransferStore } from '@/store/transferStore';
import { deviceRemoved } from '@/integrations/learningbored/download-removal';
import { reserveRemoval, settleRemoval } from '@/integrations/learningbored/removal-journal';
import { webDownload } from '@/utils/transfer';
import type { Book } from '@/types/book';
import type { AppService, FileSystem } from '@/types/system';

vi.mock('@/utils/event', () => ({ eventDispatcher: { dispatch: vi.fn() } }));
vi.mock('@/utils/access', () => ({}));
vi.mock('@/utils/book', () => ({
  getDir: (book: Book) => book.hash,
  getLocalBookFilename: (book: Book) => book.hash + '/book.epub',
  getRemoteBookFilename: (book: Book) => book.hash + '/book.epub',
  getCoverFilename: (book: Book) => book.hash + '/cover.png',
}));
vi.mock('@/services/environment', () => ({
  getAPIBaseUrl: () => '/api',
  isWebAppPlatform: () => true,
  isTauriAppPlatform: () => false,
}));
vi.mock('@/services/constants', () => ({
  CLOUD_BOOKS_SUBDIR: 'Readest/Books',
  SYNC_BOOKS_INTERVAL_SEC: 0,
}));
vi.mock('@/utils/transfer', () => ({ webDownload: vi.fn() }));
vi.mock('@/context/AuthContext', () => ({ useAuth: () => ({ user: { id: owner } }) }));
vi.mock('@/context/EnvContext', () => ({ useEnv: () => ({ appService: app }) }));
vi.mock('@/hooks/useSync', () => ({
  useSync: () => ({ syncedBooks, syncBooks, lastSyncedAtBooks: 3 }),
}));
vi.mock('@/hooks/useTranslation', () => ({ useTranslation: () => (key: string) => key }));

const owner = '00000000-0000-4000-8000-000000000001';
const olive = 'a'.repeat(32);
const pine = 'b'.repeat(32);
const files = new Set<string>();
const fs = {
  exists: async (name: string) => files.has(name.replace(/^Books\//, '')),
  removeFile: async (name: string) => files.delete(name),
  createDir: vi.fn(),
} as unknown as FileSystem;
const write = vi.fn(async (path: string) => {
  files.add(path.replace(/^Books\//, ''));
});
let syncedBooks: Book[];
const syncBooks = vi.fn();
const save = vi.fn();
const app = {
  writeFile: write,
  deleteFile: async (path: string) => files.delete(path.replace(/^Books\//, '')),
  deleteBook: deleteBook.bind(null, fs),
  downloadBookCovers: (batch: Book[]) => downloadBookCovers(app, fs, 'Books', batch),
  generateCoverImageUrl: vi.fn(),
  saveLibraryBooks: save,
} as unknown as AppService;
const response = () => ({ headers: {}, blob: new Blob(['synthetic']) });
const fetchFile = vi.fn<typeof fetch>();
let book: Book;

describe('private Reader downloads during removal', () => {
  beforeEach(async () => {
    vi.stubEnv('NEXT_PUBLIC_LEARNINGBORED_DEPLOYMENT_PROFILE', 'private_beta');
    vi.stubGlobal('fetch', fetchFile);
    vi.clearAllMocks();
    localStorage.clear();
    files.clear();
    book = {
      hash: olive,
      title: 'The Olive Grove',
      author: 'A. Writer',
      format: 'EPUB',
      createdAt: 1,
      updatedAt: 2,
      uploadedAt: 3,
    };
    const session = { user: { id: owner }, access_token: 'fictional' };
    localStorage.setItem('user', JSON.stringify(session.user));
    localStorage.setItem('token', session.access_token);
    queue.setSession(session);
    await queue.initialize(
      app,
      () => [book],
      async (updated) => {
        book = updated;
      },
      (key) => key,
    );
    fetchFile.mockImplementation(async (_url, init) => {
      if (init?.method === 'DELETE') return Response.json({ state: 'deleted' });
      if (init?.method === 'POST') {
        const { fileKeys } = JSON.parse(String(init.body)) as { fileKeys: string[] };
        return Response.json({
          downloadUrls: Object.fromEntries(fileKeys.map((key) => [key, 'cover'])),
        });
      }
      return Response.json({ downloadUrl: 'book' });
    });
    vi.mocked(webDownload).mockImplementation(async () => response());
  });

  afterEach(() => {
    cleanup();
    queue.setSession(null);
    vi.unstubAllEnvs();
    vi.unstubAllGlobals();
  });

  it.each([true, false])(
    'does not restore bytes or timestamps after confirmed deletion (redownload %s)',
    async (redownload) => {
      files.add(olive + '/cover.png');
      if (redownload) files.add(olive + '/book.epub');
      const pending = Promise.withResolvers<void>();
      if (redownload) vi.mocked(webDownload).mockResolvedValueOnce(response());
      vi.mocked(webDownload).mockImplementationOnce(async () => {
        await pending.promise;
        return response();
      });
      const stale = { ...book };
      const download = downloadBook(app, fs, 'Books', stale, false, redownload);
      await vi.waitFor(() => expect(webDownload).toHaveBeenCalledTimes(redownload ? 2 : 1));
      queue.prepareRemoval(book, owner);
      await deleteBook(fs, book, 'local', { removeLocalCover: true });
      book.deletedAt = 4;
      const id = queue.queueDelete(book, 1, false, owner)!;
      await vi.waitFor(() =>
        expect(useTransferStore.getState().transfers[id]?.status).toBe('completed'),
      );
      expect(fetchFile.mock.calls.filter(([, init]) => init?.method === 'DELETE')).toHaveLength(2);
      expect(files.size).toBe(0);
      pending.resolve();
      await expect(download).rejects.toThrow();
      expect(files.size).toBe(0);
      expect(stale.downloadedAt).toBeUndefined();
      expect(stale.coverDownloadedAt).toBeUndefined();
      expect(book.deletedAt).toBe(4);
    },
  );

  it('blocks a stale tab opening a book after device removal while cloud deletion is still pending', async () => {
    const stale = { ...book };
    const pending = Promise.withResolvers<Response>();
    fetchFile.mockImplementationOnce(() => pending.promise);
    const job = queue.prepareRemoval(book, owner, 'both')!;
    const removing = deleteBook(fs, book, 'both');
    await vi.waitFor(() => expect(fetchFile).toHaveBeenCalledOnce());
    expect(deviceRemoved(owner, book.hash)).toBe(true);

    vi.resetModules();
    const tab = await import('@/integrations/learningbored/transfer-account');
    tab.updateTransferSession({ user: { id: owner }, access_token: 'fictional' });
    const other = await import('@/services/cloudService');
    try {
      await expect(other.downloadBook(app, fs, 'Books', stale)).rejects.toThrow();
    } finally {
      pending.resolve(Response.json({ state: 'deleted' }));
      await removing;
      settleRemoval(owner, job, true);
    }
    expect(webDownload).not.toHaveBeenCalled();
    expect(files.size).toBe(0);
    expect(stale.downloadedAt).toBeUndefined();
    expect(deviceRemoved(owner, book.hash)).toBe(true);
  });

  it('invalidates an in-flight cloud URL even when removal settles without a device deletion', async () => {
    files.add(olive + '/cover.png');
    const stale = { ...book };
    const pending = Promise.withResolvers<void>();
    vi.mocked(webDownload).mockImplementationOnce(async () => {
      await pending.promise;
      return response();
    });
    const download = downloadBook(app, fs, 'Books', stale);
    await vi.waitFor(() => expect(webDownload).toHaveBeenCalledOnce());
    const job = reserveRemoval(owner, book, false, 1, false);
    settleRemoval(owner, job, false);
    pending.resolve();
    await expect(download).rejects.toThrow();
    expect(files.has(olive + '/book.epub')).toBe(false);
    expect(stale.downloadedAt).toBeUndefined();
    // A new cloud copy after settlement may be downloaded normally.
    await downloadBook(app, fs, 'Books', book);
    expect(book.downloadedAt).toBeGreaterThan(0);
  });

  it('lets other books in a delayed cover batch finish without resurrecting a removed cover', async () => {
    const stale = { ...book };
    const other = { ...book, hash: pine };
    const pending = Promise.withResolvers<void>();
    vi.mocked(webDownload).mockImplementation(async () => {
      await pending.promise;
      return response();
    });
    const batch = downloadBookCovers(app, fs, 'Books', [stale, other]);
    await vi.waitFor(() => expect(webDownload).toHaveBeenCalledTimes(2));
    await deleteBook(fs, book, 'both');
    pending.resolve();
    await batch;
    expect([...files]).toEqual([pine + '/cover.png']);
    expect(stale.coverDownloadedAt).toBeUndefined();
    expect(other.coverDownloadedAt).toBeGreaterThan(0);
  });

  it('settles an already-started write before local removal and permits a fresh download', async () => {
    files.add(olive + '/cover.png');
    const pending = Promise.withResolvers<void>();
    write.mockImplementationOnce(async () => {
      await pending.promise;
      files.add(olive + '/book.epub');
    });
    const download = downloadBook(app, fs, 'Books', { ...book });
    await vi.waitFor(() => expect(write).toHaveBeenCalledOnce());
    const deletion = deleteBook(fs, book, 'local');
    await new Promise((resolve) => setTimeout(resolve, 0));
    pending.resolve();
    await Promise.all([expect(download).rejects.toThrow(), deletion]);
    expect([...files]).toEqual([olive + '/cover.png']);
    expect(book.uploadedAt).toBe(3);
    await downloadBook(app, fs, 'Books', book);
    expect(files.has(olive + '/book.epub')).toBe(true);
    expect(book.downloadedAt).toBeGreaterThan(0);
  });

  it('blocks stale writes from a separate tab and suppresses cover sync until explicit download', async () => {
    const pending = Promise.withResolvers<void>();
    vi.mocked(webDownload).mockImplementationOnce(async () => {
      await pending.promise;
      return response();
    });
    const download = downloadBook(app, fs, 'Books', { ...book });
    await vi.waitFor(() => expect(webDownload).toHaveBeenCalledOnce());
    // Independent module state, with the same browser storage and verified owner.
    vi.resetModules();
    const tab = await import('@/integrations/learningbored/transfer-account');
    tab.updateTransferSession({ user: { id: owner }, access_token: 'fictional' });
    const other = await import('@/services/cloudService');
    await other.deleteBook(fs, book, 'local', { removeLocalCover: true });
    pending.resolve();
    await expect(download).rejects.toThrow();
    expect(write).not.toHaveBeenCalled();
    syncedBooks = [{ ...book, updatedAt: 4 }];
    useLibraryStore.getState().setLibrary([book]);
    renderHook(() => useBooksSync());
    await vi.waitFor(() => expect(save).toHaveBeenCalled());
    expect(files.size).toBe(0);
    await downloadBook(app, fs, 'Books', book);
    expect(files.size).toBe(2);
    expect(book.coverDownloadedAt).toBeTruthy();
  });

  it('discards a write that landed across tabs without Web Locks', async () => {
    const started = Promise.withResolvers<void>();
    const pending = Promise.withResolvers<void>();
    write.mockImplementationOnce(async (path) => {
      started.resolve();
      await pending.promise;
      files.add(path.replace(/^Books\//, ''));
    });
    const download = downloadBook(app, fs, 'Books', { ...book });
    await started.promise;
    vi.resetModules();
    const tab = await import('@/integrations/learningbored/transfer-account');
    tab.updateTransferSession({ user: { id: owner }, access_token: 'fictional' });
    const other = await import('@/services/cloudService');
    await other.deleteBook(fs, book, 'local', { removeLocalCover: true });
    pending.resolve();
    await expect(download).rejects.toThrow();
    expect(files.size).toBe(0);
  });

  it('serializes final writes and removals under the same device lock', async () => {
    const request = vi.fn(async (_: string, run: () => Promise<void>) => run());
    vi.stubGlobal('navigator', { locks: { request } });
    await downloadBook(app, fs, 'Books', book);
    const writes = request.mock.calls.map(([name]) => name);
    expect(writes.length).toBeGreaterThanOrEqual(2);
    await deleteBook(fs, book, 'local', { removeLocalCover: true });
    expect(request).toHaveBeenCalledTimes(writes.length + 1);
    expect(new Set(request.mock.calls.map(([name]) => name)).size).toBe(1);
    expect(files.size).toBe(0);
  });

  it('pushes confirmed cloud removal and resists the pre-removal server record on reload', async () => {
    book.syncedAt = 3;
    book.downloadedAt = book.coverDownloadedAt = 2;
    syncedBooks = [{ ...book }];
    const id = queue.queueDelete(book, 1, false, owner)!;
    await vi.waitFor(() =>
      expect(useTransferStore.getState().transfers[id]?.status).toBe('completed'),
    );
    useLibraryStore.getState().setLibrary([JSON.parse(JSON.stringify(book))]);
    const { result } = renderHook(() => useBooksSync());
    await vi.waitFor(() => expect(save).toHaveBeenCalled());
    await result.current.pushLibrary();
    expect(syncBooks).toHaveBeenCalledWith(
      [expect.objectContaining({ uploadedAt: null, downloadedAt: 2 })],
      'push',
    );
    expect(useLibraryStore.getState().getBookByHash(book.hash)?.uploadedAt).toBeNull();
  });

  it('ignores a stale page turn after another tab removes the device copy', async () => {
    const stale = { ...book, downloadedAt: 1 };
    useLibraryStore.getState().setLibrary([stale]);
    await deleteBook(fs, { ...stale }, 'local');
    const saveBookConfig = vi.fn();
    const saveConfig = useBookDataStore.getState().saveConfig;
    await saveConfig(
      { getAppService: async () => ({ ...app, saveBookConfig }) } as Parameters<
        typeof saveConfig
      >[0],
      olive,
      {} as Parameters<typeof saveConfig>[2],
      {} as Parameters<typeof saveConfig>[3],
    );
    expect(saveBookConfig).not.toHaveBeenCalled();
    expect(save).not.toHaveBeenCalled();
    expect(useLibraryStore.getState().getBookByHash(olive)).toBe(stale);
  });

  it.each([1, 5, 6])(
    'honors deletion over newer progress unless imported again (created %s)',
    async (createdAt) => {
      syncedBooks = [
        { ...book, deletedAt: 5, updatedAt: createdAt === 6 ? 11 : 5, uploadedAt: null },
      ];
      useLibraryStore
        .getState()
        .setLibrary([{ ...book, createdAt, updatedAt: 10, downloadedAt: 6, deletedAt: null }]);
      renderHook(() => useBooksSync());
      await vi.waitFor(() => expect(save).toHaveBeenCalled());
      expect(useLibraryStore.getState().visibleLibrary).toHaveLength(createdAt === 6 ? 1 : 0);
      expect(webDownload).not.toHaveBeenCalled();
    },
  );

  it('accepts a later import without an optional deletedAt field over a stale removal', async () => {
    syncedBooks = [{ ...book, deletedAt: 4, updatedAt: 9, uploadedAt: null }];
    useLibraryStore
      .getState()
      .setLibrary([{ ...book, createdAt: 6, updatedAt: 6, downloadedAt: 6 }]);
    renderHook(() => useBooksSync());
    await vi.waitFor(() => expect(save).toHaveBeenCalled());
    expect(useLibraryStore.getState().visibleLibrary).toHaveLength(1);
  });

  it('keeps a slow-clock removal pending for push after an older live copy arrives', async () => {
    syncedBooks = [{ ...book, createdAt: 4, updatedAt: 9 }];
    useLibraryStore
      .getState()
      .setLibrary([{ ...book, createdAt: 4, deletedAt: 2, uploadedAt: null, syncedAt: null }]);
    const { result } = renderHook(() => useBooksSync());
    await vi.waitFor(() => expect(save).toHaveBeenCalled());
    expect(useLibraryStore.getState().visibleLibrary).toHaveLength(0);
    await act(async () => result.current.pushLibrary());
    expect(syncBooks).toHaveBeenCalledWith(
      [expect.objectContaining({ createdAt: 4, deletedAt: 2, syncedAt: null })],
      'push',
    );
  });

  it('shows a later backed-up reimport on a previously removed device', async () => {
    syncedBooks = [{ ...book, createdAt: 6, updatedAt: 6, uploadedAt: 6 }];
    useLibraryStore
      .getState()
      .setLibrary([{ ...book, deletedAt: 4, updatedAt: 9, uploadedAt: null }]);
    renderHook(() => useBooksSync());
    await vi.waitFor(() => expect(save).toHaveBeenCalled());
    expect(useLibraryStore.getState().visibleLibrary).toHaveLength(1);
  });

  it('does not import a metadata-only record on another device after cloud removal', async () => {
    syncedBooks = [{ ...book, uploadedAt: null, updatedAt: 4 }];
    useLibraryStore.getState().setLibrary([]);
    renderHook(() => useBooksSync());
    await vi.waitFor(() => expect(save).toHaveBeenCalled());
    expect(useLibraryStore.getState().library).toEqual([]);
    expect(fetchFile).not.toHaveBeenCalled();
  });

  it('keeps a newer local edit without reviving an earlier backup or fetching its cover', async () => {
    syncedBooks = [{ ...book, uploadedAt: null, updatedAt: 4 }];
    useLibraryStore
      .getState()
      .setLibrary([{ ...book, title: 'Edited', updatedAt: 5, downloadedAt: 2 }]);
    renderHook(() => useBooksSync());
    await vi.waitFor(() => expect(save).toHaveBeenCalled());
    expect(useLibraryStore.getState().getBookByHash(olive)).toMatchObject({
      title: 'Edited',
      downloadedAt: 2,
      uploadedAt: null,
    });
    expect(fetchFile).not.toHaveBeenCalled();
  });

  it('does not undo a subsequent re-upload when the removal arrives late', async () => {
    syncedBooks = [{ ...book, uploadedAt: null, updatedAt: 4 }];
    useLibraryStore
      .getState()
      .setLibrary([{ ...book, updatedAt: 5, uploadedAt: 5, coverDownloadedAt: 2 }]);
    renderHook(() => useBooksSync());
    await vi.waitFor(() => expect(save).toHaveBeenCalled());
    expect(useLibraryStore.getState().getBookByHash(olive)?.uploadedAt).toBe(5);
  });

  it('leaves local files intact for cloud-only removal', async () => {
    files.add(olive + '/cover.png');
    files.add(olive + '/book.epub');
    await deleteBook(fs, book, 'cloud');
    expect(files.size).toBe(2);
    expect(book.uploadedAt).toBeNull();
  });

  it('invalidates an outstanding cover URL even if the original account returns after device removal', async () => {
    const pending = Promise.withResolvers<void>();
    fetchFile.mockImplementationOnce(async (_url, init) => {
      const { fileKeys } = JSON.parse(String(init?.body)) as { fileKeys: string[] };
      await pending.promise;
      return Response.json({ downloadUrls: { [fileKeys[0]!]: 'cover' } });
    });
    const stale = { ...book };
    const batch = downloadBookCovers(app, fs, 'Books', [stale]);
    await vi.waitFor(() => expect(fetchFile).toHaveBeenCalledOnce());
    queue.setSession(null);
    await deleteBook(fs, book, 'local', { removeLocalCover: true });
    queue.setSession({ user: { id: owner }, access_token: 'fictional' });
    pending.resolve();
    await batch;
    expect(webDownload).not.toHaveBeenCalled();
    expect(stale.coverDownloadedAt).toBeUndefined();
    expect(files.size).toBe(0);
  });

  it('finishes an outstanding cover metadata save before device removal completes', async () => {
    const pending = Promise.withResolvers<void>();
    save.mockImplementationOnce(() => pending.promise);
    syncedBooks = [{ ...book, updatedAt: 4 }];
    useLibraryStore.getState().setLibrary([book]);
    renderHook(() => useBooksSync());
    await vi.waitFor(() => expect(save).toHaveBeenCalledOnce());
    const removed = vi.fn();
    const deletion = deleteBook(fs, book, 'local', { removeLocalCover: true }).then(removed);
    await new Promise((resolve) => setTimeout(resolve, 0));
    const beforeSave = removed.mock.calls.length;
    pending.resolve();
    await deletion;
    expect(beforeSave).toBe(0);
    expect(removed).toHaveBeenCalledOnce();
    expect(files.size).toBe(0);
  });

  it('keeps the latest tombstone when syncing a delayed cover batch', async () => {
    const pending = Promise.withResolvers<void>();
    vi.mocked(webDownload).mockImplementation(async () => {
      await pending.promise;
      return response();
    });
    syncedBooks = [{ ...book, deletedAt: null, updatedAt: 4 }];
    useLibraryStore.getState().setLibrary([book]);
    renderHook(() => useBooksSync());
    await vi.waitFor(() => expect(webDownload).toHaveBeenCalledOnce());
    await act(async () => {
      const removed = { ...book };
      await deleteBook(fs, removed, 'both');
      useLibraryStore.getState().setLibrary([removed]);
      pending.resolve();
    });
    expect(useLibraryStore.getState().visibleLibrary).toHaveLength(0);
    expect(useLibraryStore.getState().getBookByHash(book.hash)?.deletedAt).toBeTruthy();
    expect(files.size).toBe(0);
    expect(save).toHaveBeenCalledWith([expect.objectContaining({ deletedAt: expect.any(Number) })]);
  });
});
