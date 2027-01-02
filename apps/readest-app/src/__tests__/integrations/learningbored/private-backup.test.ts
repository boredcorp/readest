import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import type { AppService } from '@/types/system';
import type { Book } from '@/types/book';
import { createBackupZip, restoreFromBackupZip } from '@/services/backupService';
import { removeLocalCopies } from '@/integrations/learningbored/download-removal';
import { reserveRemoval } from '@/integrations/learningbored/removal-journal';
import { updateTransferSession } from '@/integrations/learningbored/transfer-account';

vi.mock('@/utils/zip', () => ({ configureZip: vi.fn() }));
vi.mock('@zip.js/zip.js', () => ({
  BlobWriter: class {
    getData() {
      return { arrayBuffer: async () => new ArrayBuffer(0) };
    }
  },
  ZipWriter: class {
    add() {}
    close() {}
  },
  Uint8ArrayReader: class {},
  BlobReader: class {},
  Uint8ArrayWriter: class {},
  ZipReader: class {
    getEntries() {
      return entries;
    }
    close() {}
  },
}));

const entries: { filename: string; getData: () => Promise<Uint8Array> }[] = [];
const entry = (filename: string, value: string) => ({
  filename,
  getData: vi.fn(async () => new TextEncoder().encode(value)),
});
const book = (id: string): Book => ({
  hash: id.repeat(32),
  title: 'The Moon',
  author: 'A. Writer',
  format: 'EPUB',
  createdAt: 1,
  updatedAt: 2,
});
function fixture(library: Book[], backup: Book[], files = backup) {
  entries.push(entry('library.json', JSON.stringify(backup)));
  for (const { hash } of files) {
    for (const name of ['The Moon.epub', 'cover.png', 'config.json']) {
      entries.push(entry(hash + '/' + name, '{}'));
    }
  }
  const service = {
    loadLibraryBooks: vi.fn(async () => library),
    saveLibraryBooks: vi.fn(),
    exists: vi.fn(async (_path: string) => false),
    createDir: vi.fn(),
    readFile: vi.fn(
      async (_path: string, _base: string, _mode: string): Promise<string | ArrayBuffer> => '{}',
    ),
    writeFile: vi.fn(),
    deleteFile: vi.fn(),
    importBook: vi.fn(),
    resolveFilePath: vi.fn(),
  };
  return {
    service,
    restore: () => restoreFromBackupZip(service as unknown as AppService, new Blob()),
  };
}

beforeEach(() => {
  vi.stubEnv('NEXT_PUBLIC_LEARNINGBORED_DEPLOYMENT_PROFILE', 'private_beta');
  const session = { user: { id: 'tester' }, access_token: 'fixture' };
  localStorage.setItem('user', JSON.stringify(session.user));
  localStorage.setItem('token', session.access_token);
  updateTransferSession(session);
});

afterEach(() => {
  entries.length = 0;
  updateTransferSession(null);
  localStorage.clear();
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
});

it('skips removed books before restoring files and counts only usable additions and updates', async () => {
  const deleted = { ...book('a'), deletedAt: 10, updatedAt: 10 };
  const pending = book('b');
  const local = book('c');
  const unchanged = [deleted, pending, local];
  const library = [...unchanged, book('d')];
  const before = structuredClone(unchanged);
  const old = { ...book('f'), deletedAt: 4 };
  const { service, restore } = fixture(library, [
    book('a'),
    pending,
    local,
    book('d'),
    book('e'),
    old,
  ]);
  reserveRemoval('tester', pending, true, 1, false);
  await removeLocalCopies(local.hash, async () => {});

  expect(await restore()).toMatchObject({ booksAdded: 1, booksUpdated: 1, booksSkipped: 4 });
  expect(unchanged).toEqual(before);
  expect(library.map((b) => b.hash)).toEqual(['a', 'b', 'c', 'd', 'e'].map((id) => id.repeat(32)));
  expect(service.writeFile).toHaveBeenCalledTimes(6);
  for (const file of entries.slice(1)) {
    if (!/^[de]/u.test(file.filename)) expect(file.getData).not.toHaveBeenCalled();
  }
});

it('does not extract private unlisted directories or retry them as explicit imports', async () => {
  const pending = book('a');
  reserveRemoval('tester', pending, true, 1, false);
  const { service, restore } = fixture([], [], [pending, book('b')]);
  expect(await restore()).toMatchObject({ booksAdded: 0, booksUpdated: 0, booksSkipped: 2 });
  expect(service.writeFile).not.toHaveBeenCalled();
  expect(service.importBook).not.toHaveBeenCalled();
  expect(service.saveLibraryBooks).not.toHaveBeenCalled();
});

it('keeps a completed book visible if the next book cannot be restored', async () => {
  const first = book('a');
  const { service, restore } = fixture([], [first, book('b')]);
  entries[6] = entry(entries[6]!.filename, '{');
  await expect(restore()).rejects.toThrow('Invalid book configuration');
  expect(service.saveLibraryBooks).toHaveBeenCalledExactlyOnceWith([
    expect.objectContaining({ hash: first.hash, downloadedAt: expect.any(Number) }),
  ]);
  expect(service.writeFile).toHaveBeenCalledTimes(3);
  expect(service.writeFile.mock.calls.every(([name]) => name.startsWith(first.hash + '/'))).toBe(
    true,
  );
});

it.each(['save', 'write'])('discards unpublished private files after a failed %s', async (step) => {
  const library: Book[] = [];
  const { service, restore } = fixture(library, [book('a')]);
  const files = new Set<string>();
  service.writeFile.mockImplementation(async (path: string) => {
    files.add(path);
    if (step === 'write' && path.endsWith('config.json')) throw new Error('write');
  });
  service.deleteFile.mockImplementation(async (path: string) => files.delete(path));
  if (step === 'save') service.saveLibraryBooks.mockRejectedValueOnce(new Error('save'));
  await expect(restore()).rejects.toThrow(step);
  expect(files.size).toBe(0);
  expect(library).toEqual([]);
});

it('keeps unverified notes separate when the original book is no longer available for comparison', async () => {
  const active = { ...book('a'), uploadedAt: 12, downloadedAt: null };
  const { service, restore } = fixture([active], [book('a')]);
  service.exists.mockImplementation(async (path: string) => path.endsWith('/config.json'));
  service.readFile.mockResolvedValue(
    JSON.stringify({ booknotes: [{ id: 'older', deletedAt: 15 }] }),
  );
  expect(await restore()).toMatchObject({ booksSkipped: 1, booksUpdated: 0 });
  expect(service.writeFile).not.toHaveBeenCalled();
  expect(service.saveLibraryBooks).not.toHaveBeenCalled();
});

it('writes exactly the verified entry bytes when the archive reader returns a slice', async () => {
  const { service, restore } = fixture([], [book('a')]);
  const data = new TextEncoder().encode('book');
  entries[1]!.getData = async () => data.subarray(1, 3);
  await restore();
  expect([...new Uint8Array(service.writeFile.mock.calls[0]![2])]).toEqual([...data.slice(1, 3)]);
});

it('skips a different revision with the same legacy id, name and length before merging notes', async () => {
  const active = { ...book('a'), downloadedAt: 12 };
  const { service, restore } = fixture([active], [book('a')]);
  service.exists.mockResolvedValue(true);
  service.readFile.mockImplementation(async (_path, _base, mode) =>
    mode === 'binary' ? new TextEncoder().encode('AB').buffer : '{}',
  );
  const before = { ...active };
  expect(await restore()).toMatchObject({ booksSkipped: 1, booksUpdated: 0 });
  expect(active).toEqual(before);
  expect(entries[3]!.getData).not.toHaveBeenCalled();
  expect(service.writeFile).not.toHaveBeenCalled();
  expect(service.saveLibraryBooks).not.toHaveBeenCalled();
});

it.each([true, false])(
  'never imports private note receipts from a ZIP (existing book %s)',
  async (exists) => {
    const { service, restore } = fixture(exists ? [book('a')] : [], [book('a')]);
    service.exists.mockResolvedValue(exists);
    service.readFile.mockImplementation(async (_path, _base, mode) =>
      mode === 'binary'
        ? new TextEncoder().encode('{}').buffer
        : JSON.stringify({ privateNoteReceipts: { local: '12:0' }, lastSyncedAtNotes: 44 }),
    );
    entries[3] = entry(
      entries[3]!.filename,
      JSON.stringify({
        booknotes: [{ id: 'foreign', updatedAt: 12, deletedAt: 22 }],
        privateNoteReceipts: { foreign: '12:22' },
        lastSyncedAtNotes: 12345,
        progress: [3, 5],
      }),
    );
    await restore();
    const saved = service.writeFile.mock.calls.find(([path]) => path.endsWith('/config.json'))!;
    const config = JSON.parse(saved[2]);
    expect(config.booknotes[0].deletedAt).toBe(22);
    expect(config.privateNoteReceipts).toEqual(exists ? { local: '12:0' } : undefined);
    expect(config.lastSyncedAtNotes).toBe(exists ? 44 : undefined);
  },
);

it('preserves note deletions in either copy despite a later edit timestamp in the other', async () => {
  const { service, restore } = fixture([book('a')], [book('a')]);
  service.exists.mockResolvedValue(true);
  const removed = { id: 'a', deletedAt: 20, updatedAt: 10 };
  const archivedRemoval = { ...removed, id: 'b' };
  service.readFile.mockImplementation(async (_path, _base, mode) =>
    mode === 'binary'
      ? new TextEncoder().encode('{}').buffer
      : JSON.stringify({ booknotes: [removed, { id: 'b', updatedAt: 30 }] }),
  );
  entries[3] = entry(
    entries[3]!.filename,
    JSON.stringify({
      booknotes: [{ id: 'a', updatedAt: 30 }, archivedRemoval],
    }),
  );
  await restore();
  const saved = service.writeFile.mock.calls.find(([path]) => path.endsWith('/config.json'))!;
  expect(JSON.parse(saved[2]).booknotes).toEqual([removed, archivedRemoval]);
});

it('does not overwrite an unreadable local config that could contain note deletions', async () => {
  const { service, restore } = fixture([book('a')], [book('a')]);
  service.exists.mockResolvedValue(true);
  service.readFile.mockImplementation(async (_path, _base, mode) =>
    mode === 'binary' ? new TextEncoder().encode('{}').buffer : '{',
  );
  await expect(restore()).rejects.toThrow('Invalid book configuration');
  expect(service.writeFile).not.toHaveBeenCalled();
  expect(service.saveLibraryBooks).not.toHaveBeenCalled();
});

it('keeps current lifetimes and cloud markers instead of taking them from the archive', async () => {
  const active = { ...book('a'), createdAt: 12, updatedAt: 13, uploadedAt: null };
  const cloud = { ...book('b'), uploadedAt: 7 };
  const library: Book[] = [active, cloud];
  const { restore } = fixture(library, [
    { ...book('a'), updatedAt: 24, uploadedAt: 16 },
    { ...book('b'), updatedAt: 24, uploadedAt: null },
    { ...book('c'), uploadedAt: 19 },
  ]);
  expect(await restore()).toMatchObject({ booksUpdated: 2, booksAdded: 1 });
  expect(active.createdAt).toBe(12);
  expect(library.map((b) => b.uploadedAt)).toEqual([null, 7, null]);
});

it('respects an explicit device removal when signed out without access to owner markers', async () => {
  updateTransferSession(null);
  const active = { ...book('a'), downloadedAt: null };
  const { service, restore } = fixture([active], [book('a')]);
  expect(await restore()).toMatchObject({ booksSkipped: 1, booksUpdated: 0 });
  expect(service.writeFile).not.toHaveBeenCalled();
  expect(service.saveLibraryBooks).not.toHaveBeenCalled();
});

it('stops private restore before writing when the original account changes', async () => {
  const active = book('a');
  const { service, restore } = fixture([active], [active]);
  entries[1]!.getData = async () => {
    updateTransferSession(null);
    return new Uint8Array();
  };
  await expect(restore()).rejects.toThrow();
  expect(service.writeFile).not.toHaveBeenCalled();
  expect(service.saveLibraryBooks).not.toHaveBeenCalled();
});

it('stops export without logging private names or filesystem errors on an unreadable file', async () => {
  const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
  const hidden = { ...book('a'), title: 'Hidden', downloadedAt: 1 };
  const service = {
    loadLibraryBooks: vi.fn(async () => [hidden]),
    resolveFilePath: vi.fn(),
    readDirectory: vi.fn(async () => [{ path: hidden.hash + '/Hidden.epub', size: 12 }]),
    readFile: vi.fn().mockRejectedValue(new Error('private data')),
  };
  await expect(createBackupZip(service as unknown as AppService)).rejects.toThrow(
    /^Could not back up a local file\.$/u,
  );
  expect(warn).not.toHaveBeenCalled();
});

it('exports only managed files of live books, excluding orphans, removed files and old names', async () => {
  const active = { ...book('a'), downloadedAt: 1 };
  const removed = { ...book('b'), deletedAt: 12 };
  const live = [active.hash + '/The Moon.epub', active.hash + '/config.json'];
  const paths = [
    ...live,
    active.hash + '/Old.epub',
    removed.hash + '/config.json',
    book('c').hash + '/The Moon.epub',
  ];
  const service = {
    loadLibraryBooks: vi.fn(async () => [active, removed]),
    resolveFilePath: vi.fn(),
    readDirectory: vi.fn(async () => paths.map((path) => ({ path, size: 12 }))),
    readFile: vi.fn(async (_path: string) => new ArrayBuffer(12)),
  };
  await createBackupZip(service as unknown as AppService);
  expect(service.readFile.mock.calls.map(([path]) => path)).toEqual(live);
});

it.each(['missing', 'empty', 'short'])('stops export when a local document is %s', async (kind) => {
  const active = { ...book('a'), downloadedAt: 12 };
  const service = {
    loadLibraryBooks: vi.fn(async () => [active]),
    resolveFilePath: vi.fn(),
    readDirectory: vi.fn(async () =>
      kind === 'missing' ? [] : [{ path: active.hash + '/The Moon.epub', size: 12 }],
    ),
    readFile: vi.fn(async () => new ArrayBuffer(kind === 'empty' ? 0 : 6)),
  };
  await expect(createBackupZip(service as unknown as AppService)).rejects.toThrow(
    'Could not back up a local file.',
  );
});

it('allows cloud-only rows in a local export without promising a local copy', async () => {
  const service = {
    loadLibraryBooks: vi.fn(async () => [{ ...book('a'), uploadedAt: 8, downloadedAt: null }]),
    resolveFilePath: vi.fn(),
    readDirectory: vi.fn(async () => []),
  };
  await expect(createBackupZip(service as unknown as AppService)).resolves.toBeDefined();
});

it('does not include a stale local payload for a cloud-only row', async () => {
  const cloud = { ...book('a'), uploadedAt: 8, downloadedAt: null };
  const service = {
    loadLibraryBooks: vi.fn(async () => [cloud]),
    resolveFilePath: vi.fn(),
    readDirectory: vi.fn(async () => [{ path: cloud.hash + '/The Moon.epub', size: 12 }]),
    readFile: vi.fn(async () => new ArrayBuffer(12)),
  };
  await createBackupZip(service as unknown as AppService);
  expect(service.readFile).not.toHaveBeenCalled();
});

it.each(['metadata', 'cover', 'empty', 'wrong name'])(
  'skips an incomplete document (%s) before adding or updating local copies',
  async (kind) => {
    const active = { ...book('a'), downloadedAt: 15 };
    const library = [active];
    const archive = [book('a'), book('b')].map((row) => ({
      ...row,
      downloadedAt: 25,
      uploadedAt: 24,
    }));
    const { service, restore } = fixture(library, archive, kind === 'metadata' ? [] : archive);
    for (const item of entries.filter((file) => file.filename.endsWith('.epub'))) {
      if (kind === 'cover') entries.splice(entries.indexOf(item), 1);
      if (kind === 'empty') item.getData = async () => new Uint8Array();
      if (kind === 'wrong name') item.filename = item.filename.replace('The Moon', 'Other');
    }
    expect(await restore()).toMatchObject({ booksAdded: 0, booksUpdated: 0, booksSkipped: 2 });
    expect(service.writeFile).not.toHaveBeenCalled();
    expect(service.saveLibraryBooks).not.toHaveBeenCalled();
    expect(library).toEqual([{ ...book('a'), downloadedAt: 15 }]);
  },
);

it('marks a local copy only after restoring its file and keeps the current filename', async () => {
  const active = { ...book('a'), sourceTitle: 'Draft', downloadedAt: null };
  const library: Book[] = [active];
  const { service, restore } = fixture(library, [book('a'), book('b')]);
  expect(await restore()).toMatchObject({ booksAdded: 1, booksUpdated: 1, booksSkipped: 0 });
  expect(service.writeFile).toHaveBeenCalledWith(
    active.hash + '/Draft.epub',
    'Books',
    expect.anything(),
  );
  expect(library.every((row) => !!row.downloadedAt)).toBe(true);
});

it('rechecks device removal after reading an archive entry', async () => {
  const active = book('a');
  const { service, restore } = fixture([active], [active]);
  entries[1]!.getData = async () => {
    await removeLocalCopies(active.hash, async () => {});
    return new Uint8Array();
  };
  await expect(restore()).rejects.toThrow();
  expect(service.writeFile).not.toHaveBeenCalled();
});

it('preserves ordinary Reader restore semantics outside the private profile', async () => {
  updateTransferSession(null);
  vi.stubEnv('NEXT_PUBLIC_LEARNINGBORED_DEPLOYMENT_PROFILE', undefined);
  vi.stubEnv('NEXT_PUBLIC_LEARNINGBORED_ENABLED', undefined);
  const removed = { ...book('a'), deletedAt: 8 };
  const { restore } = fixture([removed], [book('a')]);
  expect(await restore()).toMatchObject({ booksUpdated: 1, booksAdded: 0 });
  expect(removed.deletedAt).toBeNull();
});
