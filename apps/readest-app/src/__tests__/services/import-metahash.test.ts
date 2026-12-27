import { createHash } from 'node:crypto';
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { Book } from '@/types/book';
import { getMetadataHash } from '@/utils/book';
import { updateTransferSession } from '@/integrations/learningbored/transfer-account';
import { deviceRemoved } from '@/integrations/learningbored/download-removal';
import { reservePrivateImport } from '@/integrations/learningbored/private-book-files';
import { reserveRemoval, settleRemoval } from '@/integrations/learningbored/removal-journal';

const mockOpen = vi.hoisted(() => vi.fn());
const mockPartialMD5 = vi.hoisted(() => vi.fn());

vi.mock('@/utils/md5', async () => {
  const actual = await vi.importActual<typeof import('@/utils/md5')>('@/utils/md5');
  return { ...actual, partialMD5: mockPartialMD5 };
});

vi.mock('@/libs/document', async () => {
  const actual = await vi.importActual<typeof import('@/libs/document')>('@/libs/document');
  class MockDocumentLoader {
    open() {
      return mockOpen();
    }
  }
  return { ...actual, DocumentLoader: MockDocumentLoader };
});

vi.mock('@/utils/txt', () => ({ TxtToEpubConverter: vi.fn() }));
vi.mock('@/utils/svg', () => ({ svg2png: vi.fn() }));
vi.mock('@tauri-apps/plugin-http', () => ({ fetch: vi.fn() }));
vi.mock('@/libs/storage', () => ({
  downloadFile: vi.fn(),
  uploadFile: vi.fn(),
  deleteFile: vi.fn(),
  createProgressHandler: vi.fn(),
  batchGetDownloadUrls: vi.fn(),
}));

import { BaseAppService } from '@/services/appService';
import { WebAppService } from '@/services/webAppService';
import { buildBookLookupIndex } from '@/services/bookService';

// Concrete test subclass of BaseAppService with mocked fs
class TestAppService extends BaseAppService {
  protected fs = {
    listFileNames: vi.fn().mockResolvedValue([]),
    openFile: vi.fn(),
    readFile: vi.fn(),
    writeFile: vi.fn(),
    copyFile: vi.fn(),
    removeFile: vi.fn(),
    readDir: vi.fn(),
    createDir: vi.fn(),
    removeDir: vi.fn(),
    exists: vi.fn(),
    stats: vi.fn(),
    resolvePath: vi.fn(),
    getURL: vi.fn(),
    getBlobURL: vi.fn().mockResolvedValue(''),
    getImageURL: vi.fn(),
    getPrefix: vi.fn(),
  };

  protected resolvePath() {
    return { baseDir: 0, basePrefix: async () => '', fp: '', base: 'Books' as const };
  }

  async init() {}
  async setCustomRootDir() {}
  async selectDirectory() {
    return '';
  }
  async selectFiles() {
    return [];
  }
  async saveFile() {
    return false;
  }
  async ask() {
    return false;
  }
  async openDatabase() {
    return {} as ReturnType<BaseAppService['openDatabase']>;
  }
  async createWindow() {}
  async getCacheDir() {
    return '';
  }
  async clearWebviewCache() {}
  async showNotification() {}

  getFs() {
    return this.fs;
  }
}

function makeBook(overrides: Partial<Book> = {}): Book {
  return {
    hash: 'old-hash-123',
    format: 'EPUB' as Book['format'],
    title: 'Test Book',
    sourceTitle: 'Test Book',
    author: 'Test Author',
    createdAt: Date.now() - 10000,
    updatedAt: Date.now() - 10000,
    downloadedAt: Date.now() - 10000,
    deletedAt: null,
    ...overrides,
  };
}

const TEST_METADATA = {
  title: 'Test Book',
  author: 'Test Author',
  language: 'en',
  identifier: 'isbn-123',
};

function setupMockBookDoc(metadata: Record<string, unknown> = TEST_METADATA) {
  const bookDoc = {
    metadata,
    getCover: vi.fn().mockResolvedValue(null),
  };
  mockOpen.mockResolvedValue({ book: bookDoc, format: 'EPUB' });
}

// jsdom's Blob slices do not implement arrayBuffer in all supported versions.
function privateFile(content: string, name = 'worksheet.epub') {
  const bytes = new TextEncoder().encode(content);
  const file = new File([bytes], name);
  return Object.assign(file, {
    slice: (start: number, end: number) => ({
      arrayBuffer: async () => bytes.slice(start, end).buffer,
    }),
  });
}

const privateId = (contents: string) =>
  createHash('sha256').update(contents).digest('hex').slice(0, 32);

describe('importBook metaHash deduplication', () => {
  let service: TestAppService;

  beforeEach(() => {
    vi.clearAllMocks();
    service = new TestAppService();
    const fs = service.getFs();
    fs.exists.mockResolvedValue(false);
    fs.createDir.mockResolvedValue(undefined);
    fs.writeFile.mockResolvedValue(undefined);
    fs.removeDir.mockResolvedValue(undefined);
    fs.readFile.mockResolvedValue('{}');
  });

  afterEach(() => {
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
    updateTransferSession(null);
    localStorage.clear();
    vi.unstubAllEnvs();
  });

  it('keeps an open private book editable after importing the same bytes again', async () => {
    vi.stubEnv('NEXT_PUBLIC_LEARNINGBORED_DEPLOYMENT_PROFILE', 'private_beta');
    setupMockBookDoc();
    const book = makeBook({ hash: privateId('same'), createdAt: 12, updatedAt: 42 });
    await service.importBook(privateFile('same'), [book]);
    expect(book.createdAt).toBe(12);
    expect(book.updatedAt).toBeGreaterThan(42);
  });

  it.each(['success', 'quota', 'concurrent removal', 'previously deleted', 'expired session'])(
    'publishes a private web import and both library rows atomically (%s)',
    async (scenario) => {
      vi.stubEnv('NEXT_PUBLIC_LEARNINGBORED_DEPLOYMENT_PROFILE', 'private_beta');
      const app = new WebAppService();
      mockOpen.mockResolvedValue({
        book: {
          metadata: { ...TEST_METADATA },
          getCover: async () => ({ arrayBuffer: async () => new Uint8Array([5]).buffer }),
        },
        format: 'EPUB',
      });
      mockPartialMD5.mockResolvedValue('c'.repeat(32));
      const file = Object.assign(privateFile('sample'), {
        arrayBuffer: async () => new TextEncoder().encode('sample').buffer,
      });
      const hash = privateId('sample');
      const root = 'Readest/Books/';
      const key = root + 'library.json';
      const committed = new Map<string, unknown>();
      const books: Book[] = [];
      if (scenario === 'previously deleted') {
        books.push(makeBook({ hash, deletedAt: Date.now() + 500 }));
        committed.set(key, JSON.stringify(books));
        committed.set(root + hash + '/config.json', '{"progress":[3,4]}');
      }
      const index = buildBookLookupIndex(books);
      if (scenario === 'concurrent removal')
        committed.set(key, JSON.stringify([makeBook({ hash, deletedAt: Date.now() })]));
      const before = new Map(committed);
      function request<T>(result: T) {
        const req = { result, onsuccess: () => {} };
        queueMicrotask(() => req.onsuccess());
        return req;
      }
      const transaction = vi.fn((_store: string, _mode: string) => {
        const pending = new Map<string, unknown>();
        let aborted = false;
        const tx = {
          oncomplete: () => {},
          onabort: () => {},
          abort() {
            aborted = true;
            tx.onabort();
          },
          objectStore: () => ({
            transaction: tx,
            get: (path: string) =>
              request(committed.has(path) ? { content: committed.get(path) } : undefined),
            put: ({ path, content }: { path: string; content: unknown }) => {
              pending.set(path, content);
              if (pending.size === 1)
                setTimeout(() => {
                  if (aborted) return;
                  if (scenario === 'quota' && pending.has(key)) return tx.abort();
                  pending.forEach((value, name) => committed.set(name, value));
                  tx.oncomplete();
                });
            },
          }),
        };
        return tx;
      });
      vi.stubGlobal('indexedDB', { open: () => request({ transaction, close: vi.fn() }) });
      if (scenario === 'expired session') {
        const session = { user: { id: 'tester' }, access_token: 'fixture' };
        localStorage.setItem('user', JSON.stringify(session.user));
        localStorage.setItem('token', session.access_token);
        updateTransferSession(session);
        vi.spyOn(file, 'arrayBuffer').mockImplementationOnce(async () => {
          updateTransferSession(null);
          updateTransferSession(session);
          return new ArrayBuffer(8);
        });
      }
      const group = { groupId: 'group', groupName: 'Fictional moons' };
      const imported = app.importBook(file, books, { lookupIndex: index, group });
      if (scenario === 'success' || scenario === 'previously deleted') {
        await expect(imported).resolves.toMatchObject({ hash });
        expect(committed.get(key)).toEqual(committed.get(key + '.bak'));
        expect(JSON.parse(String(committed.get(key)))).toMatchObject([
          { hash, ...group, deletedAt: null },
        ]);
        expect(committed.get(root + hash + '/Test Book.epub')).toEqual(await file.arrayBuffer());
        expect(committed.get(root + hash + '/cover.png')).toEqual(new Uint8Array([5]).buffer);
        expect(committed.get(root + hash + '/config.json')).toBeTruthy();
        expect(index.byHash.get(hash)).toBe(books[0]);
        if (scenario === 'previously deleted') {
          expect(committed.get(root + hash + '/config.json')).toBe('{"progress":[3,4]}');
          expect(books[0]!.createdAt).toBeGreaterThan(
            JSON.parse(String(before.get(key)))[0].deletedAt,
          );
        } else {
          const first = { ...books[0]! };
          await app.importBook(file, books);
          await app.saveBookConfig(first, {
            updatedAt: 50,
            booknotes: [
              { id: 'new', type: 'bookmark', cfi: 'p', createdAt: 49, updatedAt: 50, note: '' },
            ],
          });
          expect(
            JSON.parse(String(committed.get(root + hash + '/config.json'))).booknotes,
          ).toMatchObject([{ id: 'new' }]);
        }
      } else {
        await expect(imported).rejects.toThrow(
          scenario === 'expired session' ? 'account changed' : 'Could not save',
        );
        expect(committed).toEqual(before);
        expect(books).toEqual([]);
        expect(index.byHash.size).toBe(0);
      }
      expect(transaction.mock.calls.filter((args) => args.at(1) === 'readwrite')).toHaveLength(
        scenario === 'success' ? 3 : scenario === 'expired session' ? 0 : 1,
      );
    },
  );

  it.each([true, false])(
    'keeps private documents separate across import and reimport (indexed: %s)',
    async (indexed) => {
      vi.stubEnv('NEXT_PUBLIC_LEARNINGBORED_DEPLOYMENT_PROFILE', 'private_beta');
      setupMockBookDoc();
      const books: Book[] = [];
      const options = indexed ? { lookupIndex: buildBookLookupIndex(books) } : {};
      const firstFile = privateFile('first content');
      const secondFile = privateFile('second content');
      // Even if legacy sampling reports the same ID, compare the complete files.
      mockPartialMD5.mockResolvedValue('a'.repeat(32));
      const first = await service.importBook(firstFile, books, options);
      const fs = service.getFs();
      const firstId = privateId('first content');
      fs.exists.mockImplementation(async (path: string) => path.startsWith(firstId));
      fs.readFile.mockResolvedValue('{"progress":[5,8],"booknotes":[{"id":"private"}]}');

      const second = await service.importBook(secondFile, books, options);
      expect(second?.metaHash).toBeTruthy();
      expect(second?.metaHash).toBe(first?.metaHash);
      expect(books.map((book) => book.hash)).toEqual([firstId, privateId('second content')]);

      fs.exists.mockResolvedValue(true);
      expect(await service.importBook(firstFile, books, options)).toBe(first);
      expect(books).toEqual([first, second]);
      expect(books.every((book) => !book.deletedAt)).toBe(true);
      expect(fs.removeDir).not.toHaveBeenCalled();
      expect(fs.readFile).not.toHaveBeenCalledWith(firstId + '/config.json', 'Books', 'text');
    },
  );

  it.each(['same', 'different', 'absent'])(
    'reuses a private legacy ID only after checking stored bytes (%s)',
    async (stored) => {
      vi.stubEnv('NEXT_PUBLIC_LEARNINGBORED_DEPLOYMENT_PROFILE', 'private_beta');
      setupMockBookDoc();
      const old = makeBook({ hash: 'b'.repeat(32) });
      const books = [old];
      mockPartialMD5.mockResolvedValue(old.hash);
      const fs = service.getFs();
      fs.exists.mockImplementation(
        async (path: string) => stored !== 'absent' && path === old.hash + '/Test Book.epub',
      );
      fs.openFile.mockResolvedValue(privateFile(stored));
      const before = structuredClone(old);
      const imported = await service.importBook(privateFile('same'), books);
      if (stored === 'same') {
        expect(imported).toBe(old);
        expect(fs.openFile).toHaveBeenCalledWith(old.hash + '/Test Book.epub', 'Books');
      } else {
        expect(imported?.hash).toBe(privateId('same'));
        expect(old).toEqual(before);
        expect(books).toHaveLength(2);
      }
    },
  );

  it.each(['local', 'both'] as const)(
    'keeps one original filename and clears earlier same-book aliases on %s removal',
    async (action) => {
      vi.stubEnv('NEXT_PUBLIC_LEARNINGBORED_DEPLOYMENT_PROFILE', 'private_beta');
      const session = { user: { id: 'tester' }, access_token: 'fixture' };
      localStorage.setItem('user', JSON.stringify(session.user));
      localStorage.setItem('token', session.access_token);
      updateTransferSession(session);
      const fs = service.getFs();
      const books: Book[] = [];
      mockPartialMD5.mockResolvedValue('c'.repeat(32));
      setupMockBookDoc({ title: '' });
      const first = await service.importBook(privateFile('same', 'draft.epub'), books);
      expect(first).toBeTruthy();
      const folder = first!.hash;
      const original = folder + '/draft.epub';
      fs.exists.mockImplementation(async (path: string) => !path.endsWith('/final.epub'));
      fs.openFile.mockResolvedValue(privateFile('same'));
      setupMockBookDoc({ title: '' });
      expect(await service.importBook(privateFile('same', 'final.epub'), books)).toBe(first);
      expect(fs.writeFile).not.toHaveBeenCalledWith(
        folder + '/final.epub',
        'Books',
        expect.anything(),
      );
      fs.listFileNames.mockResolvedValue([
        'draft.epub',
        'old.epub',
        'cover.png',
        'config.json',
        'other.pdf',
        '../other.epub',
        'nested/x.epub',
      ]);
      await service.deleteBook(first!, action);
      expect(fs.listFileNames).toHaveBeenCalledWith(folder, 'Books');
      expect(fs.removeFile.mock.calls.map(([path]) => path).sort()).toEqual(
        [
          original,
          folder + '/old.epub',
          ...(action === 'both' ? [folder + '/cover.png'] : []),
        ].sort(),
      );
    },
  );

  it.each(['pending', 'in_progress', 'failed', 'cleanup_pending'] as const)(
    'blocks a reimport from another tab until both-copy removal settles (%s)',
    async (status) => {
      vi.stubEnv('NEXT_PUBLIC_LEARNINGBORED_DEPLOYMENT_PROFILE', 'private_beta');
      vi.spyOn(console, 'error').mockImplementation(() => {});
      const session = { user: { id: 'tester' }, access_token: 'fixture' };
      localStorage.setItem('user', JSON.stringify(session.user));
      localStorage.setItem('token', session.access_token);
      updateTransferSession(session);
      setupMockBookDoc();
      mockPartialMD5.mockResolvedValue('b'.repeat(32));
      const book = makeBook({ hash: privateId('same') });
      const stale = { ...book };
      const job = reserveRemoval('tester', book, true, 1, false);
      await service.deleteBook(book, 'local');
      const key = 'learningbored:remove:v1:tester:' + book.hash;
      localStorage.setItem(key, JSON.stringify({ ...job, status }));
      const fs = service.getFs();
      const before = { ...stale };
      await expect(service.importBook(privateFile('same'), [stale])).rejects.toThrow(
        'Finish removing this book',
      );
      expect(stale).toEqual(before);
      expect(fs.writeFile).not.toHaveBeenCalled();
      expect(deviceRemoved('tester', book.hash)).toBe(true);
      settleRemoval('tester', job, true);
      expect(await service.importBook(privateFile('same'), [stale])).toBe(stale);
      expect(deviceRemoved('tester', book.hash)).toBe(false);
    },
  );

  it('starts a new private lifetime after both prior dates even with a slow clock', async () => {
    vi.stubEnv('NEXT_PUBLIC_LEARNINGBORED_DEPLOYMENT_PROFILE', 'private_beta');
    setupMockBookDoc();
    const createdAt = Date.now() + 60_000;
    const old = makeBook({
      hash: privateId('same'),
      createdAt,
      deletedAt: createdAt - 100,
      syncedAt: createdAt,
    });
    mockPartialMD5.mockResolvedValue(old.hash);
    await service.importBook(privateFile('same'), [old]);
    expect(old.deletedAt).toBeNull();
    expect(old.createdAt).toBeGreaterThan(createdAt);
    expect(old.updatedAt).toBe(old.createdAt);
    expect(old.syncedAt).toBeNull();
  });

  it('does not resurrect a deleted book if the private reimport cannot save its file', async () => {
    vi.stubEnv('NEXT_PUBLIC_LEARNINGBORED_DEPLOYMENT_PROFILE', 'private_beta');
    const diagnostic = vi.spyOn(console, 'error').mockImplementation(() => {});
    setupMockBookDoc();
    const old = makeBook({ hash: privateId('same'), deletedAt: Date.now(), downloadedAt: null });
    const before = structuredClone(old);
    mockPartialMD5.mockResolvedValue(old.hash);
    service.getFs().writeFile.mockRejectedValueOnce(new Error('device full'));
    await expect(service.importBook(privateFile('same'), [old])).rejects.toThrow('device full');
    expect(old).toEqual(before);
    expect(diagnostic).toHaveBeenCalledWith('Error importing book.');
  });

  it('keeps a device removal made while a private import is publishing and permits a later import', async () => {
    vi.stubEnv('NEXT_PUBLIC_LEARNINGBORED_DEPLOYMENT_PROFILE', 'private_beta');
    vi.spyOn(console, 'error').mockImplementation(() => {});
    const session = { user: { id: 'tester' }, access_token: 'fixture' };
    localStorage.setItem('user', JSON.stringify(session.user));
    localStorage.setItem('token', session.access_token);
    updateTransferSession(session);
    setupMockBookDoc();
    mockPartialMD5.mockResolvedValue('a'.repeat(32));
    const hash = privateId('same');
    const books: Book[] = [];
    vi.spyOn(service, 'generateCoverImageUrl').mockImplementationOnce(async (book) => {
      await service.deleteBook(book, 'local');
      return '';
    });
    await expect(service.importBook(privateFile('same'), books)).rejects.toThrow('Book removed');
    expect(books).toEqual([]);
    expect(deviceRemoved('tester', hash)).toBe(true);
    expect((await service.importBook(privateFile('same'), books))?.hash).toBe(hash);
    expect(deviceRemoved('tester', hash)).toBe(false);
  });

  it.each(['parse', 'digest', 'predecessor', 'legacy'])(
    'does not restore a book removed during private import (%s)',
    async (stage) => {
      vi.stubEnv('NEXT_PUBLIC_LEARNINGBORED_DEPLOYMENT_PROFILE', 'private_beta');
      vi.spyOn(console, 'error').mockImplementation(() => {});
      const session = { user: { id: 'tester' }, access_token: 'fixture' };
      localStorage.setItem('user', JSON.stringify(session.user));
      localStorage.setItem('token', session.access_token);
      updateTransferSession(session);
      const sampled = 'a'.repeat(32);
      const hash = stage === 'legacy' ? sampled : privateId('same');
      const old = makeBook({ hash });
      const books = [old];
      const fs = service.getFs();
      const file = privateFile('same');
      const remove = () => service.deleteBook(old, 'both');
      mockPartialMD5.mockResolvedValue(sampled);
      mockOpen.mockImplementation(async () => {
        if (stage === 'parse' || stage === 'legacy') await remove();
        return {
          book: { metadata: { ...TEST_METADATA }, getCover: async () => null },
          format: 'EPUB',
        };
      });
      const slice = vi.spyOn(file, 'slice');
      if (stage === 'digest') {
        slice.mockReturnValueOnce({
          arrayBuffer: async () => {
            await remove();
            return new TextEncoder().encode('same').buffer;
          },
        } as Blob);
      }
      const release = stage === 'predecessor' ? await reservePrivateImport(hash) : undefined;
      const result = service.importBook(file, books);
      if (release) {
        try {
          await vi.waitFor(() => expect(slice).toHaveBeenCalled());
          await remove();
        } finally {
          release();
        }
      }
      await expect(result).rejects.toThrow('Book removed');
      expect(fs.writeFile).not.toHaveBeenCalled();
      expect(books).toEqual([old]);
      expect(old.deletedAt).toBeTruthy();
      expect(deviceRemoved('tester', hash)).toBe(true);
    },
  );

  it('uses the original title when a private library entry predates sourceTitle', async () => {
    vi.stubEnv('NEXT_PUBLIC_LEARNINGBORED_DEPLOYMENT_PROFILE', 'private_beta');
    mockPartialMD5.mockResolvedValue('a'.repeat(32));
    setupMockBookDoc({ title: '' });
    const book = makeBook({ hash: privateId('same'), title: 'original' });
    delete book.sourceTitle;
    await service.importBook(privateFile('same', 'renamed.epub'), [book]);
    expect(book.sourceTitle).toBe('original');
    expect(service.getFs().writeFile).toHaveBeenCalledWith(
      book.hash + '/original.epub',
      'Books',
      expect.anything(),
    );
  });

  it.each([true, false])(
    'gives concurrent identical titleless files a single library entry and path (shared index: %s)',
    async (shared) => {
      vi.stubEnv('NEXT_PUBLIC_LEARNINGBORED_DEPLOYMENT_PROFILE', 'private_beta');
      mockPartialMD5.mockResolvedValue('a'.repeat(32));
      mockOpen.mockImplementation(async () => ({
        book: { metadata: { title: '' }, getCover: async () => null },
        format: 'EPUB',
      }));
      const books: Book[] = [];
      const options = { lookupIndex: buildBookLookupIndex(books) };
      const results = await Promise.all(
        ['one.epub', 'two.epub'].map((name) =>
          service.importBook(
            privateFile('same', name),
            books,
            shared ? options : { lookupIndex: buildBookLookupIndex(books) },
          ),
        ),
      );
      expect(books).toHaveLength(1);
      expect(results[0]).toBe(results[1]);
      const paths = service.getFs().writeFile.mock.calls.map(([path]) => path as string);
      expect(new Set(paths.filter((path) => path.endsWith('.epub'))).size).toBe(1);
    },
  );

  it('should detect metaHash match and override existing book with new hash', async () => {
    const metaHash = getMetadataHash(TEST_METADATA);

    const existingBook = makeBook({ hash: 'old-hash-123', metaHash });
    const books: Book[] = [existingBook];

    mockPartialMD5.mockResolvedValue('new-hash-456');
    setupMockBookDoc();

    const mockFile = new File(['new content'], 'test.epub', { type: 'application/epub+zip' });
    const result = await service.importBook(mockFile, books);

    // Should return the existing book, not a new one
    expect(result).toBe(existingBook);
    // Library should still have only one book
    expect(books.length).toBe(1);
    // Hash should be updated to new file's content hash
    expect(existingBook.hash).toBe('new-hash-456');
    // Metadata should be overridden
    expect(existingBook.metadata).toEqual(TEST_METADATA);
    // metaHash should be set
    expect(existingBook.metaHash).toBe(metaHash);
  });

  it('should not match metaHash for deleted books', async () => {
    const metaHash = getMetadataHash(TEST_METADATA);

    const deletedBook = makeBook({
      hash: 'old-hash-123',
      metaHash,
      deletedAt: Date.now(),
    });
    const books: Book[] = [deletedBook];

    mockPartialMD5.mockResolvedValue('new-hash-456');
    setupMockBookDoc();

    const mockFile = new File(['new content'], 'test.epub', { type: 'application/epub+zip' });
    const result = await service.importBook(mockFile, books);

    // Should create a new book since the existing one is deleted
    expect(result).not.toBe(deletedBook);
    expect(books.length).toBe(2);
  });

  it('should migrate config to new directory with updated bookHash and metaHash', async () => {
    const metaHash = getMetadataHash(TEST_METADATA);
    const existingBook = makeBook({ hash: 'old-hash-123', metaHash });
    const books: Book[] = [existingBook];

    mockPartialMD5.mockResolvedValue('new-hash-456');
    setupMockBookDoc();

    const fs = service.getFs();
    fs.exists.mockImplementation(async (path: string) => {
      if (path === 'old-hash-123/config.json') return true;
      if (path === 'old-hash-123') return true;
      return false;
    });
    fs.readFile.mockResolvedValue('{"readProgress":0.5}');

    const mockFile = new File(['new content'], 'test.epub', { type: 'application/epub+zip' });
    await service.importBook(mockFile, books);

    // Should have read config from old directory
    expect(fs.readFile).toHaveBeenCalledWith('old-hash-123/config.json', 'Books', 'text');
    // Should have written config to new directory with updated bookHash and metaHash
    const writeCalls = fs.writeFile.mock.calls;
    const configWrite = writeCalls.find((c: unknown[]) => c[0] === 'new-hash-456/config.json');
    expect(configWrite).toBeDefined();
    const writtenConfig = JSON.parse(configWrite![2] as string);
    expect(writtenConfig.bookHash).toBe('new-hash-456');
    expect(writtenConfig.metaHash).toBe(metaHash);
    expect(writtenConfig.readProgress).toBe(0.5);
    // Should have removed old directory
    expect(fs.removeDir).toHaveBeenCalledWith('old-hash-123', 'Books', true);
  });

  it('should prefer exact file hash match over metaHash match', async () => {
    const metaHash = getMetadataHash(TEST_METADATA);

    const exactMatchBook = makeBook({ hash: 'same-hash', metaHash });
    const metaMatchBook = makeBook({ hash: 'different-hash', metaHash });
    const books: Book[] = [exactMatchBook, metaMatchBook];

    mockPartialMD5.mockResolvedValue('same-hash');
    setupMockBookDoc();

    const mockFile = new File(['content'], 'test.epub', { type: 'application/epub+zip' });
    const result = await service.importBook(mockFile, books);

    // Should return the exact hash match, not the metaHash match
    expect(result).toBe(exactMatchBook);
    // metaHash duplicate should be soft-deleted during aggregation
    expect(metaMatchBook.deletedAt).toBeTruthy();
    expect(exactMatchBook.deletedAt).toBeNull();
  });

  it('should not check metaHash for transient imports', async () => {
    const metaHash = getMetadataHash(TEST_METADATA);
    const existingBook = makeBook({ hash: 'old-hash', metaHash });
    const books: Book[] = [existingBook];

    mockPartialMD5.mockResolvedValue('new-hash');
    setupMockBookDoc();

    const fs = service.getFs();
    fs.openFile.mockResolvedValue(new File(['content'], 'test.epub'));

    // Transient import requires string file path
    const result = await service.importBook('/path/to/test.epub', books, { transient: true });

    // Should create a new entry, not override existing
    expect(result).not.toBe(existingBook);
  });

  it('should promote extracted ISBN into metadata.isbn during import', async () => {
    const books: Book[] = [];

    mockPartialMD5.mockResolvedValue('new-hash-456');
    setupMockBookDoc({
      ...TEST_METADATA,
      identifier: 'calibre:abc123',
      altIdentifier: ['urn:isbn:9780316033664', 'mobi-asin:B004J4XGN6'],
    });

    const mockFile = new File(['new content'], 'test.epub', { type: 'application/epub+zip' });
    const result = await service.importBook(mockFile, books);
    expect(result).not.toBeNull();
    if (!result) {
      throw new Error('Expected importBook to return an imported book');
    }

    expect(result.metadata?.isbn).toBe('9780316033664');
  });
});

describe('importBook metaHash aggregation', () => {
  let service: TestAppService;

  beforeEach(() => {
    vi.clearAllMocks();
    service = new TestAppService();
    const fs = service.getFs();
    fs.exists.mockResolvedValue(false);
    fs.createDir.mockResolvedValue(undefined);
    fs.writeFile.mockResolvedValue(undefined);
    fs.removeDir.mockResolvedValue(undefined);
    fs.readFile.mockResolvedValue('{}');
  });

  it('should remove all duplicates with same metaHash and format', async () => {
    const metaHash = getMetadataHash(TEST_METADATA);

    const book1 = makeBook({ hash: 'hash-1', metaHash });
    const book2 = makeBook({ hash: 'hash-2', metaHash });
    const book3 = makeBook({ hash: 'hash-3', metaHash });
    const unrelated = makeBook({ hash: 'other', metaHash: 'different' });
    const books: Book[] = [book1, book2, book3, unrelated];

    mockPartialMD5.mockResolvedValue('new-hash');
    setupMockBookDoc();

    const mockFile = new File(['content'], 'test.epub', { type: 'application/epub+zip' });
    await service.importBook(mockFile, books);

    // Duplicates should be soft-deleted, survivor updated, unrelated untouched
    const active = books.filter((b) => b.metaHash === metaHash && !b.deletedAt);
    expect(active).toHaveLength(1);
    expect(active[0]!.hash).toBe('new-hash');
    expect(book2.deletedAt).toBeTruthy();
    expect(book3.deletedAt).toBeTruthy();
    expect(unrelated.deletedAt).toBeNull();
  });

  it('should select base config with largest progress pagenum', async () => {
    const metaHash = getMetadataHash(TEST_METADATA);

    const book1 = makeBook({ hash: 'hash-1', metaHash });
    const book2 = makeBook({ hash: 'hash-2', metaHash });
    const book3 = makeBook({ hash: 'hash-3', metaHash });
    const books: Book[] = [book1, book2, book3];

    mockPartialMD5.mockResolvedValue('new-hash');
    setupMockBookDoc();

    const fs = service.getFs();
    fs.exists.mockImplementation(async (path: string) => {
      if (path.endsWith('/config.json')) return true;
      if (['hash-1', 'hash-2', 'hash-3'].includes(path)) return true;
      return false;
    });
    fs.readFile.mockImplementation(async (path: string) => {
      if (path === 'hash-1/config.json')
        return JSON.stringify({ updatedAt: 3000, progress: [10, 200], location: 'loc1' });
      if (path === 'hash-2/config.json')
        return JSON.stringify({ updatedAt: 1000, progress: [50, 200], location: 'loc2' });
      if (path === 'hash-3/config.json')
        return JSON.stringify({ updatedAt: 2000, progress: [30, 200], location: 'loc3' });
      return '{}';
    });

    const mockFile = new File(['content'], 'test.epub', { type: 'application/epub+zip' });
    await service.importBook(mockFile, books);

    const writeCalls = fs.writeFile.mock.calls;
    const configWrite = writeCalls.find(
      (c: unknown[]) => (c[0] as string) === 'new-hash/config.json',
    );
    expect(configWrite).toBeDefined();
    const writtenConfig = JSON.parse(configWrite![2] as string);
    // Base config should be from hash-2 (largest progress page 50)
    expect(writtenConfig.location).toBe('loc2');
    expect(writtenConfig.progress).toEqual([50, 200]);
  });

  it('should merge booknotes with unique id from all configs', async () => {
    const metaHash = getMetadataHash(TEST_METADATA);

    const book1 = makeBook({ hash: 'hash-1', metaHash });
    const book2 = makeBook({ hash: 'hash-2', metaHash });
    const books: Book[] = [book1, book2];

    mockPartialMD5.mockResolvedValue('new-hash');
    setupMockBookDoc();

    const fs = service.getFs();
    fs.exists.mockImplementation(async (path: string) => {
      if (path.endsWith('/config.json')) return true;
      if (['hash-1', 'hash-2'].includes(path)) return true;
      return false;
    });
    fs.readFile.mockImplementation(async (path: string) => {
      if (path === 'hash-1/config.json')
        return JSON.stringify({
          updatedAt: 1000,
          progress: [80, 200],
          booknotes: [
            {
              id: 'note-a',
              type: 'annotation',
              cfi: 'cfi-a',
              note: 'A',
              createdAt: 1,
              updatedAt: 1,
            },
            {
              id: 'note-shared',
              type: 'annotation',
              cfi: 'cfi-s',
              note: 'old',
              createdAt: 1,
              updatedAt: 1,
            },
          ],
        });
      if (path === 'hash-2/config.json')
        return JSON.stringify({
          updatedAt: 2000,
          progress: [20, 200],
          booknotes: [
            { id: 'note-b', type: 'bookmark', cfi: 'cfi-b', note: 'B', createdAt: 2, updatedAt: 2 },
            {
              id: 'note-shared',
              type: 'annotation',
              cfi: 'cfi-s',
              note: 'newer',
              createdAt: 1,
              updatedAt: 5,
            },
          ],
        });
      return '{}';
    });

    const mockFile = new File(['content'], 'test.epub', { type: 'application/epub+zip' });
    await service.importBook(mockFile, books);

    const writeCalls = fs.writeFile.mock.calls;
    const configWrite = writeCalls.find(
      (c: unknown[]) => (c[0] as string) === 'new-hash/config.json',
    );
    expect(configWrite).toBeDefined();
    const writtenConfig = JSON.parse(configWrite![2] as string);
    // Base should be hash-1 (progress page 80 > 20)
    expect(writtenConfig.progress).toEqual([80, 200]);
    // Booknotes should be merged: note-a, note-b, and note-shared (latest updatedAt wins)
    const notes = writtenConfig.booknotes as Array<{ id: string; note: string; updatedAt: number }>;
    expect(notes).toHaveLength(3);
    expect(notes.find((n) => n.id === 'note-a')).toBeDefined();
    expect(notes.find((n) => n.id === 'note-b')).toBeDefined();
    const shared = notes.find((n) => n.id === 'note-shared');
    expect(shared!.note).toBe('newer');
    expect(shared!.updatedAt).toBe(5);
  });

  it('should handle configs with missing progress when merging', async () => {
    const metaHash = getMetadataHash(TEST_METADATA);

    const book1 = makeBook({ hash: 'hash-1', metaHash });
    const book2 = makeBook({ hash: 'hash-2', metaHash });
    const books: Book[] = [book1, book2];

    mockPartialMD5.mockResolvedValue('new-hash');
    setupMockBookDoc();

    const fs = service.getFs();
    fs.exists.mockImplementation(async (path: string) => {
      if (path.endsWith('/config.json')) return true;
      if (['hash-1', 'hash-2'].includes(path)) return true;
      return false;
    });
    fs.readFile.mockImplementation(async (path: string) => {
      if (path === 'hash-1/config.json')
        return JSON.stringify({ updatedAt: 1000, location: 'loc1' });
      if (path === 'hash-2/config.json')
        return JSON.stringify({ updatedAt: 2000, progress: [5, 100], location: 'loc2' });
      return '{}';
    });

    const mockFile = new File(['content'], 'test.epub', { type: 'application/epub+zip' });
    await service.importBook(mockFile, books);

    const writeCalls = fs.writeFile.mock.calls;
    const configWrite = writeCalls.find(
      (c: unknown[]) => (c[0] as string) === 'new-hash/config.json',
    );
    expect(configWrite).toBeDefined();
    const writtenConfig = JSON.parse(configWrite![2] as string);
    // hash-2 has progress [5, 100], hash-1 has none (treated as 0) — hash-2 wins
    expect(writtenConfig.progress).toEqual([5, 100]);
    expect(writtenConfig.location).toBe('loc2');
  });

  it('should not aggregate books with different formats', async () => {
    const metaHash = getMetadataHash(TEST_METADATA);

    const epubBook = makeBook({ hash: 'epub-hash', metaHash });
    const pdfBook = makeBook({
      hash: 'pdf-hash',
      metaHash,
      format: 'PDF' as Book['format'],
    });
    const books: Book[] = [epubBook, pdfBook];

    mockPartialMD5.mockResolvedValue('new-hash');
    setupMockBookDoc(); // Opens as EPUB

    const mockFile = new File(['content'], 'test.epub', { type: 'application/epub+zip' });
    await service.importBook(mockFile, books);

    // PDF book should not be soft-deleted (different format)
    expect(pdfBook.deletedAt).toBeNull();
    // EPUB book should survive (promoted as existing, not a duplicate of itself)
    expect(epubBook.deletedAt).toBeNull();
  });

  it('should clean up directories of removed duplicates', async () => {
    const metaHash = getMetadataHash(TEST_METADATA);

    const book1 = makeBook({ hash: 'hash-1', metaHash });
    const book2 = makeBook({ hash: 'hash-2', metaHash });
    const book3 = makeBook({ hash: 'hash-3', metaHash });
    const books: Book[] = [book1, book2, book3];

    mockPartialMD5.mockResolvedValue('new-hash');
    setupMockBookDoc();

    const fs = service.getFs();
    fs.exists.mockImplementation(async (path: string) => {
      return ['hash-2', 'hash-3'].includes(path);
    });

    const mockFile = new File(['content'], 'test.epub', { type: 'application/epub+zip' });
    await service.importBook(mockFile, books);

    // Duplicates should be soft-deleted and their directories cleaned up
    expect(book2.deletedAt).toBeTruthy();
    expect(book3.deletedAt).toBeTruthy();
    const removeDirPaths = fs.removeDir.mock.calls.map((c: unknown[]) => c[0]);
    expect(removeDirPaths).toContain('hash-2');
    expect(removeDirPaths).toContain('hash-3');
  });

  it('should remove metaHash duplicates even with exact hash match', async () => {
    const metaHash = getMetadataHash(TEST_METADATA);

    const exactMatch = makeBook({ hash: 'exact-hash', metaHash });
    const dup1 = makeBook({ hash: 'dup-1', metaHash });
    const dup2 = makeBook({ hash: 'dup-2', metaHash });
    const books: Book[] = [exactMatch, dup1, dup2];

    mockPartialMD5.mockResolvedValue('exact-hash');
    setupMockBookDoc();

    const fs = service.getFs();
    fs.exists.mockImplementation(async (path: string) => {
      return ['dup-1', 'dup-2'].includes(path);
    });

    const mockFile = new File(['content'], 'test.epub', { type: 'application/epub+zip' });
    const result = await service.importBook(mockFile, books);

    expect(result).toBe(exactMatch);
    expect(exactMatch.deletedAt).toBeNull();
    expect(dup1.deletedAt).toBeTruthy();
    expect(dup2.deletedAt).toBeTruthy();
  });

  it('should merge configs on exact hash match with duplicates', async () => {
    const metaHash = getMetadataHash(TEST_METADATA);

    const exactMatch = makeBook({ hash: 'exact-hash', metaHash });
    const dup = makeBook({ hash: 'dup-hash', metaHash });
    const books: Book[] = [exactMatch, dup];

    mockPartialMD5.mockResolvedValue('exact-hash');
    setupMockBookDoc();

    const fs = service.getFs();
    fs.exists.mockImplementation(async (path: string) => {
      if (path.endsWith('/config.json')) return true;
      if (path === 'dup-hash') return true;
      return false;
    });
    fs.readFile.mockImplementation(async (path: string) => {
      if (path === 'exact-hash/config.json')
        return JSON.stringify({
          updatedAt: 1000,
          progress: [10, 100],
          booknotes: [
            { id: 'n1', type: 'annotation', cfi: 'c1', note: 'x', createdAt: 1, updatedAt: 1 },
          ],
        });
      if (path === 'dup-hash/config.json')
        return JSON.stringify({
          updatedAt: 5000,
          progress: [70, 100],
          location: 'newer',
          booknotes: [
            { id: 'n2', type: 'bookmark', cfi: 'c2', note: 'y', createdAt: 2, updatedAt: 2 },
          ],
        });
      return '{}';
    });

    const mockFile = new File(['content'], 'test.epub', { type: 'application/epub+zip' });
    await service.importBook(mockFile, books);

    const writeCalls = fs.writeFile.mock.calls;
    const configWrite = writeCalls.find(
      (c: unknown[]) => (c[0] as string) === 'exact-hash/config.json',
    );
    expect(configWrite).toBeDefined();
    const writtenConfig = JSON.parse(configWrite![2] as string);
    // Base config from dup (progress page 70 > 10)
    expect(writtenConfig.progress).toEqual([70, 100]);
    expect(writtenConfig.location).toBe('newer');
    expect(writtenConfig.bookHash).toBe('exact-hash');
    // Merged booknotes from both
    expect(writtenConfig.booknotes).toHaveLength(2);
  });
});

describe('importBook with BookLookupIndex', () => {
  let service: TestAppService;

  beforeEach(() => {
    vi.clearAllMocks();
    service = new TestAppService();
    const fs = service.getFs();
    fs.exists.mockResolvedValue(false);
    fs.createDir.mockResolvedValue(undefined);
    fs.writeFile.mockResolvedValue(undefined);
    fs.removeDir.mockResolvedValue(undefined);
    fs.readFile.mockResolvedValue('{}');
  });

  it('updates the lookup index after a successful new-book import', async () => {
    const books: Book[] = [];
    const lookupIndex = buildBookLookupIndex(books);

    mockPartialMD5.mockResolvedValue('imported-hash');
    setupMockBookDoc();

    const mockFile = new File(['content'], 'test.epub', { type: 'application/epub+zip' });
    const result = await service.importBook(mockFile, books, { lookupIndex });

    expect(result).not.toBeNull();
    expect(result?.hash).toBe('imported-hash');
    // The lookup index must contain the freshly imported book
    expect(lookupIndex.byHash.get('imported-hash')).toBe(result);
    if (result?.metaHash) {
      const key = `${result.metaHash}:${result.format}`;
      expect(lookupIndex.byMetaKey.get(key)).toContain(result);
    }
  });

  it('finds existing book via lookup index without scanning books array', async () => {
    const metaHash = getMetadataHash(TEST_METADATA);
    const existingBook = makeBook({ hash: 'existing', metaHash });
    // Pass an EMPTY books array but a lookup index that already contains the book.
    // If the implementation falls back to books.find(), it will fail to find the
    // existing book and create a new one. If it consults the lookup index, it
    // will discover the existing book and update it.
    const books: Book[] = [];
    const lookupIndex = buildBookLookupIndex([existingBook]);

    mockPartialMD5.mockResolvedValue('existing'); // same hash as existing
    setupMockBookDoc();

    const mockFile = new File(['content'], 'test.epub', { type: 'application/epub+zip' });
    const result = await service.importBook(mockFile, books, { lookupIndex });

    // Should reuse the existing book object via lookup index
    expect(result).toBe(existingBook);
  });
});
