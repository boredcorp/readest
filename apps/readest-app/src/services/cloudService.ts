import { AppService, FileSystem, BaseDir, DeleteAction } from '@/types/system';
import { Book } from '@/types/book';
import {
  getDir,
  getLocalBookFilename,
  getRemoteBookFilename,
  getCoverFilename,
} from '@/utils/book';
import {
  downloadFile,
  uploadFile,
  deleteFile as deleteCloudFile,
  createProgressHandler,
  batchGetDownloadUrls,
} from '@/libs/storage';
import { ClosableFile } from '@/utils/file';
import { ProgressHandler } from '@/utils/transfer';
import { requireTransferOwner } from '@/integrations/learningbored/transfer-account';
import { localBookCopies } from '@/integrations/learningbored/private-book-files';
import {
  type Download,
  deviceRemoved,
  removeLocalCopies,
  trackDownload,
  writeDownload,
} from '@/integrations/learningbored/download-removal';
import {
  removeCloudCopies,
  type PrivateRemoval,
} from '@/integrations/learningbored/cloud-deletion';
import { CLOUD_BOOKS_SUBDIR } from './constants';

export async function deleteBook(
  fs: FileSystem,
  book: Book,
  deleteAction: DeleteAction,
  removal?: PrivateRemoval,
): Promise<void> {
  const owner = deleteAction === 'local' ? undefined : requireTransferOwner();
  if (deleteAction === 'local' || deleteAction === 'both') {
    await removeLocalCopies(book.hash, async () => {
      const localDeleteFps = await localBookCopies(fs, book);
      if (deleteAction === 'both' || removal?.removeLocalCover)
        localDeleteFps.push(getCoverFilename(book));
      for (const fp of localDeleteFps) {
        if (await fs.exists(fp, 'Books')) {
          await fs.removeFile(fp, 'Books');
        }
      }
      if (deleteAction === 'local') {
        book.downloadedAt = null;
        if (removal?.removeLocalCover) book.coverDownloadedAt = null;
      } else {
        book.deletedAt = owner && book.deletedAt ? book.deletedAt : Date.now();
        book.downloadedAt = null;
        book.coverDownloadedAt = null;
      }
    });
  }
  if (owner && (book.uploadedAt || removal?.remaining?.length)) {
    await removeCloudCopies(
      owner,
      (part) => {
        const fp = part === 'book' ? getRemoteBookFilename(book) : getCoverFilename(book);
        return deleteCloudFile(
          `${CLOUD_BOOKS_SUBDIR}/${fp}`,
          owner,
          part === 'book' ? 'bookFileKey' : 'fileKey',
        );
      },
      removal,
    );
    book.uploadedAt = null;
  } else if ((deleteAction === 'cloud' || deleteAction === 'both') && book.uploadedAt) {
    const fps = [getRemoteBookFilename(book), getCoverFilename(book)];
    for (const fp of fps) {
      const cfp = `${CLOUD_BOOKS_SUBDIR}/${fp}`;
      try {
        deleteCloudFile(cfp);
      } catch (error) {
        console.log('Failed to delete uploaded file:', error);
      }
    }
    book.uploadedAt = null;
  }
}

export async function uploadFileToCloud(
  fs: FileSystem,
  resolveFilePath: (path: string, base: BaseDir) => Promise<string>,
  lfp: string,
  cfp: string,
  base: BaseDir,
  handleProgress: ProgressHandler,
  hash: string,
  temp: boolean = false,
  owner = requireTransferOwner(),
  signal?: AbortSignal,
): Promise<string | undefined> {
  signal?.throwIfAborted();
  const file = await fs.openFile(lfp, base, cfp);
  try {
    const localFullpath = await resolveFilePath(lfp, base);
    signal?.throwIfAborted();
    return await uploadFile(file, localFullpath, handleProgress, hash, temp, owner, signal);
  } finally {
    const f = file as ClosableFile;
    if (f && f.close) await f.close();
  }
}

export async function uploadBook(
  fs: FileSystem,
  resolveFilePath: (path: string, base: BaseDir) => Promise<string>,
  book: Book,
  onProgress?: ProgressHandler,
  signal?: AbortSignal,
): Promise<void> {
  const owner = requireTransferOwner();
  if (owner && book.deletedAt) throw new Error('Book removed');
  let uploaded = false;
  const completedFiles = { count: 0 };
  let toUploadFpCount = 0;
  const coverExist = await fs.exists(getCoverFilename(book), 'Books');
  let bookFileExist = await fs.exists(getLocalBookFilename(book), 'Books');
  if (coverExist) {
    toUploadFpCount++;
  }
  if (bookFileExist) {
    toUploadFpCount++;
  }
  if (!owner && !bookFileExist && book.url) {
    signal?.throwIfAborted();
    const source = (await fs.openFile(book.url, 'None', undefined, signal)) as ClosableFile;
    try {
      signal?.throwIfAborted();
      const bytes = await source.arrayBuffer();
      signal?.throwIfAborted();
      requireTransferOwner(owner);
      await fs.writeFile(getLocalBookFilename(book), 'Books', bytes, signal);
    } finally {
      await source.close?.();
    }
    bookFileExist = true;
  }

  if (owner && !bookFileExist) throw new Error('Book file not uploaded');
  const handleProgress = createProgressHandler(toUploadFpCount, completedFiles, onProgress);

  const send = async (lfp: string, remote: string) => {
    requireTransferOwner(owner);
    await uploadFileToCloud(
      fs,
      resolveFilePath,
      lfp,
      `${CLOUD_BOOKS_SUBDIR}/${remote}`,
      'Books',
      handleProgress,
      book.hash,
      false,
      owner,
      signal,
    );
    signal?.throwIfAborted();
    uploaded = true;
    completedFiles.count++;
  };
  if (coverExist) await send(getCoverFilename(book), getCoverFilename(book));
  if (bookFileExist) await send(getLocalBookFilename(book), getRemoteBookFilename(book));

  if (uploaded) {
    book.deletedAt = null;
    book.updatedAt = Date.now();
    book.uploadedAt = Date.now();
    book.downloadedAt = Date.now();
    book.coverDownloadedAt = Date.now();
  } else {
    throw new Error('Book file not uploaded');
  }
}

export async function downloadCloudFile(
  appService: AppService,
  localBooksDir: string,
  lfp: string,
  cfp: string,
  onProgress: ProgressHandler,
  owner = requireTransferOwner(),
  download?: Download,
): Promise<void> {
  const dstPath = `${localBooksDir}/${lfp}`;
  await downloadFile({ appService, cfp, dst: dstPath, onProgress, owner, download });
}

export async function downloadBookCovers(
  appService: AppService,
  fs: FileSystem,
  localBooksDir: string,
  books: Book[],
): Promise<void> {
  const owner = requireTransferOwner();
  if (owner) books = books.filter((book) => !deviceRemoved(owner, book.hash));
  if (!books.length) return;
  const filePaths = books.map((book) => ({
    lfp: getCoverFilename(book),
    cfp: `${CLOUD_BOOKS_SUBDIR}/${getCoverFilename(book)}`,
  }));
  // Capture before the URL request, which can itself outlive a removal.
  const downloads = books.map((book) => trackDownload(book, owner, undefined, 'cloud'));
  try {
    const downloadUrls = await batchGetDownloadUrls(filePaths, owner);
    await Promise.all(
      downloadUrls.map(async (file, index) => {
        try {
          const dst = `${localBooksDir}/${file.lfp}`;
          const book = books[index];
          const download = downloads[index];
          if (!book || !file.downloadUrl) return;
          download?.check();
          if (!(await fs.exists(getDir(book), 'Books'))) {
            await writeDownload(download, () => fs.createDir(getDir(book), 'Books'));
          }
          await downloadFile({
            appService,
            dst,
            cfp: file.cfp,
            url: file.downloadUrl,
            owner,
            download,
          });
          download?.check();
          if (!book.coverDownloadedAt) {
            book.coverDownloadedAt = Date.now();
          }
        } catch {
          console.error('Reader cover download failed.');
        }
      }),
    );
  } finally {
    for (const download of downloads) download?.finish();
  }
}

export async function downloadBook(
  appService: AppService,
  fs: FileSystem,
  localBooksDir: string,
  book: Book,
  onlyCover: boolean = false,
  redownload: boolean = false,
  onProgress?: ProgressHandler,
  signal?: AbortSignal,
): Promise<void> {
  const owner = requireTransferOwner();
  if (onlyCover && deviceRemoved(owner, book.hash)) return;
  const download = trackDownload(book, owner, signal, 'cloud');
  try {
    download?.check();
    let bookDownloaded = false;
    let bookCoverDownloaded = false;
    const completedFiles = { count: 0 };
    let toDownloadFpCount = 0;
    const needDownCover = !(await fs.exists(getCoverFilename(book), 'Books')) || redownload;
    const needDownBook =
      (!onlyCover && !(await fs.exists(getLocalBookFilename(book), 'Books'))) || redownload;
    if (needDownCover) {
      toDownloadFpCount++;
    }
    if (needDownBook) {
      toDownloadFpCount++;
    }

    const handleProgress = createProgressHandler(toDownloadFpCount, completedFiles, onProgress);

    if (!(await fs.exists(getDir(book), 'Books'))) {
      await writeDownload(download, () => fs.createDir(getDir(book), 'Books', undefined, signal));
    }

    try {
      if (needDownCover) {
        const lfp = getCoverFilename(book);
        const cfp = `${CLOUD_BOOKS_SUBDIR}/${lfp}`;
        await downloadCloudFile(
          appService,
          localBooksDir,
          lfp,
          cfp,
          handleProgress,
          owner,
          download,
        );
        bookCoverDownloaded = true;
      }
    } catch {
      download?.check();
      // don't throw error here since some books may not have cover images at all
      console.error('Reader cover download failed.');
    } finally {
      if (needDownCover) {
        completedFiles.count++;
      }
    }

    if (needDownBook) {
      const lfp = getLocalBookFilename(book);
      const cfp = `${CLOUD_BOOKS_SUBDIR}/${getRemoteBookFilename(book)}`;
      await downloadCloudFile(appService, localBooksDir, lfp, cfp, handleProgress, owner, download);
      const localFullpath = `${localBooksDir}/${lfp}`;
      bookDownloaded = await fs.exists(localFullpath, 'None');
      completedFiles.count++;
    }
    requireTransferOwner(owner);
    download?.check();
    // some books may not have cover image, so we need to check if the book is downloaded
    if (bookDownloaded || (!onlyCover && !needDownBook)) {
      await download?.confirm();
      download?.check();
      book.downloadedAt = Date.now();
    }
    if ((bookCoverDownloaded || !needDownCover) && !book.coverDownloadedAt) {
      book.coverDownloadedAt = Date.now();
    }
  } finally {
    download?.finish();
  }
}
