import type { Book } from '@/types/book';

type Revision = { createdAt?: number; updatedAt: number; deletedAt?: number | null };

// The device that removed a book can run behind the device that imported
// it. A new lifetime must clear both clocks. A page turn clears neither.
function importedAfterRemoval(live: Revision, removed: Revision) {
  return (live.createdAt ?? 0) > Math.max(removed.createdAt ?? 0, removed.deletedAt ?? 0);
}

export function newerBook(current: Revision, next: Revision, acceptTie = true) {
  if (current.deletedAt && !next.deletedAt) return importedAfterRemoval(next, current);
  if (!current.deletedAt && next.deletedAt) return !importedAfterRemoval(current, next);
  if (current.createdAt && next.createdAt && current.createdAt !== next.createdAt) {
    return next.createdAt > current.createdAt;
  }
  if (current.deletedAt && next.deletedAt && current.deletedAt !== next.deletedAt) {
    return next.deletedAt > current.deletedAt;
  }
  return next.updatedAt > current.updatedAt || (acceptTie && next.updatedAt === current.updatedAt);
}

export function readBooks(entry: { content?: unknown } | undefined): Book[] | undefined {
  if (typeof entry?.content !== 'string') return;
  try {
    const data: unknown = JSON.parse(entry.content);
    if (Array.isArray(data) && data.every((book) => typeof book?.hash === 'string')) return data;
  } catch {
    // Try the same backup as safeLoadJSON.
  }
  return;
}

// IndexedDB serializes readwrite transactions on this store across tabs.
// Read the latest library inside the transaction, including books a stale
// snapshot has never seen, and publish both copies together.
export function savePrivateLibrary(
  db: IDBDatabase,
  path: string,
  books: Book[],
  removed: (hash: string) => boolean,
  stage?: (store: IDBObjectStore, stored: Map<string, Book>) => void,
) {
  return new Promise<void>((resolve, reject) => {
    const tx = db.transaction('files', 'readwrite');
    tx.oncomplete = () => resolve();
    tx.onabort = () => reject(new Error('Could not save the Reader library.'));
    const store = tx.objectStore('files');
    const main = store.get(path);
    const backup = store.get(path + '.bak');
    backup.onsuccess = () => {
      const current = readBooks(main.result) ?? readBooks(backup.result);
      if (!current && (main.result || backup.result)) {
        tx.abort();
        return;
      }
      const stored = new Map(current?.map((book) => [book.hash, book]));
      if (stage) {
        try {
          stage(store, stored);
        } catch {
          tx.abort();
          return;
        }
      }
      const merged = new Map<string, Book>();
      for (const book of books) {
        const previous = merged.get(book.hash) ?? stored.get(book.hash);
        merged.set(book.hash, previous && !newerBook(previous, book) ? previous : book);
      }
      for (const [hash, book] of stored) {
        if (!merged.has(hash)) merged.set(hash, book);
      }
      const content = JSON.stringify(
        Array.from(merged.values(), ({ coverImageUrl: _, ...book }) =>
          removed(book.hash) ? { ...book, downloadedAt: null, coverDownloadedAt: null } : book,
        ),
      );
      store.put({ path: path + '.bak', content });
      store.put({ path, content });
    };
  });
}
