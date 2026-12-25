import { webcrypto } from 'node:crypto';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { transferManager } from '@/services/transferManager';
import { useTransferStore } from '@/store/transferStore';
import { eventDispatcher } from '@/utils/event';
import { uploadPrivateReaderFile } from '@/integrations/learningbored/upload-session-client';
import type { Book } from '@/types/book';
import type { AppService } from '@/types/system';

vi.mock('@/utils/event', () => ({ eventDispatcher: { dispatch: vi.fn() } }));
vi.mock('@/utils/access', () => ({
  getUserID: async () => JSON.parse(localStorage.getItem('user') ?? 'null')?.id,
  getAccessToken: async () => localStorage.getItem('token'),
}));

const book: Book = {
  hash: 'same-book',
  title: 'The Olive Grove',
  author: 'A. Writer',
  format: 'EPUB',
  createdAt: 1,
  updatedAt: 2,
};
const uploadBook = vi.fn();
const downloadBook = vi.fn();
const deleteBook = vi.fn();
const updateBook = vi.fn();
const send = vi.fn();
const endpoint = '/api/storage/upload';

function initialize() {
  return transferManager.initialize(
    { uploadBook, downloadBook, deleteBook } as unknown as AppService,
    () => [{ ...book }],
    updateBook,
    (key) => key,
  );
}

function mirror(id: string) {
  const session = { user: { id }, access_token: 'fictional-' + id };
  localStorage.setItem('user', JSON.stringify(session.user));
  localStorage.setItem('token', session.access_token);
  return session;
}

function signIn(id: string) {
  transferManager.setSession(mirror(id));
}

function file(onRead: () => void): File {
  return {
    name: 'fictional.epub',
    type: 'application/epub+zip',
    size: 1,
    slice: () => ({
      arrayBuffer: async () => {
        onRead();
        return new Uint8Array([5]).buffer;
      },
    }),
  } as File;
}

describe('private Reader transfer ownership', () => {
  beforeEach(() => {
    vi.stubEnv('NEXT_PUBLIC_LEARNINGBORED_DEPLOYMENT_PROFILE', 'private_beta');
    vi.stubGlobal('crypto', webcrypto);
    vi.stubGlobal('fetch', send);
    vi.clearAllMocks();
    localStorage.clear();
  });

  afterEach(() => {
    transferManager.setSession(null);
    vi.unstubAllEnvs();
    vi.unstubAllGlobals();
  });

  it('warns when import finishes before sign-in without assigning the book to the next account', async () => {
    await initialize();
    mirror('a');
    transferManager.queueAutoUpload(book, 'a', (key) => key);
    expect(eventDispatcher.dispatch).toHaveBeenCalledWith(
      'toast',
      expect.objectContaining({ message: expect.stringMatching(/only on this device/) }),
    );
    expect(JSON.stringify(vi.mocked(eventDispatcher.dispatch).mock.calls)).not.toContain(
      book.title,
    );
    signIn('b');
    expect(useTransferStore.getState().transfers).toEqual({});
    expect(uploadBook).not.toHaveBeenCalled();
  });

  it('ignores the unowned queue and restores paused work only for its authenticated owner', async () => {
    localStorage.setItem(
      'readest_transfer_queue',
      JSON.stringify({
        transfers: {
          legacy: { id: 'legacy', bookHash: book.hash, type: 'upload', status: 'pending' },
        },
        isQueuePaused: true,
      }),
    );
    await initialize();
    expect(useTransferStore.getState().transfers).toEqual({});
    signIn('a');
    transferManager.pauseQueue();
    const upload = transferManager.queueUpload(book, 10, 'a');
    expect(upload).toBeTruthy();
    transferManager.queueDownload(book, 10, 'a');
    transferManager.queueDelete(book, 10, false, 'a');
    signIn('b');
    expect(useTransferStore.getState().transfers).toEqual({});
    expect(transferManager.queueUpload(book, 10, 'a')).toBeNull();
    expect(transferManager.queueUpload(book)).toBeNull();
    expect(transferManager.queueDownload(book, 10, 'a')).toBeNull();
    expect(transferManager.queueDelete(book, 10, false, 'a')).toBeNull();
    transferManager.resumeQueue();
    expect(uploadBook).not.toHaveBeenCalled();
    expect(downloadBook).not.toHaveBeenCalled();
    expect(deleteBook).not.toHaveBeenCalled();
    signIn('a');
    expect(useTransferStore.getState().isQueuePaused).toBe(true);
    expect(useTransferStore.getState().transfers[upload!]?.bookHash).toBe(book.hash);
    expect(Object.keys(useTransferStore.getState().transfers)).toHaveLength(3);
    mirror('b');
    transferManager.resumeQueue();
    expect(uploadBook).not.toHaveBeenCalled();
    signIn('b');
    expect(useTransferStore.getState().transfers).toEqual({});
  });

  it('does not record a completed transfer in a replacement account', async () => {
    signIn('a');
    await initialize();
    uploadBook.mockImplementationOnce(async () => signIn('b'));
    transferManager.queueUpload(book, 1, 'a');
    await vi.waitFor(() => expect(uploadBook).toHaveBeenCalledOnce());
    expect(updateBook).not.toHaveBeenCalled();
    expect(useTransferStore.getState().transfers).toEqual({});
  });

  it('keeps the original owner for every job in a batch even if dispatch changes accounts', async () => {
    await initialize();
    signIn('a');
    transferManager.pauseQueue();
    transferManager.queueUpload(book, 1, 'a');
    transferManager.queueDownload(book, 2, 'a');
    uploadBook.mockImplementationOnce(async () => signIn('b'));
    transferManager.resumeQueue();
    await vi.waitFor(() => expect(uploadBook).toHaveBeenCalledOnce());
    expect(downloadBook).not.toHaveBeenCalled();
    expect(updateBook).not.toHaveBeenCalled();
  });

  it('continues a same-owner upload across token refresh without storing credentials in its queue', async () => {
    await initialize();
    signIn('a');
    transferManager.pauseQueue();
    const id = transferManager.queueUpload(book, 1, 'a');
    send.mockImplementationOnce(async (_url: string, init: RequestInit) => {
      const { uploadId } = JSON.parse(String(init.body));
      return Response.json({
        uploadId,
        state: 'ready',
        chunkSize: 8388608,
        nextChunkIndex: 1,
        byteSize: 1,
      });
    });
    await uploadPrivateReaderFile(
      endpoint,
      file(() => {
        localStorage.setItem('token', 'renewed-a');
        transferManager.setSession({ user: { id: 'a' }, access_token: 'renewed-a' });
      }),
    );
    expect(send.mock.calls[0]?.[1].headers.Authorization).toBe('Bearer renewed-a');
    expect(useTransferStore.getState().transfers[id!]?.status).toBe('pending');
    expect(localStorage.getItem('readest_transfer_queue:v2:a')).not.toContain('fictional-a');
  });

  it('resumes when the same account refreshes in another tab as a job settles', async () => {
    await initialize();
    signIn('a');
    uploadBook.mockImplementationOnce(async () => localStorage.setItem('token', 'renewed-a'));
    const id = transferManager.queueUpload(book, 1, 'a');
    await vi.waitFor(() => {
      expect(useTransferStore.getState().transfers[id!]?.status).toBe('pending');
    });
    expect(updateBook).not.toHaveBeenCalled();
    expect(uploadBook).toHaveBeenCalledOnce();
    transferManager.setSession({ user: { id: 'a' }, access_token: 'renewed-a' });
    await vi.waitFor(() => {
      expect(useTransferStore.getState().transfers[id!]?.status).toBe('completed');
    });
    expect(updateBook).toHaveBeenCalledOnce();
    expect(useTransferStore.getState().activeCount).toBe(0);
  });

  it('refuses a stale owner before hashing a cover or book prepared asynchronously', async () => {
    signIn('b');
    const read = vi.fn();
    await expect(
      uploadPrivateReaderFile(endpoint, file(read), undefined, book.hash, 'a'),
    ).rejects.toThrow();
    expect(read).not.toHaveBeenCalled();
    expect(send).not.toHaveBeenCalled();
  });

  it('rejects a switch during asynchronous hashing before sending metadata', async () => {
    signIn('a');
    await expect(
      uploadPrivateReaderFile(
        endpoint,
        file(() => signIn('b')),
      ),
    ).rejects.toThrow();
    expect(send).not.toHaveBeenCalled();
  });

  it('rejects a changed token even before the cross-tab user event is delivered', async () => {
    signIn('a');
    const changed = file(() => localStorage.setItem('token', 'fictional-b'));
    await expect(uploadPrivateReaderFile(endpoint, changed)).rejects.toThrow();
    expect(send).not.toHaveBeenCalled();
  });

  it('checks ownership again before sending bytes after a session is created', async () => {
    signIn('a');
    send.mockImplementationOnce(async (_url: string, init: RequestInit) => {
      const { uploadId } = JSON.parse(String(init.body));
      signIn('b');
      return Response.json({
        uploadId,
        state: 'uploading',
        chunkSize: 8388608,
        nextChunkIndex: 0,
        byteSize: 1,
      });
    });
    await expect(uploadPrivateReaderFile(endpoint, file(vi.fn()))).rejects.toThrow();
    expect(send).toHaveBeenCalledOnce();
    expect(send.mock.calls[0]?.[1].headers.Authorization).toBe('Bearer fictional-a');
  });
});
