import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createElement } from 'react';
import { cleanup, render } from '@testing-library/react';
import TransferQueuePanel from '@/app/library/components/TransferQueuePanel';
import { downloadBook, uploadBook } from '@/services/cloudService';
import { transferManager as queue } from '@/services/transferManager';
import { WebAppService } from '@/services/webAppService';
import { useTransferStore } from '@/store/transferStore';
import type { Book } from '@/types/book';
import type { AppService, FileSystem } from '@/types/system';

vi.mock('@/utils/event', () => ({ eventDispatcher: { dispatch: vi.fn() } }));
vi.mock('@/utils/access', () => ({ getUserID: async () => owner }));
vi.mock('@/utils/book', () => ({
  getDir: (book: Book) => book.hash,
  getLocalBookFilename: (book: Book) => book.hash + '/book.epub',
  getRemoteBookFilename: (book: Book) => book.hash + '/book.epub',
  getCoverFilename: (book: Book) => book.hash + '/cover.png',
}));
vi.mock('@/services/environment', () => ({
  isPWA: () => false,
  getAPIBaseUrl: () => '/api',
  isWebAppPlatform: () => true,
  isTauriAppPlatform: () => false,
}));
vi.mock('@/services/constants', () => ({
  CLOUD_BOOKS_SUBDIR: 'Readest/Books',
  LOCAL_BOOKS_SUBDIR: 'Readest/Books',
}));
vi.mock('@/services/bookService', () => ({}));
vi.mock('@/services/fontService', () => ({}));
vi.mock('@/services/imageService', () => ({}));
vi.mock('@/services/libraryService', () => ({}));
vi.mock('@/services/settingsService', () => ({}));
vi.mock('@/context/AuthContext', () => ({ useAuth: () => ({ user: { id: owner } }) }));
vi.mock('@/context/EnvContext', () => ({ useEnv: () => ({}) }));
vi.mock('@/hooks/useTranslation', () => ({ useTranslation: () => (key: string) => key }));
vi.mock('@/hooks/useResponsiveSize', () => ({ useResponsiveSize: () => 18 }));
vi.mock('@/hooks/useKeyDownActions', () => ({ useKeyDownActions: () => null }));

const owner = '00000000-0000-4000-8000-000000000001';
const book: Book = {
  hash: 'a'.repeat(32),
  title: 'The Olive Grove',
  author: 'A. Writer',
  format: 'EPUB',
  createdAt: 1,
  updatedAt: 2,
};
const openFile = vi.fn(async (_path: string, _base: string, name: string) => ({
  name,
  size: 1,
  slice: () => ({ arrayBuffer: async () => new Uint8Array([5]).buffer }),
}));
const exists = vi.fn(async () => true);
const fs = { exists, openFile } as unknown as FileSystem;
const writeFile = vi.fn();
const app = { writeFile } as unknown as AppService;
const upload = vi.fn(uploadBook.bind(null, fs, async (path) => path));
const download = vi.fn(downloadBook.bind(null, app, fs, 'Books'));
app.uploadBook = upload;
app.downloadBook = download;
const update = vi.fn();
const fetchFile = vi.fn<typeof fetch>();

describe('private Reader transfer cancellation', () => {
  beforeEach(async () => {
    vi.clearAllMocks();
    vi.stubEnv('NEXT_PUBLIC_LEARNINGBORED_DEPLOYMENT_PROFILE', 'private_beta');
    vi.stubGlobal('fetch', fetchFile);
    localStorage.clear();
    const session = { user: { id: owner }, access_token: 'fictional' };
    localStorage.setItem('user', JSON.stringify(session.user));
    localStorage.setItem('token', session.access_token);
    queue.setSession(session);
    await queue.initialize(
      app,
      () => [book],
      update,
      (key) => key,
    );
  });

  afterEach(() => {
    cleanup();
    queue.setSession(null);
    vi.unstubAllEnvs();
    vi.unstubAllGlobals();
  });

  it('keeps scheduled copies stopped across resume and retrying unrelated failures', () => {
    queue.pauseQueue();
    const id = queue.queueUpload(book, 10, owner)!;
    queue.cancelTransfer(id);
    queue.retryAllFailed();
    queue.resumeQueue();
    expect(useTransferStore.getState().transfers[id]?.status).toBe('cancelled');
    expect(upload).not.toHaveBeenCalled();
    queue.pauseQueue();
    queue.retryTransfer(id);
    expect(useTransferStore.getState().transfers[id]?.status).toBe('pending');
  });

  it('does not open the book after cancelling an in-flight cover upload', async () => {
    const pending = Promise.withResolvers<void>();
    fetchFile.mockImplementation(async (_url, init) => {
      await pending.promise;
      return Response.json({
        uploadId: JSON.parse(String(init?.body)).uploadId,
        state: 'ready',
        chunkSize: 8388608,
        nextChunkIndex: 1,
        byteSize: 1,
      });
    });
    const id = queue.queueUpload(book, 10, owner)!;
    await vi.waitFor(() => expect(fetchFile).toHaveBeenCalledTimes(1));
    queue.cancelTransfer(id);
    pending.resolve();
    await expect(upload.mock.results[0]!.value).rejects.toMatchObject({ name: 'AbortError' });
    expect(fetchFile.mock.calls[0]![1]?.signal?.aborted).toBe(true);
    expect(openFile).toHaveBeenCalledTimes(1);
    expect(fetchFile).toHaveBeenCalledTimes(1);
    expect(update).not.toHaveBeenCalled();
    expect(useTransferStore.getState().transfers[id]?.status).toBe('cancelled');
    const panel = render(createElement(TransferQueuePanel));
    expect(panel.getByText(/already sent.*Retry.*removal/)).toBeTruthy();
    expect(panel.getByRole('button', { name: 'Retry' })).toBeTruthy();
    expect(panel.queryByRole('button', { name: /Retry All|Retry failed transfers/ })).toBeNull();
  });

  it.each(['url', 'bytes'])(
    'stops a late download response during %s before writing',
    async (stage) => {
      exists.mockResolvedValueOnce(false).mockResolvedValueOnce(false);
      const pending = Promise.withResolvers<void>();
      fetchFile.mockImplementation(async (url) => {
        const bytes = url === 'synthetic';
        if (stage === (bytes ? 'bytes' : 'url')) await pending.promise;
        return bytes
          ? new Response(new Uint8Array([5]), { headers: { 'Content-Length': '1' } })
          : Response.json({ downloadUrl: 'synthetic' });
      });
      const id = queue.queueDownload(book, 10, owner)!;
      const calls = stage === 'url' ? 1 : 2;
      await vi.waitFor(() => expect(fetchFile).toHaveBeenCalledTimes(calls));
      queue.cancelTransfer(id);
      pending.resolve();
      await expect(download.mock.results[0]!.value).rejects.toMatchObject({ name: 'AbortError' });
      expect(fetchFile).toHaveBeenCalledTimes(calls);
      expect(fetchFile.mock.calls.every(([, init]) => init?.signal?.aborted)).toBe(true);
      expect(writeFile).not.toHaveBeenCalled();
      expect(update).not.toHaveBeenCalled();
      expect(useTransferStore.getState().transfers[id]?.status).toBe('cancelled');
      expect(render(createElement(TransferQueuePanel)).getByText(/already saved/)).toBeTruthy();
    },
  );

  it('rechecks cancellation after waiting for the local write lock', async () => {
    const locked = Promise.withResolvers<void>();
    const release = Promise.withResolvers<void>();
    vi.stubGlobal('navigator', {
      locks: {
        request: async (key: string, run: () => Promise<void>) => {
          if (key.startsWith('learningbored:device:')) {
            locked.resolve();
            await release.promise;
          }
          return run();
        },
      },
    });
    exists.mockResolvedValueOnce(true).mockResolvedValueOnce(false);
    fetchFile
      .mockResolvedValueOnce(Response.json({ downloadUrl: 'synthetic' }))
      .mockResolvedValueOnce(
        new Response(new Uint8Array([5]), { headers: { 'Content-Length': '1' } }),
      );
    const id = queue.queueDownload(book, 10, owner)!;
    await locked.promise;
    queue.cancelTransfer(id);
    release.resolve();
    await expect(download.mock.results[0]!.value).rejects.toMatchObject({ name: 'AbortError' });
    expect(writeFile).not.toHaveBeenCalled();
    expect(update).not.toHaveBeenCalled();
  });

  it('blocks remote fallback before dispatch in private Reader and preserves ordinary range cancellation', async () => {
    const controller = new AbortController();
    const service = new WebAppService();
    service.fs = { ...service.fs, exists: async () => false, writeFile };
    fetchFile.mockImplementation(async (_url, init) => {
      if (init?.method === 'HEAD')
        return new Response(null, { headers: { 'Content-Length': '2048000' } });
      controller.abort();
      return new Response(new Uint8Array([5]));
    });
    const linked = { ...book, url: 'https://fictional.invalid/book.epub' };
    await expect(service.uploadBook(linked, undefined, controller.signal)).rejects.toThrow(
      'Book file not uploaded',
    );
    expect(fetchFile).not.toHaveBeenCalled();
    expect(writeFile).not.toHaveBeenCalled();

    vi.stubEnv('NEXT_PUBLIC_LEARNINGBORED_DEPLOYMENT_PROFILE', undefined);
    vi.stubEnv('NEXT_PUBLIC_LEARNINGBORED_ENABLED', undefined);
    await expect(service.uploadBook(linked, undefined, controller.signal)).rejects.toMatchObject({
      name: 'AbortError',
    });
    expect(fetchFile).toHaveBeenCalledTimes(2);
    expect(fetchFile.mock.calls.every(([, init]) => init?.signal === controller.signal)).toBe(true);
    expect(writeFile).not.toHaveBeenCalled();
  });

  it.each(['opening', 'writing'])('stops IndexedDB while %s a download', async (stage) => {
    const controller = new AbortController();
    const service = new WebAppService();
    const abort = vi.fn();
    const tx = {
      abort,
      objectStore: () => ({
        put: () =>
          queueMicrotask(() => {
            controller.abort();
            if (abort.mock.calls.length) tx.onabort();
            else tx.oncomplete();
          }),
      }),
      oncomplete: () => {},
      onabort: () => {},
    };
    const transaction = vi.fn(() => tx);
    const request = { result: { transaction }, onsuccess: () => {} };
    vi.stubGlobal('indexedDB', { open: () => request });
    const write = service.writeFile('book.epub', 'Books', 'fictional', controller.signal);
    if (stage === 'opening') controller.abort();
    request.onsuccess();
    await expect(write).rejects.toMatchObject({ name: 'AbortError' });
    expect(transaction).toHaveBeenCalledTimes(stage === 'opening' ? 0 : 1);
    expect(abort).toHaveBeenCalledTimes(stage === 'opening' ? 0 : 1);
  });
});
