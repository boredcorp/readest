import type { Book } from '@/types/book';
import type { AppService } from '@/types/system';
import { getLocalBookFilename } from '@/utils/book';
import {
  type Download,
  deviceRemoved,
  saveDownloadedLibrary,
  trackDownload,
  writeDownload,
} from './download-removal';
import { readRemoval } from './removal-journal';
import { transferOwner } from './transfer-account';

type Content = string | ArrayBuffer;
export type RestoredFile = { path: string; content: Content; before?: Content };
export type PrivateBookRestore = {
  book: Book;
  previous?: Book;
  files: RestoredFile[];
  check: () => void;
};

// A legacy sampled identifier cannot establish that the text and notes belong
// to this edition. The entire payload is already available from the archive.
export function sameBytes(left: ArrayBuffer, right: Uint8Array) {
  if (left.byteLength !== right.byteLength) return false;
  const bytes = new Uint8Array(left);
  for (let i = 0; i < bytes.length; i++) {
    if (bytes[i] !== right[i]) return false;
  }
  return true;
}

// Compare the preflight snapshot again in the library transaction. A concurrent
// import, removal or note edit must abort the book, including both library rows.
export function stagePrivateBook(
  store: IDBObjectStore,
  stored: Map<string, Book>,
  restore: PrivateBookRestore,
  resolve: (path: string) => string,
  importing = false,
) {
  const { book, previous, files, check } = restore;
  check();
  const current = stored.get(book.hash);
  // Only an explicit import can replace the same tombstone seen before the transaction.
  if (
    (importing ? current?.deletedAt !== previous?.deletedAt : current?.deletedAt) ||
    current?.createdAt !== previous?.createdAt ||
    current?.updatedAt !== previous?.updatedAt ||
    (current && getLocalBookFilename(current) !== getLocalBookFilename(book))
  ) {
    throw new Error('The local book changed.');
  }
  for (const { path, content, before } of files) {
    const key = resolve(path);
    const read = store.get(key);
    read.onsuccess = () => {
      try {
        check();
        const saved = read.result?.content;
        const unchanged =
          typeof before === 'string'
            ? before === (typeof saved === 'string' ? saved : new TextDecoder().decode(saved))
            : before === undefined
              ? !read.result
              : !!saved && sameBytes(saved, new Uint8Array(before));
        if (!unchanged) return store.transaction.abort();
        store.put({ path: key, content });
      } catch {
        store.transaction.abort();
      }
    };
  }
}

// Non-web adapters have no IndexedDB transaction. Keep at most one book in
// flight and undo writes if its files or library row could not be published.
async function saveWithRollback(service: AppService, restore: PrivateBookRestore, library: Book[]) {
  const { book, previous, files, check } = restore;
  const written: RestoredFile[] = [];
  if (!(await service.exists(book.hash, 'Books'))) await service.createDir(book.hash, 'Books');
  try {
    for (const file of files) {
      check();
      // Some adapters can report failure after creating a partial file.
      written.push(file);
      await service.writeFile(file.path, 'Books', file.content);
    }
    check();
    const next = previous ? library.map((b) => (b === previous ? book : b)) : [...library, book];
    await service.saveLibraryBooks(next);
  } catch (error) {
    check();
    await Promise.all(
      written.map(({ path, before }) =>
        before === undefined
          ? service.deleteFile(path, 'Books')
          : service.writeFile(path, 'Books', before),
      ),
    );
    throw error;
  }
}

// Restoring a library is a merge, not a deliberate reimport of each removed
// book. Hold the same device generations as downloads through the final save,
// but never confirm a fresh copy or clear a device removal marker.
export function beginBackupRestore(service: AppService) {
  const owner = transferOwner();
  const isPrivate = owner !== undefined;
  const downloads = new Map<string, Download>();

  function removed(hash: string) {
    if (owner !== transferOwner()) throw new Error('The active transfer account changed.');
    return !!owner && (deviceRemoved(owner, hash) || !!readRemoval(owner, hash));
  }

  function check(hash: string) {
    downloads.get(hash)?.check();
    if (removed(hash)) throw new Error('Book removed');
  }

  return {
    isPrivate,
    check,
    skip(book: Book, current?: Book) {
      if (!isPrivate) return false;
      if (book.deletedAt || current?.deletedAt || removed(book.hash)) return true;
      // Signed out, the library row is the only evidence of device removal.
      if (owner === null && current?.downloadedAt === null) return true;
      if (!downloads.has(book.hash)) {
        downloads.set(book.hash, trackDownload(book, owner ?? undefined));
      }
      return false;
    },
    async publish(book: Book, previous: Book | undefined, files: RestoredFile[], library: Book[]) {
      const restore = { book, previous, files, check: () => check(book.hash) };
      await writeDownload(downloads.get(book.hash), () => {
        restore.check();
        return saveDownloadedLibrary(
          service.restorePrivateBook
            ? service.restorePrivateBook(restore)
            : saveWithRollback(service, restore, library),
        );
      });
      restore.check();
    },
    finish() {
      for (const download of downloads.values()) download?.finish();
    },
  };
}
