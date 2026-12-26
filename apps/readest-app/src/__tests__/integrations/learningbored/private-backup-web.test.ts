import { Blob as StreamBlob } from 'node:buffer';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { restoreFromBackupZip } from '@/services/backupService';
import { loadBookConfig, loadBookNav } from '@/services/bookService';
import { WebAppService } from '@/services/webAppService';
import type { Book } from '@/types/book';
import type { SystemSettings } from '@/types/settings';
import type { AppService } from '@/types/system';
import { configureZip } from '@/utils/zip';

vi.mock('@/services/appService', () => ({ BaseAppService: class {} }));
vi.mock('@/utils/txt', () => ({ TxtToEpubConverter: vi.fn() }));
vi.mock('@/utils/svg', () => ({ svg2png: vi.fn() }));
vi.mock('@tauri-apps/plugin-http', () => ({ fetch: vi.fn() }));

const book: Book = {
  hash: 'a'.repeat(32),
  title: 'The Moon',
  author: 'A. Writer',
  format: 'EPUB',
  createdAt: 1,
  updatedAt: 2,
};
const config = {
  progress: [7, 23],
  location: 'chapter-1',
  booknotes: [{ id: 'one', note: 'Look at the blue moon 🌙', updatedAt: 123 }],
};
const nav = { version: 3, toc: [], sections: {} };
const settings = { globalViewSettings: {} } as SystemSettings;

// Keep the real web filesystem and its read/write modes. Only the backing store is in memory.
function request<T>(result: T) {
  const pending = { result, onsuccess: () => {} };
  queueMicrotask(() => pending.onsuccess());
  return pending;
}

beforeEach(() => {
  vi.stubEnv('NEXT_PUBLIC_LEARNINGBORED_DEPLOYMENT_PROFILE', 'private_beta');
  vi.stubGlobal('Blob', StreamBlob);
  const files = new Map<string, { path: string; content: unknown }>();
  const transaction = () => {
    const tx = {
      oncomplete: () => {},
      objectStore: () => ({
        get: (path: string) => request(files.get(path)),
        put: (file: { path: string; content: unknown }) => {
          files.set(file.path, file);
          queueMicrotask(() => tx.oncomplete());
        },
      }),
    };
    return tx;
  };
  vi.stubGlobal('indexedDB', { open: () => request({ transaction }) });
});

afterEach(() => {
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
});

async function archive(configText: string) {
  await configureZip();
  const { ZipWriter, Uint8ArrayWriter, Uint8ArrayReader } = await import('@zip.js/zip.js');
  const zip = new ZipWriter(new Uint8ArrayWriter(), { level: 0 });
  for (const [file, text] of Object.entries({
    'library.json': JSON.stringify([book]),
    [book.hash + '/The Moon.epub']: 'fictional book',
    [book.hash + '/config.json']: configText,
    [book.hash + '/nav.json']: JSON.stringify(nav),
  }))
    await zip.add(file, new Uint8ArrayReader(new TextEncoder().encode(text)));
  return new Blob([await zip.close()]);
}

function emptyLibrary() {
  const fs = new WebAppService().fs;
  const service = {
    loadLibraryBooks: vi.fn(async () => []),
    saveLibraryBooks: vi.fn(),
    exists: fs.exists.bind(fs),
    createDir: vi.fn(),
    writeFile: vi.fn(fs.writeFile.bind(fs)),
  };
  return {
    service,
    restore: async (configText: string) =>
      restoreFromBackupZip(service as unknown as AppService, await archive(configText)),
  };
}

it('reopens notes, progress and navigation from a ZIP added to an empty web library', async () => {
  const { service, restore } = emptyLibrary();
  await expect(restore(JSON.stringify(config))).resolves.toMatchObject({ booksAdded: 1 });
  const fs = new WebAppService().fs;
  expect(await loadBookConfig(fs, book, settings)).toMatchObject(config);
  expect(await loadBookNav(fs, book)).toEqual(nav);
  expect(service.writeFile).toHaveBeenCalledWith(
    book.hash + '/config.json',
    'Books',
    JSON.stringify(config),
  );
  expect(service.writeFile).toHaveBeenCalledWith(
    book.hash + '/nav.json',
    'Books',
    JSON.stringify(nav),
  );
});

it('can read a previously restored binary config as UTF-8 without changing its bytes', async () => {
  const fs = new WebAppService().fs;
  const bytes = new TextEncoder().encode(JSON.stringify(config)).buffer;
  const file = book.hash + '/config.json';
  await fs.writeFile(file, 'Books', bytes);
  expect(await fs.readFile(file, 'Books', 'text')).toBe(JSON.stringify(config));
  expect(await loadBookConfig(fs, book, settings)).toMatchObject(config);
  expect(await fs.readFile(file, 'Books', 'binary')).toEqual(bytes);
});

it.each(['{', 'null', '[]', '{"booknotes":42}', '{"progress":"bad"}'])(
  'refuses a malformed config (%s) before restoring files',
  async (invalid) => {
    const { service, restore } = emptyLibrary();
    await expect(restore(invalid)).rejects.toThrow('Invalid book configuration');
    expect(service.writeFile).not.toHaveBeenCalled();
    expect(service.saveLibraryBooks).not.toHaveBeenCalled();
  },
);
