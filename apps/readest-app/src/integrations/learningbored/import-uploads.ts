import type { EnvConfigType } from '@/services/environment';
import { useLibraryStore } from '@/store/libraryStore';
import type { Book } from '@/types/book';

// Uploads can start after other imports, edits or deletion. Use the live row
// and leave account, opt-out and pending removal checks to queueAutoUpload.
export function queueIndexedImports(books: Book[], enqueue: (book: Book) => void) {
  for (const book of books) {
    const current = useLibraryStore.getState().getBookByHash(book.hash);
    if (
      current &&
      current.createdAt === book.createdAt &&
      !current.deletedAt &&
      !current.uploadedAt
    ) {
      enqueue(current);
    }
  }
}

export async function publishImportBatch(
  envConfig: EnvConfigType,
  imports: Promise<Book | null>[],
  enqueue?: (book: Book) => void,
) {
  const books = (await Promise.all(imports)).filter((book) => !!book);
  // The importer appends to a working array. Every batch needs a fresh live
  // index before the queue can find the book or apply an immediate receipt.
  // Private web imports already persisted each row, other adapters save last.
  await useLibraryStore.getState().updateBooks(envConfig, books, { skipSave: true });
  if (enqueue) queueIndexedImports(books, enqueue);
}
