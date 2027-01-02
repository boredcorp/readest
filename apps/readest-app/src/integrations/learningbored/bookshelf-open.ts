import type { EnvConfigType } from '@/services/environment';
import { useLibraryStore } from '@/store/libraryStore';
import type { Book } from '@/types/book';
import { trackDownload, writeDownload } from './download-removal';
import { trackCloudCopy } from './removal-journal';
import { transferOwner } from './transfer-account';

// Checking a local file can outlive a removal, even before a download starts.
export function trackBookshelfOpen(book: Book) {
  const owner = transferOwner();
  if (owner === undefined) return;
  const download = trackDownload(book, owner ?? undefined);
  const cloudCurrent = owner && trackCloudCopy(owner, book.hash);

  function isCurrent() {
    const live = useLibraryStore.getState().getBookByHash(book.hash);
    if (!live || live.deletedAt) return false;
    if (!download) return transferOwner() === null;
    try {
      download.check();
      return true;
    } catch {
      return false;
    }
  }

  return {
    isCurrent,
    get canDownload() {
      return !!cloudCurrent && cloudCurrent();
    },
    async recordLocalCopy(envConfig: EnvConfigType) {
      // A signed-out legacy library can still open its own device files.
      if (!download) return;
      try {
        await writeDownload(download, () =>
          useLibraryStore.getState().updateBook(envConfig, book, (current) => {
            download.check();
            if (current.deletedAt || current.downloadedAt) return;
            return { ...current, downloadedAt: Date.now() };
          }),
        );
      } catch (error) {
        if (isCurrent()) throw error;
      }
    },
    finish: () => download?.finish(),
  };
}
