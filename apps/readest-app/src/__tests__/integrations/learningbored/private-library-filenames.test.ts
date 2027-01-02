import { act, cleanup, renderHook, waitFor } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import { useBooksSync } from '@/app/library/hooks/useBooksSync';
import { uploadBook } from '@/services/cloudService';
import { createBackupZip } from '@/services/backupService';
import { importBook, isBookAvailable, loadBookContent } from '@/services/bookService';
import { useReaderStore } from '@/store/readerStore';
import { useBookDataStore } from '@/store/bookDataStore';
import { libraryRouteParams, needsBookFile } from '@/integrations/learningbored/library-privacy';
import type { EnvConfigType } from '@/services/environment';
import type { BookDoc } from '@/libs/document';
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
  getBookByHash: (id: string) => library.find((book) => book.hash === id),
  setLibrary: saved,
  isSyncing: false,
};

vi.mock('@/context/AuthContext', () => ({ useAuth: () => ({ user: { id: owner } }) }));
vi.mock('@/context/EnvContext', () => ({ useEnv: () => ({}) }));
vi.mock('@/services/nav', () => ({ updateToc: vi.fn() }));
vi.mock('@/store/settingsStore', () => ({
  useSettingsStore: { getState: () => ({ settings: { globalViewSettings: {} } }) },
}));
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
  vi.restoreAllMocks();
  useBookDataStore.setState({ booksData: {} });
  useReaderStore.setState({ viewStates: {} });
  library.length = 0;
  remote.uploadedAt = null;
  delete remote.deletedAt;
});

function openCachedBook(book: Book, title: string) {
  const loadBookConfig = vi.fn(async () => ({}));
  const loadBookContent = vi.fn();
  const env = {
    getAppService: async () => ({ loadBookConfig, loadBookContent }),
  } as unknown as EnvConfigType;
  library.push(book);
  useBookDataStore.setState({
    booksData: {
      [hash]: {
        id: hash,
        book,
        file: new File(['sample'], 'Guide.pdf'),
        config: null,
        isFixedLayout: true,
        bookDoc: { metadata: { title } } as BookDoc,
      },
    },
  });
  return {
    opening: useReaderStore.getState().initViewState(env, hash, hash + '-view'),
    loadBookConfig,
    loadBookContent,
  };
}

it('refuses a saved Reader link after a remote removal even with the book cached', async () => {
  vi.stubEnv('NEXT_PUBLIC_LEARNINGBORED_DEPLOYMENT_PROFILE', 'private_beta');
  vi.spyOn(console, 'error').mockImplementation(() => {});
  const result = openCachedBook({ ...remote, downloadedAt: 1, deletedAt: 3 }, 'Guide');
  await expect(result.opening).rejects.toThrow('Book not found');
  expect(result.loadBookContent).not.toHaveBeenCalled();
  expect(result.loadBookConfig).not.toHaveBeenCalled();
});

it.each([{ deletedAt: 3 }, { createdAt: 4 }])(
  'abandons an in-flight private reopen when the entry changes %o',
  async (change) => {
    vi.stubEnv('NEXT_PUBLIC_LEARNINGBORED_DEPLOYMENT_PROFILE', 'private_beta');
    vi.spyOn(console, 'error').mockImplementation(() => {});
    const book = { ...remote, downloadedAt: 1 };
    const result = openCachedBook(book, 'Guide');
    result.loadBookConfig.mockImplementationOnce(async () => {
      library[0] = { ...book, ...change };
      return {};
    });
    await expect(result.opening).rejects.toThrow('Book not found');
    expect(useReaderStore.getState().getViewState(hash + '-view')?.error).toBeTruthy();
  },
);

it.each(['Guide', undefined])(
  'preserves the private backing file (%s) on reopen and later title edit',
  async (sourceTitle) => {
    vi.stubEnv('NEXT_PUBLIC_LEARNINGBORED_DEPLOYMENT_PROFILE', 'private_beta');
    const book = { ...remote, title: 'Guide', sourceTitle, downloadedAt: 1 };
    await openCachedBook(book, 'Guide.pdf').opening;
    book.title = 'Revised title';
    const path = hash + '/Guide.pdf';
    await createBackupZip({
      loadLibraryBooks: async () => library,
      resolveFilePath: async () => 'Books',
      readDirectory: async () => [{ path, size: 2 }],
      readFile: async () => new ArrayBuffer(2),
    } as unknown as AppService);
    expect(add).toHaveBeenCalledWith(path, expect.anything(), expect.anything());
    const openFile = vi.fn(async () => new File(['ok'], 'Guide.pdf'));
    const fs = { exists: async (name: string) => name === path, openFile } as unknown as FileSystem;
    await uploadBook(fs, async (name) => name, book);
    expect(openFile).toHaveBeenCalledWith(path, 'Books', 'Readest/Books/' + path);
    expect(uploadFile).toHaveBeenCalledOnce();
  },
);

const source = 'https://example.invalid/guide.pdf';

it('drops private library URL imports before requesting a file or saving navigation', async () => {
  vi.stubEnv('NEXT_PUBLIC_LEARNINGBORED_DEPLOYMENT_PROFILE', 'private_beta');
  vi.spyOn(console, 'error').mockImplementation(() => {});
  const openFile = vi.fn().mockRejectedValue(new Error('Unexpected request'));
  await expect(
    importBook({ openFile } as unknown as FileSystem, source, library, {
      saveBookConfig: vi.fn(),
      generateCoverImageUrl: vi.fn(),
    }),
  ).rejects.toThrow();
  expect(openFile).not.toHaveBeenCalled();
  expect(libraryRouteParams('group=2&url=' + source)).toBe('group=2');
  expect(libraryRouteParams('url=' + source + '&q=guide&view=list')).toBe('view=list');
});

it.each(['url', 'filePath'])(
  'does not reopen a remote %s in place of a private file',
  async (key) => {
    vi.stubEnv('NEXT_PUBLIC_LEARNINGBORED_DEPLOYMENT_PROFILE', 'private_beta');
    const book = { ...remote, [key]: source };
    const openFile = vi.fn();
    const fs = {
      openFile,
      exists: async () => false,
      readDir: async () => [],
    } as unknown as FileSystem;
    await expect(loadBookContent(fs, book)).rejects.toThrow();
    expect(openFile).not.toHaveBeenCalled();
    expect(await isBookAvailable(fs, book)).toBe(false);
    expect(needsBookFile(book)).toBe(true);
  },
);

it('does not replace a missing private upload with current bytes from an old URL', async () => {
  vi.stubEnv('NEXT_PUBLIC_LEARNINGBORED_DEPLOYMENT_PROFILE', 'private_beta');
  const openFile = vi.fn().mockRejectedValue(new Error('Unexpected request'));
  const fs = { openFile, exists: async () => false } as unknown as FileSystem;
  await expect(uploadBook(fs, async (name) => name, { ...remote, url: source })).rejects.toThrow();
  expect(openFile).not.toHaveBeenCalled();
  expect(uploadFile).not.toHaveBeenCalled();
});

it('keeps URL imports and fallback for ordinary Reader', async () => {
  vi.stubEnv('NEXT_PUBLIC_LEARNINGBORED_DEPLOYMENT_PROFILE', undefined);
  vi.stubEnv('NEXT_PUBLIC_LEARNINGBORED_ENABLED', undefined);
  const openFile = vi.fn(async () => new File(['ok'], 'Guide.pdf'));
  const fs = { openFile, exists: async () => false } as unknown as FileSystem;
  expect(libraryRouteParams('url=' + source)).toBe('url=' + source);
  expect(await isBookAvailable(fs, { ...remote, url: source })).toBe(true);
  await loadBookContent(fs, { ...remote, url: source });
  expect(openFile).toHaveBeenCalledWith(source, 'None');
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
