import { act, cleanup, renderHook, waitFor } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import { useBooksSync } from '@/app/library/hooks/useBooksSync';
import { uploadBook } from '@/services/cloudService';
import { createBackupZip } from '@/services/backupService';
import type { Book } from '@/types/book';
import type { AppService, FileSystem } from '@/types/system';

const hash = 'a'.repeat(32);
const owner = 'fictional-owner';
const saved = vi.fn();
const add = vi.fn();
const uploadFile = vi.fn();
const remote: Book = {
  hash,
  format: 'PDF',
  title: 'Edited title',
  sourceTitle: 'Beta',
  author: 'A. Writer',
  createdAt: 1,
  updatedAt: 2,
  uploadedAt: null,
};
const books = [remote];
const library: Book[] = [];
const state = {
  library,
  setLibrary: saved,
  isSyncing: false,
};

vi.mock('@/context/AuthContext', () => ({ useAuth: () => ({ user: { id: owner } }) }));
vi.mock('@/context/EnvContext', () => ({ useEnv: () => ({}) }));
vi.mock('@/hooks/useSync', () => ({ useSync: () => ({ syncedBooks: books, syncBooks: vi.fn() }) }));
vi.mock('@/hooks/useTranslation', () => ({ useTranslation: () => (key: string) => key }));
vi.mock('@/store/libraryStore', () => ({
  useLibraryStore: Object.assign(() => state, { getState: () => state }),
}));
vi.mock('@/integrations/learningbored/transfer-account', () => ({
  transferOwner: () => owner,
  requireTransferOwner: () => owner,
}));
vi.mock('@/utils/storage', () => ({ getStorageType: () => 'r2' }));
vi.mock('@/libs/storage', () => ({
  createProgressHandler: vi.fn(),
  uploadFile: (...args: unknown[]) => uploadFile(...args),
}));
vi.mock('@/utils/zip', () => ({ configureZip: vi.fn() }));
vi.mock('@zip.js/zip.js', () => ({
  Uint8ArrayReader: class {},
  BlobWriter: class {
    getData() {
      return { arrayBuffer: async () => new ArrayBuffer(0) };
    }
  },
  ZipWriter: class {
    add = add;
    close() {}
  },
}));

afterEach(() => {
  cleanup();
  vi.unstubAllEnvs();
  vi.clearAllMocks();
  library.length = 0;
  remote.uploadedAt = null;
  delete remote.deletedAt;
});

it('applies a replayed removal once without starting another library write on each pull', async () => {
  vi.stubEnv('NEXT_PUBLIC_LEARNINGBORED_DEPLOYMENT_PROFILE', 'private_beta');
  library.push({ ...remote, updatedAt: 50, syncedAt: 51 });
  remote.deletedAt = 3;
  const first = renderHook(() => useBooksSync());
  await waitFor(() => expect(saved).toHaveBeenCalledOnce());
  const [book] = saved.mock.calls[0]![0] as [Book];
  expect(book.deletedAt).toBe(3);
  first.unmount();
  library[0] = book;
  await act(async () => {
    renderHook(() => useBooksSync());
  });
  expect(saved).toHaveBeenCalledOnce();
});

it.each(['Alpha', undefined])(
  'keeps the local PDF name (%s) during metadata sync, backup and upload',
  async (sourceTitle) => {
    vi.stubEnv('NEXT_PUBLIC_LEARNINGBORED_DEPLOYMENT_PROFILE', 'private_beta');
    library.push({ ...remote, title: 'Alpha', sourceTitle, downloadedAt: 1, updatedAt: 1 });
    renderHook(() => useBooksSync());
    await waitFor(() => expect(saved).toHaveBeenCalledOnce());
    const [book] = saved.mock.calls[0]![0] as [Book];
    expect(book).toMatchObject({ title: remote.title, sourceTitle: 'Alpha', downloadedAt: 1 });
    const path = hash + '/Alpha.pdf';
    await createBackupZip({
      loadLibraryBooks: async () => [book],
      resolveFilePath: async () => 'Books',
      readDirectory: async () => [{ path, size: 2 }],
      readFile: async () => new ArrayBuffer(2),
    } as unknown as AppService);
    expect(add).toHaveBeenCalledWith(path, expect.anything(), expect.anything());
    const openFile = vi.fn(async () => new File(['ok'], 'Alpha.pdf'));
    const fs = { exists: async (name: string) => name === path, openFile } as unknown as FileSystem;
    await uploadBook(fs, async (name) => name, book);
    expect(openFile).toHaveBeenCalledWith(path, 'Books', 'Readest/Books/' + path);
    expect(uploadFile).toHaveBeenCalledOnce();
  },
);

it('retains a verified upload alongside a newer local title', async () => {
  vi.stubEnv('NEXT_PUBLIC_LEARNINGBORED_DEPLOYMENT_PROFILE', 'private_beta');
  library.push({ ...remote, title: 'Local edit', updatedAt: 5, downloadedAt: 1, syncedAt: 1 });
  remote.uploadedAt = 2;
  renderHook(() => useBooksSync());
  await waitFor(() => expect(saved).toHaveBeenCalledOnce());
  expect(saved).toHaveBeenCalledWith([
    expect.objectContaining({ title: 'Local edit', uploadedAt: 2 }),
  ]);
});
