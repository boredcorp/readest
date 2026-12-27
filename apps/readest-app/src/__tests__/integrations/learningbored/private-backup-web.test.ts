import { Blob as StreamBlob, Buffer } from 'node:buffer';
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

it.each(['quota', 'concurrent edit', 'success'])(
  'commits private files and both library rows together (%s)',
  async (scenario) => {
    const app = new WebAppService();
    const committed = new Map<string, unknown>();
    const transaction = vi.fn((_store: string, _mode: string) => {
      const staged = new Map<string, unknown>();
      let aborted = false;
      const tx = {
        oncomplete: () => {},
        onabort: () => {},
        abort() {
          aborted = true;
          tx.onabort();
        },
        objectStore: () => ({
          transaction: { abort: () => tx.abort() },
          get: (path: string) =>
            request(
              scenario === 'concurrent edit' &&
                _mode === 'readwrite' &&
                path.endsWith('/config.json')
                ? { content: JSON.stringify({ booknotes: [{ id: 'later' }] }) }
                : undefined,
            ),
          put: (entry: { path: string; content: unknown }) => {
            staged.set(entry.path, entry.content);
            if (staged.size === 1) {
              setTimeout(() => {
                if (aborted) return;
                if (scenario === 'quota' && staged.has('Readest/Books/library.json'))
                  return tx.abort();
                staged.forEach((value, key) => committed.set(key, value));
                tx.oncomplete();
              });
            }
          },
        }),
      };
      return tx;
    });
    vi.stubGlobal('indexedDB', { open: () => request({ transaction, close: vi.fn() }) });
    const { service } = emptyLibrary();
    const restore = restoreFromBackupZip(
      Object.assign(app, service) as unknown as AppService,
      await archive(JSON.stringify(config)),
    );
    if (scenario !== 'success') {
      await expect(restore).rejects.toThrow('Could not save');
      expect(committed.size).toBe(0);
    } else {
      await expect(restore).resolves.toMatchObject({ booksAdded: 1 });
      const base = 'Readest/Books/';
      expect(committed.get(base + 'library.json')).toEqual(
        committed.get(base + 'library.json.bak'),
      );
      expect(JSON.parse(String(committed.get(base + 'library.json')))).toMatchObject([
        { hash: book.hash },
      ]);
      expect(committed.get(base + book.hash + '/The Moon.epub')).toBeInstanceOf(ArrayBuffer);
      expect(committed.get(base + book.hash + '/config.json')).toBe(JSON.stringify(config));
    }
    expect(service.writeFile).not.toHaveBeenCalled();
    expect(transaction.mock.calls.filter((args) => args.at(1) === 'readwrite')).toHaveLength(1);
  },
);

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

it.each(['A. Writer', 'fictional book', 'blue moon'])(
  'rejects equal-length ZIP corruption before publishing a private book (%s)',
  async (marker) => {
    const { ERR_INVALID_SIGNATURE } = await import('@zip.js/zip.js');
    const { service } = emptyLibrary();
    const zip = await archive(JSON.stringify(config));
    // Stored entries let us change a payload byte without changing the length or JSON shape.
    const bytes = Buffer.from(await zip.arrayBuffer());
    const offset = bytes.indexOf(marker);
    expect(offset).toBeGreaterThan(0);
    bytes[offset] = bytes[offset]! ^ 1;
    await expect(
      restoreFromBackupZip(service as unknown as AppService, new Blob([bytes])),
    ).rejects.toThrow(ERR_INVALID_SIGNATURE);
    expect(service.writeFile).not.toHaveBeenCalled();
    expect(service.saveLibraryBooks).not.toHaveBeenCalled();
  },
);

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
