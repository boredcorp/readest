import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { mergeBookConfigs } from '@/services/backupService';
import { loadBookConfig, saveBookConfig } from '@/services/bookService';
import type { EnvConfigType } from '@/services/environment';
import { WebAppService } from '@/services/webAppService';
import { useBookDataStore } from '@/store/bookDataStore';
import { useLibraryStore } from '@/store/libraryStore';
import { useReaderStore } from '@/store/readerStore';
import { eventDispatcher } from '@/utils/event';
import { noteEditTime } from '@/integrations/learningbored/private-note-sync';
import type { Book, BookConfig, BookNote } from '@/types/book';
import type { BookDoc } from '@/libs/document';
import type { SystemSettings } from '@/types/settings';

vi.mock('@/services/appService', () => ({ BaseAppService: class {} }));
vi.mock('@/services/nav', () => ({ updateToc: vi.fn() }));
vi.mock('@/store/settingsStore', () => ({ useSettingsStore: { getState: () => ({ settings }) } }));
vi.mock('@/utils/txt', () => ({ TxtToEpubConverter: vi.fn() }));
vi.mock('@/utils/svg', () => ({ svg2png: vi.fn() }));
vi.mock('@tauri-apps/plugin-http', () => ({ fetch: vi.fn() }));

const settings = { globalViewSettings: {} } as SystemSettings;
const book: Book = {
  hash: 'c'.repeat(32),
  title: 'Moon phases',
  author: 'A. Writer',
  format: 'PDF',
  createdAt: 1,
  updatedAt: 2,
};
const note: BookNote = {
  id: 'one',
  type: 'annotation',
  cfi: 'page-1',
  note: 'Example',
  createdAt: 5,
  updatedAt: 10,
};
const config: BookConfig = { booknotes: [note], updatedAt: 11 };
const path = 'Readest/Books/' + book.hash + '/config.json';
const index = 'Readest/Books/library.json';
const fs = new WebAppService().fs;

// Exercise the real web adapter. Reads and writes are visible to the same transaction.
function request<T>(result: T) {
  const req = { result, onsuccess: () => {} };
  queueMicrotask(() => req.onsuccess());
  return req;
}
const entries = new Map<string, string | ArrayBuffer>();
const transaction = vi.fn(() => {
  const tx = {
    oncomplete: () => {},
    onabort: () => {},
    abort: () => tx.onabort(),
    objectStore: () => ({
      get: (key: string) => request(entries.has(key) ? { content: entries.get(key) } : undefined),
      put: (entry: { path: string; content: string }) => entries.set(entry.path, entry.content),
    }),
  };
  queueMicrotask(() => queueMicrotask(() => tx.oncomplete()));
  return tx;
});

beforeEach(() => {
  vi.stubEnv('NEXT_PUBLIC_LEARNINGBORED_DEPLOYMENT_PROFILE', 'private_beta');
  vi.stubGlobal('indexedDB', { open: () => request({ transaction, close: vi.fn() }) });
  entries.set(index, JSON.stringify([book]));
  entries.set(path, JSON.stringify(config));
});

afterEach(() => {
  vi.restoreAllMocks();
  entries.clear();
  transaction.mockClear();
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
});

it('retains a deliberate offline edit made behind the last seen clock without overriding a later revision', async () => {
  vi.spyOn(Date, 'now').mockReturnValue(5);
  const edited = { ...note, updatedAt: noteEditTime(note), note: 'Edited' };
  await saveBookConfig(fs, book, { ...config, booknotes: [edited] });
  expect((await loadBookConfig(fs, book, settings)).booknotes).toEqual([
    { ...edited, updatedAt: 11 },
  ]);
  const concurrent = { ...note, updatedAt: 12, note: 'Changed elsewhere' };
  entries.set(path, JSON.stringify({ ...config, booknotes: [concurrent] }));
  await saveBookConfig(fs, book, { ...config, booknotes: [edited] });
  expect((await loadBookConfig(fs, book, settings)).booknotes).toEqual([concurrent]);
});

it('preserves deleted, edited and new notes across stale progress saves in one transaction', async () => {
  const stale = await loadBookConfig(fs, book, settings);
  const changed: BookConfig = {
    updatedAt: 55,
    booknotes: [
      { ...note, deletedAt: 20 },
      { ...note, id: 'two', updatedAt: 30, note: 'Later' },
    ],
  };
  await saveBookConfig(fs, book, changed);
  transaction.mockClear();
  stale.progress = [6, 15];
  stale.booknotes!.push({ ...note, id: 'two' }, { ...note, id: 'three' });
  await saveBookConfig(fs, book, stale, settings);
  expect(transaction).toHaveBeenCalledExactlyOnceWith('files', 'readwrite');
  expect(await loadBookConfig(fs, book, settings)).toMatchObject({
    progress: [6, 15],
    booknotes: [...changed.booknotes!, { ...note, id: 'three' }],
  });
});

it('keeps a private deletion with no location through reopen, save and older backup merge', async () => {
  const removed = { id: note.id, deletedAt: 20 };
  const unlocated = { ...note, id: 'other', cfi: '' };
  const incoming = { ...config, booknotes: [removed, unlocated] };
  entries.set(path, new TextEncoder().encode(JSON.stringify(incoming)).buffer);
  const env = {
    getAppService: async () => ({ loadBookConfig: () => loadBookConfig(fs, book, settings) }),
  } as unknown as EnvConfigType;
  useLibraryStore.getState().setLibrary([{ ...book }]);
  useBookDataStore.setState({
    booksData: {
      [book.hash]: {
        id: book.hash,
        book,
        file: new File([], 'mock.pdf'),
        config: null,
        isFixedLayout: true,
        bookDoc: { metadata: { title: book.title } } as BookDoc,
      },
    },
  });
  const key = book.hash + '-view';
  await useReaderStore.getState().initViewState(env, book.hash, key);
  const reopened = useBookDataStore.getState().getConfig(key)!;
  // The annotation sorter requires a string, even when a deletion has no location.
  expect(reopened.booknotes).toEqual([{ ...removed, cfi: '' }]);
  await saveBookConfig(fs, book, reopened, settings);
  const current = await loadBookConfig(fs, book, settings);
  // Only renderable notes reach the view. A progress save must not erase unrelated stored rows.
  expect(mergeBookConfigs(current, config).booknotes).toEqual([removed, unlocated]);
});

it.each([{ deletedAt: 20 }, { createdAt: 20 }])(
  'rejects a stale save across removal or reimport %o',
  async (change) => {
    entries.set(index, JSON.stringify([{ ...book, ...change }]));
    await expect(
      saveBookConfig(fs, book, { updatedAt: 30, booknotes: [{ ...note, deletedAt: 29 }] }),
    ).rejects.toThrow('book changed');
    expect(entries.get(path)).toBe(JSON.stringify(config));
  },
);

it('fails closed on unreadable private settings without losing the previous config', async () => {
  const failed = { ...fs, readFile: vi.fn().mockRejectedValue(new Error('Read interrupted')) };
  await expect(loadBookConfig(failed, book, settings)).rejects.toThrow();
  expect(entries.get(path)).toBe(JSON.stringify(config));
  entries.set(path, '{"booknotes":123}');
  await expect(loadBookConfig(fs, book, settings)).rejects.toThrow();
  await expect(saveBookConfig(fs, book, config)).rejects.toThrow();
  expect(entries.get(path)).toBe('{"booknotes":123}');
  entries.delete(path);
  expect(await loadBookConfig(fs, book, settings)).toMatchObject({ viewSettings: {} });
});

it('keeps unsynced note deletions eligible after another tab advances its sync cursor', async () => {
  const deleted = { ...note, xpointer0: 'p', deletedAt: 20 };
  entries.set(path, JSON.stringify({ ...config, booknotes: [deleted], lastSyncedAtNotes: 15 }));
  await saveBookConfig(fs, book, { ...config, lastSyncedAtNotes: 200_000_000 });
  expect(await loadBookConfig(fs, book, settings)).toMatchObject({
    booknotes: [deleted],
    lastSyncedAtNotes: 15,
  });
  await saveBookConfig(fs, book, {
    ...config,
    booknotes: [deleted],
    lastSyncedAtNotes: 200_000_000,
  });
  expect((await loadBookConfig(fs, book, settings)).lastSyncedAtNotes).toBe(200_000_000);
});

it.each([true, false])(
  'warns and keeps a stale edit in the open tab (library refreshed=%s)',
  async (refreshed) => {
    const toast = vi.spyOn(eventDispatcher, 'dispatch');
    const save = vi.fn();
    const env = {
      getAppService: async () => ({
        saveBookConfig: (original: Book, next: BookConfig) => saveBookConfig(fs, original, next),
        saveLibraryBooks: save,
      }),
    } as unknown as EnvConfigType;
    const replacement = { ...book, createdAt: 25 };
    entries.set(index, JSON.stringify([replacement]));
    useLibraryStore.getState().setLibrary([refreshed ? replacement : book]);
    const before = useLibraryStore.getState().library;
    useBookDataStore.setState({
      booksData: {
        [book.hash]: {
          id: book.hash,
          book,
          file: null,
          config,
          bookDoc: null,
          isFixedLayout: true,
        },
      },
    });
    const draft = useBookDataStore
      .getState()
      .updateBooknotes(book.hash, [{ ...note, note: 'New edit' }])!;
    await useBookDataStore.getState().saveConfig(env, book.hash, draft, settings);
    expect(toast).toHaveBeenCalledWith(
      'toast',
      expect.objectContaining({
        type: 'error',
        message: expect.stringMatching(/copy.*reopen/i),
      }),
    );
    expect(useBookDataStore.getState().getConfig(book.hash)?.booknotes?.[0]?.note).toBe('New edit');
    expect(entries.get(path)).toBe(JSON.stringify(config));
    expect(useLibraryStore.getState().library).toBe(before);
    expect(save).not.toHaveBeenCalled();
  },
);

it('leaves ordinary Readest config loading and replacement unchanged', async () => {
  vi.stubEnv('NEXT_PUBLIC_LEARNINGBORED_DEPLOYMENT_PROFILE', undefined);
  vi.stubEnv('NEXT_PUBLIC_LEARNINGBORED_ENABLED', undefined);
  entries.set(path, '{');
  expect(await loadBookConfig(fs, book, settings)).toMatchObject({ viewSettings: {} });
  await saveBookConfig(fs, book, config);
  await saveBookConfig(fs, book, { updatedAt: 30 });
  expect(entries.get(path)).toBe('{"updatedAt":30}');
});
