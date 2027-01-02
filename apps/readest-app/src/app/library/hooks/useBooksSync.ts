import { useCallback, useEffect, useRef } from 'react';
import { Book } from '@/types/book';
import { useSync } from '@/hooks/useSync';
import { useEnv } from '@/context/EnvContext';
import { useAuth } from '@/context/AuthContext';
import { useLibraryStore } from '@/store/libraryStore';
import { useTranslation } from '@/hooks/useTranslation';
import { SYNC_BOOKS_INTERVAL_SEC } from '@/services/constants';
import { throttle } from '@/utils/throttle';
import { debounce } from '@/utils/debounce';
import { eventDispatcher } from '@/utils/event';
import { transferOwner } from '@/integrations/learningbored/transfer-account';
import { saveDownloadedLibrary } from '@/integrations/learningbored/download-removal';
import { newerBook } from '@/integrations/learningbored/library-merge';

export const useBooksSync = () => {
  const _ = useTranslation();
  const { user } = useAuth();
  const { appService } = useEnv();
  const { library, isSyncing, libraryLoaded } = useLibraryStore();
  const { setLibrary, setIsSyncing, setSyncProgress } = useLibraryStore();
  const { useSyncInited, syncedBooks, syncBooks, lastSyncedAtBooks } = useSync();
  const isPullingRef = useRef(false);

  const getNewBooks = useCallback(() => {
    if (!user) return {};
    const library = useLibraryStore.getState().library;
    const newBooks = library.filter(
      (book) =>
        !book.syncedAt ||
        lastSyncedAtBooks < book.updatedAt ||
        lastSyncedAtBooks < (book.deletedAt ?? 0),
    );
    return {
      books: newBooks,
      lastSyncedAt: lastSyncedAtBooks,
    };
  }, [user, lastSyncedAtBooks]);

  const pullLibrary = useCallback(
    async (fullRefresh = false, verbose = false) => {
      if (!user) return;
      if (isPullingRef.current) {
        console.log('Pull already in progress, skipping...');
        return;
      }
      try {
        isPullingRef.current = true;
        const library = useLibraryStore.getState().library;
        const syncedBooksCount = await syncBooks(
          [],
          'pull',
          (libraryLoaded && library.length === 0) || fullRefresh ? 0 : undefined,
        );
        if (verbose) {
          eventDispatcher.dispatch('toast', {
            type: 'info',
            message: _('{{count}} book(s) synced', { count: syncedBooksCount }),
          });
        }
      } finally {
        isPullingRef.current = false;
      }
    },
    [_, user, libraryLoaded, syncBooks],
  );

  // eslint-disable-next-line react-hooks/exhaustive-deps
  const handleAutoSync = useCallback(
    throttle(
      () => {
        const newBooks = getNewBooks();
        if (newBooks.lastSyncedAt) {
          syncBooks(newBooks.books, 'both');
        }
      },
      SYNC_BOOKS_INTERVAL_SEC * 1000,
      { emitLast: true },
    ),
    [syncBooks],
  );

  useEffect(() => {
    if (!user) return;
    if (isPullingRef.current) {
      return;
    }
    handleAutoSync();
  }, [user, library, handleAutoSync]);

  const pushLibrary = useCallback(async () => {
    if (!user) return;
    const newBooks = getNewBooks();
    if (newBooks.lastSyncedAt) {
      await syncBooks(newBooks?.books, 'push');
    }
  }, [user, syncBooks, getNewBooks]);

  useEffect(() => {
    if (!user || !useSyncInited || !libraryLoaded) return;
    pullLibrary();
  }, [user, useSyncInited, libraryLoaded, pullLibrary]);

  const updateLibrary = useCallback(async () => {
    if (!syncedBooks?.length) return;
    const owner = transferOwner();
    if (owner === null || (owner && owner !== user?.id)) return;

    // Process old books first so that when we update the library the order is preserved
    syncedBooks.sort((a, b) => a.updatedAt - b.updatedAt);
    const syncedByHash = new Map(syncedBooks.map((book) => [book.hash, book]));
    const oldBooks = library.filter((book) => syncedByHash.has(book.hash));
    // Publishing the library starts another sync. Ignore replayed removals
    // for missing or already settled entries, and preserve a later reimport.
    if (owner && syncedBooks.every((book) => book.deletedAt)) {
      const needsMerge = oldBooks.some((book) => {
        const remote = syncedByHash.get(book.hash)!;
        return (
          newerBook(book, remote, false) || (!book.syncedAt && book.deletedAt === remote.deletedAt)
        );
      });
      if (!needsMerge) {
        if (oldBooks.some((book) => !book.deletedAt && !book.syncedAt)) {
          await saveDownloadedLibrary(appService?.saveLibraryBooks(library));
        }
        return;
      }
    }
    // A newer local edit can win the metadata merge, but cannot restore an older backup.
    const backupRemoved = (book: Book, remote: Book) =>
      owner && remote.uploadedAt === null && book.uploadedAt && book.uploadedAt <= remote.updatedAt;
    const oldBooksNeedsDownload = oldBooks.filter((book) => {
      return (
        !book.deletedAt &&
        !(owner && syncedByHash.get(book.hash)?.deletedAt) &&
        book.uploadedAt &&
        !book.coverDownloadedAt &&
        !backupRemoved(book, syncedByHash.get(book.hash)!)
      );
    });

    const processOldBook = async (oldBook: Book) => {
      const matchingBook = syncedByHash.get(oldBook.hash);
      if (matchingBook) {
        if (owner && oldBook.deletedAt && !matchingBook.deletedAt && !matchingBook.uploadedAt)
          return oldBook;
        const useRemote = owner
          ? newerBook(oldBook, matchingBook)
          : matchingBook.updatedAt >= oldBook.updatedAt;
        if (!matchingBook.deletedAt && matchingBook.uploadedAt && !oldBook.coverDownloadedAt) {
          oldBook.coverImageUrl = await appService?.generateCoverImageUrl(oldBook);
        }
        const mergedBook: Book = useRemote
          ? { ...oldBook, ...matchingBook, syncedAt: Date.now() }
          : { ...matchingBook, ...oldBook, syncedAt: Date.now() };
        if (owner) {
          mergedBook.deletedAt = (useRemote ? matchingBook : oldBook).deletedAt ?? null;
          // The same bytes can have different imported filenames on different devices.
          // Sync presentation metadata without moving the device's backing file.
          if (oldBook.downloadedAt && !oldBook.deletedAt) {
            mergedBook.sourceTitle = oldBook.sourceTitle || oldBook.title;
            mergedBook.format = oldBook.format;
          }
          if (
            !mergedBook.deletedAt &&
            !mergedBook.uploadedAt &&
            matchingBook.uploadedAt &&
            oldBook.syncedAt !== null
          ) {
            mergedBook.uploadedAt = matchingBook.uploadedAt;
          }
          // A stale pull does not acknowledge a pending removal or reimport.
          if (!useRemote && Boolean(oldBook.deletedAt) !== Boolean(matchingBook.deletedAt)) {
            mergedBook.syncedAt = oldBook.syncedAt ?? null;
          }
        }
        if (backupRemoved(oldBook, matchingBook)) mergedBook.uploadedAt = null;
        return mergedBook;
      }
      return oldBook;
    };

    const oldBooksBatchSize = 100;
    for (let i = 0; i < oldBooksNeedsDownload.length; i += oldBooksBatchSize) {
      if (owner !== transferOwner()) return;
      const batch = oldBooksNeedsDownload
        .slice(i, i + oldBooksBatchSize)
        .filter(
          (book) =>
            !owner ||
            (useLibraryStore.getState().getBookByHash(book.hash) === book && !book.deletedAt),
        );
      if (!batch.length) continue;
      await appService?.downloadBookCovers(batch);
    }

    const merged = await Promise.all(library.map(processOldBook));
    if (owner !== transferOwner()) return;
    // Cover downloads can finish after a local removal or a queue receipt.
    // Only publish merged metadata for entries that are still current.
    const bySource = new Map(library.map((book, index) => [book, merged[index]!]));
    const updatedLibrary = owner
      ? useLibraryStore.getState().library.map((book) => {
          const next = bySource.get(book);
          return next && newerBook(book, next) ? next : book;
        })
      : merged;
    setLibrary(updatedLibrary);
    await saveDownloadedLibrary(appService?.saveLibraryBooks(updatedLibrary));

    const bookHashesInLibrary = new Set(updatedLibrary.map((book) => book.hash));
    const newBooks = syncedBooks.filter(
      (newBook) =>
        !bookHashesInLibrary.has(newBook.hash) && newBook.uploadedAt && !newBook.deletedAt,
    );

    const processNewBook = async (newBook: Book) => {
      newBook.coverImageUrl = await appService?.generateCoverImageUrl(newBook);
      newBook.syncedAt = Date.now();
    };

    if (newBooks.length > 0) {
      setIsSyncing(true);
    }
    try {
      const batchSize = 10;
      for (let i = 0; i < newBooks.length; i += batchSize) {
        if (owner !== transferOwner()) return;
        const batch = newBooks
          .slice(i, i + batchSize)
          .filter((book) => !owner || !useLibraryStore.getState().getBookByHash(book.hash));
        if (!batch.length) continue;
        await appService?.downloadBookCovers(batch);
        await Promise.all(batch.map(processNewBook));
        if (owner !== transferOwner()) return;
        const progress = Math.min((i + batchSize) / newBooks.length, 1);
        setSyncProgress(progress);
        const live = useLibraryStore.getState();
        const next = [...live.library, ...batch.filter((book) => !live.getBookByHash(book.hash))];
        setLibrary(next);
        await saveDownloadedLibrary(appService?.saveLibraryBooks(next));
      }
    } catch (err) {
      console.error('Error updating new books:', err);
    } finally {
      if (newBooks.length > 0) {
        setIsSyncing(false);
      }
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [syncedBooks]);

  // eslint-disable-next-line react-hooks/exhaustive-deps
  const debouncedUpdateLibrary = useCallback(
    debounce(() => updateLibrary(), 10000),
    [updateLibrary],
  );

  useEffect(() => {
    if (isSyncing) {
      debouncedUpdateLibrary();
    } else {
      updateLibrary();
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [syncedBooks, updateLibrary, debouncedUpdateLibrary]);

  return { pullLibrary, pushLibrary };
};
