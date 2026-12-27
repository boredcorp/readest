import type { Book, BookConfig, BookNote } from '@/types/book';
import { decodeBookJson } from './book-json';
import { readBooks } from './library-merge';

// A page turn in another tab cannot establish that a note was deliberately recreated.
// A fresh annotation at the same location has its own ID.
export function mergePrivateBookNotes(current: BookNote[] = [], incoming: BookNote[] = []) {
  const notes = new Map<string, BookNote>();
  for (const note of [...current, ...incoming]) {
    const existing = notes.get(note.id);
    if (!existing) {
      notes.set(note.id, note);
    } else if (!!existing.deletedAt !== !!note.deletedAt) {
      if (note.deletedAt) notes.set(note.id, note);
    } else if ((note.updatedAt ?? 0) > (existing.updatedAt ?? 0)) {
      notes.set(note.id, note);
    }
  }
  return [...notes.values()];
}

function mergeSettings(saved: BookConfig, next: BookConfig) {
  if (!saved.booknotes?.length) return;
  // A stale tab's sync cursor cannot cover another tab's unsent changes.
  if ((next.lastSyncedAtNotes ?? 0) > (saved.lastSyncedAtNotes ?? 0)) {
    const incoming = new Map(next.booknotes?.map((note) => [note.id, note]));
    const missing = saved.booknotes.some((note) => {
      const seen = incoming.get(note.id);
      return (
        !seen || (seen.deletedAt ?? 0) < (note.deletedAt ?? 0) || seen.updatedAt < note.updatedAt
      );
    });
    if (missing) next.lastSyncedAtNotes = saved.lastSyncedAtNotes;
  }
  next.booknotes = mergePrivateBookNotes(saved.booknotes, next.booknotes);
}

// IndexedDB orders these read/write transactions across tabs, even without Web Locks.
// Keep the saving tab's progress and preferences, merging only notes for this book lifetime.
export function savePrivateBookConfig(
  db: IDBDatabase,
  library: string,
  path: string,
  book: Book,
  content: string,
) {
  return new Promise<void>((resolve, reject) => {
    const tx = db.transaction('files', 'readwrite');
    tx.oncomplete = () => resolve();
    tx.onabort = () => reject(new Error('Could not save book settings.'));
    const store = tx.objectStore('files');
    const main = store.get(library);
    const backup = store.get(library + '.bak');
    const config = store.get(path);
    config.onsuccess = () => {
      try {
        const books = readBooks(main.result) ?? readBooks(backup.result);
        if (!books && (main.result || backup.result)) return tx.abort();
        // Initial import writes the first config before publishing the library row.
        const current = books?.find((row) => row.hash === book.hash);
        if (current && (current.deletedAt || current.createdAt !== book.createdAt)) return;
        const next: BookConfig = JSON.parse(decodeBookJson(content, true));
        if (config.result) {
          const saved: BookConfig = JSON.parse(decodeBookJson(config.result.content, true));
          mergeSettings(saved, next);
        }
        store.put({ path, content: JSON.stringify(next) });
      } catch {
        tx.abort();
      }
    };
  });
}
