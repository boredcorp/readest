import type { Book } from '@/types/book';
import type { AppService } from '@/types/system';
import {
  type Download,
  deviceRemoved,
  saveDownloadedLibrary,
  trackDownload,
  writeDownload,
} from './download-removal';
import { readRemoval } from './removal-journal';
import { transferOwner } from './transfer-account';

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
    write(hash: string, path: string, content: string | ArrayBuffer) {
      return writeDownload(
        downloads.get(hash),
        () => {
          if (isPrivate) check(hash);
          return service.writeFile(path, 'Books', content);
        },
        () => service.deleteFile(path, 'Books'),
      );
    },
    async save(books: Book[]) {
      if (isPrivate && !downloads.size) return;
      for (const hash of downloads.keys()) check(hash);
      await saveDownloadedLibrary(service.saveLibraryBooks(books));
      for (const hash of downloads.keys()) check(hash);
    },
    finish() {
      for (const download of downloads.values()) download?.finish();
    },
  };
}
