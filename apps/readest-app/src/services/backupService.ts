import type { Configuration, Entry, ZipWriter } from '@zip.js/zip.js';
import { decodeBookJson } from '@/integrations/learningbored/book-json';
import { beginLibraryExport } from '@/integrations/learningbored/library-account';
import {
  beginBackupRestore,
  type RestoredFile,
  sameBytes,
} from '@/integrations/learningbored/private-backup';
import { mergePrivateBookNotes } from '@/integrations/learningbored/private-book-config';
import { getLearningBoredPrivateBetaPolicy } from '@/integrations/learningbored/private-beta-policy';
import { AppService } from '@/types/system';
import { EXTS } from '@/libs/document';
import { isTauriAppPlatform } from '@/services/environment';
import { Book, BookConfig, BookNote } from '@/types/book';
import {
  getBookNavFilename,
  getConfigFilename,
  getCoverFilename,
  getLibraryFilename,
  getLocalBookFilename,
} from '@/utils/book';
import { configureZip } from '@/utils/zip';

/** Book file extensions for identifying book files in backup directories. */
const BOOK_EXTS = new Set(Object.values(EXTS));

/**
 * Merge two BookConfigs: uses the config with higher reading progress as base,
 * then merges booknotes by id. Private deletions take precedence over edits.
 */
export function mergeBookConfigs(
  current: Partial<BookConfig>,
  backup: Partial<BookConfig>,
): Partial<BookConfig> {
  const currentPage = current.progress?.[0] ?? 0;
  const backupPage = backup.progress?.[0] ?? 0;

  // Use the config with higher progress as base
  const base = backupPage > currentPage ? { ...backup } : { ...current };

  // Merge booknotes from both configs
  if (getLearningBoredPrivateBetaPolicy().active) {
    base.booknotes = mergePrivateBookNotes(current.booknotes, backup.booknotes);
    return base;
  }
  const noteMap = new Map<string, BookNote>();
  for (const note of current.booknotes ?? []) {
    noteMap.set(note.id, note);
  }
  for (const note of backup.booknotes ?? []) {
    const existing = noteMap.get(note.id);
    if (!existing || (note.updatedAt || 0) > (existing.updatedAt || 0)) {
      noteMap.set(note.id, note);
    }
  }
  base.booknotes = [...noteMap.values()];

  return base;
}

/**
 * Merge two Book metadata records: uses the one with higher updatedAt as base,
 * then reconciles timestamps. Only marks as deleted if BOTH sides agree.
 */
export function mergeBookMetadata(current: Book, backup: Book): Book {
  const base = backup.updatedAt > current.updatedAt ? { ...backup } : { ...current };
  base.updatedAt = Math.max(current.updatedAt, backup.updatedAt);
  base.createdAt = Math.min(current.createdAt, backup.createdAt);
  // Only deleted if BOTH sides agree
  base.deletedAt =
    current.deletedAt && backup.deletedAt ? Math.max(current.deletedAt, backup.deletedAt) : null;
  return base;
}

/** Library metadata files to skip from the directory scan. */
const LIBRARY_META_FILES = new Set([
  'library.json',
  'library.json.bak',
  'library_backup.json',
  'library.db',
  'library.db-shm',
  'library.db-wal',
]);

function isLibraryMetaFile(path: string): boolean {
  return LIBRARY_META_FILES.has(path);
}

type ProgressCallback = (current: number, total: number, filename: string) => void;

const sidecarPaths = (book: Book) => [
  getConfigFilename(book),
  getBookNavFilename(book),
  getCoverFilename(book),
];

/**
 * Shared logic: add all library entries to a ZipWriter.
 */
async function addBackupEntriesToZip(
  writer: ZipWriter<unknown>,
  appService: AppService,
  onProgress?: ProgressCallback,
  check?: () => void,
): Promise<void> {
  const { Uint8ArrayReader } = await import('@zip.js/zip.js');

  // Generate canonical library.json from the current storage backend
  check?.();
  const books = await appService.loadLibraryBooks();
  check?.();
  // eslint-disable-next-line @typescript-eslint/no-unused-vars
  const libraryBooks = books.map(({ coverImageUrl, ...rest }) => rest);
  const libraryJson = new TextEncoder().encode(JSON.stringify(libraryBooks, null, 2));
  await writer.add(getLibraryFilename(), new Uint8ArrayReader(libraryJson));

  // Add all book files, skipping library metadata files
  check?.();
  const booksDir = await appService.resolveFilePath('', 'Books');
  check?.();
  const files = await appService.readDirectory(booksDir, 'None');
  let bookFiles = files.filter((f) => f.size > 0 && !isLibraryMetaFile(f.path));
  const isPrivate = getLearningBoredPrivateBetaPolicy().active;
  if (isPrivate) {
    const managed = new Set(
      books
        .filter((book) => !book.deletedAt)
        .flatMap((book) =>
          book.downloadedAt === null
            ? sidecarPaths(book)
            : [getLocalBookFilename(book), ...sidecarPaths(book)],
        ),
    );
    bookFiles = bookFiles.filter((file) => managed.has(file.path));
    const paths = new Set(bookFiles.map((file) => file.path));
    for (const book of books) {
      if (!book.deletedAt && book.downloadedAt && !paths.has(getLocalBookFilename(book))) {
        throw new Error('Could not back up a local file.');
      }
    }
  }
  const total = bookFiles.length;

  for (let i = 0; i < bookFiles.length; i++) {
    check?.();
    const file = bookFiles[i]!;
    onProgress?.(i + 1, total, file.path);
    try {
      const content = await appService.readFile(file.path, 'Books', 'binary');
      const data = new Uint8Array(content as ArrayBuffer);
      // Text entries report characters, so their encoded bytes can be larger.
      if (isPrivate && data.byteLength < file.size) throw new Error('Incomplete file.');
      await writer.add(file.path, new Uint8ArrayReader(data), { level: 0 });
    } catch (error) {
      if (isPrivate) throw new Error('Could not back up a local file.');
      console.warn(`Skipping file ${file.path}:`, error);
    }
  }
}

const ZIP_WRITE_CONFIG: Partial<Configuration> = {
  useWebWorkers: true,
  useCompressionStream: true,
  chunkSize: 1 * 1024 * 1024, // 1MB chunks for streaming
};

/**
 * Create a backup zip in memory, returning an ArrayBuffer.
 * Used on web where streaming to a file is not available.
 */
export async function createBackupZip(
  appService: AppService,
  onProgress?: ProgressCallback,
  check?: () => void,
): Promise<ArrayBuffer> {
  await configureZip(ZIP_WRITE_CONFIG);
  const { BlobWriter, ZipWriter } = await import('@zip.js/zip.js');

  const blobWriter = new BlobWriter('application/zip');
  const writer = new ZipWriter(blobWriter);
  await addBackupEntriesToZip(writer, appService, onProgress, check);
  check?.();
  await writer.close();
  const blob = await blobWriter.getData();
  return await blob.arrayBuffer();
}

/**
 * Stream a backup zip directly to a file path on disk.
 * Uses TransformStream so only chunks are held in memory at a time.
 * Only available on Tauri (requires @tauri-apps/plugin-fs).
 */
export async function createBackupZipToFile(
  appService: AppService,
  filePath: string,
  onProgress?: ProgressCallback,
): Promise<void> {
  await configureZip(ZIP_WRITE_CONFIG);
  const { ZipWriter } = await import('@zip.js/zip.js');
  const { writeFile } = await import('@tauri-apps/plugin-fs');

  const { readable, writable } = new TransformStream<Uint8Array>();

  // Start streaming readable side to the file (runs concurrently)
  const writePromise = writeFile(filePath, readable);

  const writer = new ZipWriter(writable);
  await addBackupEntriesToZip(writer, appService, onProgress);
  await writer.close();
  await writePromise;
}

/**
 * Validate that zip entries contain a valid backup structure.
 * Must contain library.json at the root level.
 */
export function validateBackupStructure(entryNames: string[]): boolean {
  return entryNames.some((name) => name === getLibraryFilename());
}

/**
 * Restore library from a zip backup, merging with existing data.
 * - Override book files and cover images for existing books
 * - Merge book config files (keep higher progress, merge notes)
 * - Add new books not present in current library
 * - Private restores skip removed, pending and unlisted books before writing files
 * - Ordinary restores also import orphan hash directories not listed in library.json
 */
export async function restoreFromBackupZip(
  appService: AppService,
  zipBlob: Blob,
  onProgress?: ProgressCallback,
): Promise<{ booksAdded: number; booksUpdated: number; booksSkipped?: number }> {
  const restore = beginBackupRestore(appService);
  await configureZip();
  const { BlobReader, ZipReader } = await import('@zip.js/zip.js');
  // A fresh device has no original bytes to compare. Verify each private ZIP
  // entry as it is read, including the library and each book's sidecars.
  const reader = new ZipReader(new BlobReader(zipBlob), { checkSignature: restore.isPrivate });
  try {
    return await restoreEntries(appService, await reader.getEntries(), restore, onProgress);
  } finally {
    restore.finish();
    await reader.close();
  }
}

function entryBuffer(data: Uint8Array): ArrayBuffer {
  return data.byteLength === data.buffer.byteLength
    ? (data.buffer as ArrayBuffer)
    : new Uint8Array(data).buffer;
}

async function restoreEntries(
  appService: AppService,
  entries: Entry[],
  restore: ReturnType<typeof beginBackupRestore>,
  onProgress?: ProgressCallback,
) {
  const { Uint8ArrayWriter } = await import('@zip.js/zip.js');

  // Validate structure
  const entryNames = entries.map((e) => e.filename);
  if (!validateBackupStructure(entryNames)) {
    throw new Error('Invalid backup file: missing library.json');
  }

  // Filter to file entries only (directories don't have getData)
  const fileEntries = entries.filter((e) => !e.directory);

  // Read backup library.json
  const libraryEntry = fileEntries.find((e) => e.filename === getLibraryFilename());
  if (!libraryEntry) {
    throw new Error('Cannot read library.json from backup');
  }
  const libraryData = await libraryEntry.getData!(new Uint8ArrayWriter());
  const backupBooks: Book[] = JSON.parse(new TextDecoder().decode(libraryData));

  // Load current library
  const currentBooks = await appService.loadLibraryBooks();

  const currentBooksMap = new Map<string, Book>();
  for (const book of currentBooks) {
    currentBooksMap.set(book.hash, book);
  }

  // Collect orphan hash directories: in zip but not in library.json
  const backupHashes = new Set(backupBooks.map((b) => b.hash));
  const orphanHashes = new Set<string>();
  for (const entry of fileEntries) {
    const slashIdx = entry.filename.indexOf('/');
    if (slashIdx < 0) continue;
    const dir = entry.filename.slice(0, slashIdx);
    if (dir && !backupHashes.has(dir)) {
      orphanHashes.add(dir);
    }
  }

  let booksAdded = 0;
  let booksUpdated = 0;
  let booksSkipped = 0;
  const total = backupBooks.length + orphanHashes.size;

  for (let i = 0; i < backupBooks.length; i++) {
    const backupBook = backupBooks[i]!;
    onProgress?.(i + 1, total, backupBook.title);

    const existingBook = currentBooksMap.get(backupBook.hash);
    if (restore.skip(backupBook, existingBook)) {
      booksSkipped++;
      continue;
    }
    const bookDir = backupBook.hash;

    // Get all file entries for this book's directory
    const bookFileEntries = fileEntries.filter((e) => e.filename.startsWith(`${bookDir}/`));
    if (restore.isPrivate) {
      // A library row, cover or config cannot establish that the book is on
      // this device. Read the actual payload before writing any sidecars.
      const path = getLocalBookFilename(backupBook);
      const payload = bookFileEntries.find((entry) => entry.filename === path);
      const bytes = await payload?.getData?.(new Uint8ArrayWriter());
      restore.check(bookDir);
      if (
        !bytes?.byteLength ||
        (payload?.uncompressedSize != null && bytes.byteLength !== payload.uncompressedSize)
      ) {
        booksSkipped++;
        continue;
      }
      const localPath = getLocalBookFilename(existingBook ?? backupBook);
      const before = (await appService.exists(localPath, 'Books'))
        ? await appService.readFile(localPath, 'Books', 'binary')
        : undefined;
      // Until the original file is available, a matching legacy ID cannot
      // establish whether saved annotations belong to this edition.
      const unverifiedConfig =
        before === undefined && (await appService.exists(getConfigFilename(backupBook), 'Books'));
      restore.check(bookDir);
      if (
        unverifiedConfig ||
        (existingBook && existingBook.format !== backupBook.format) ||
        (before !== undefined && (typeof before === 'string' || !sameBytes(before, bytes)))
      ) {
        booksSkipped++;
        continue;
      }
      const files: RestoredFile[] = [{ path: localPath, content: entryBuffer(bytes), before }];
      const allowed = new Set(sidecarPaths(backupBook));
      for (const entry of bookFileEntries) {
        const path = entry.filename;
        if (!allowed.delete(path)) continue;
        const config = path === getConfigFilename(backupBook);
        const text = config || path === getBookNavFilename(backupBook);
        const data = await entry.getData!(new Uint8ArrayWriter());
        restore.check(bookDir);
        const prior = (await appService.exists(path, 'Books'))
          ? await appService.readFile(path, 'Books', text ? 'text' : 'binary')
          : undefined;
        restore.check(bookDir);
        let content = text ? decodeBookJson(data, config) : entryBuffer(data);
        if (config && typeof content === 'string') {
          // A portable ZIP cannot acknowledge uploads or establish where
          // this account stopped pulling, even when it has newer progress.
          const incoming: Partial<BookConfig> = JSON.parse(content);
          const local: Partial<BookConfig> | undefined =
            existingBook && prior !== undefined
              ? JSON.parse(decodeBookJson(prior, true))
              : undefined;
          const restored = local ? mergeBookConfigs(local, incoming) : incoming;
          restored.privateNoteReceipts = local?.privateNoteReceipts;
          restored.lastSyncedAtNotes = local?.lastSyncedAtNotes;
          restored.lastPushedAtNotes = local?.lastPushedAtNotes;
          content = JSON.stringify(restored);
        }
        files.push({ path, content, before: prior });
      }

      // Commit one complete book at a time. Never mutate the in-memory library
      // until its matching files, metadata and recovery copy were saved.
      const next = existingBook ? mergeBookMetadata(existingBook, backupBook) : backupBook;
      next.downloadedAt = Date.now();
      next.uploadedAt = existingBook ? existingBook.uploadedAt : null;
      if (existingBook) {
        next.createdAt = existingBook.createdAt;
        next.sourceTitle = existingBook.sourceTitle || existingBook.title;
      }
      await restore.publish(next, existingBook, files, currentBooks);
      if (existingBook) {
        Object.assign(existingBook, next);
        booksUpdated++;
      } else {
        currentBooks.push(next);
        currentBooksMap.set(next.hash, next);
        booksAdded++;
      }
      continue;
    }

    if (!existingBook && !(await appService.exists(bookDir, 'Books'))) {
      await appService.createDir(bookDir, 'Books');
    }
    for (const entry of bookFileEntries) {
      const { filename } = entry;
      let data: string | ArrayBuffer = (await entry.getData!(new Uint8ArrayWriter()))
        .buffer as ArrayBuffer;
      if (existingBook && filename.endsWith('/config.json')) {
        let currentConfig: Partial<BookConfig> = {};
        try {
          const str = (await appService.readFile(filename, 'Books', 'text')) as string;
          currentConfig = JSON.parse(str);
        } catch {
          /* use empty config if current doesn't exist */
        }
        const backupConfig: Partial<BookConfig> = JSON.parse(new TextDecoder().decode(data));
        data = JSON.stringify(mergeBookConfigs(currentConfig, backupConfig));
      }
      await appService.writeFile(filename, 'Books', data);
    }

    if (existingBook) {
      // Merge book metadata (timestamps, deletedAt reconciliation)
      const merged = mergeBookMetadata(existingBook, backupBook);
      Object.assign(existingBook, merged);
      booksUpdated++;
    } else {
      currentBooks.push(backupBook);
      currentBooksMap.set(backupBook.hash, backupBook);
      booksAdded++;
    }
  }

  // Import orphan directories: hash dirs in zip not listed in library.json
  let orphanIdx = 0;
  for (const hash of orphanHashes) {
    orphanIdx++;
    if (!restore.isPrivate && currentBooksMap.has(hash)) continue;
    onProgress?.(backupBooks.length + orphanIdx, total, hash);
    const orphanEntries = fileEntries.filter((e) => e.filename.startsWith(`${hash}/`));
    // Find the book file by extension
    const bookEntry = orphanEntries.find((e) => {
      const ext = e.filename.split('.').pop()?.toLowerCase() ?? '';
      return BOOK_EXTS.has(ext);
    });
    if (!bookEntry) continue;
    // Without metadata an orphan import can choose a different ID after
    // extraction, leaving hidden bytes behind in the original directory.
    if (restore.isPrivate) {
      booksSkipped++;
      continue;
    }

    // Extract all files to the Books directory
    if (!(await appService.exists(hash, 'Books'))) {
      await appService.createDir(hash, 'Books');
    }
    for (const entry of orphanEntries) {
      const data = await entry.getData!(new Uint8ArrayWriter());
      await appService.writeFile(entry.filename, 'Books', data.buffer as ArrayBuffer);
    }

    // Import the book file from the extracted location
    try {
      const filePath = await appService.resolveFilePath(bookEntry.filename, 'Books');
      const imported = await appService.importBook(filePath, currentBooks, { overwrite: true });
      if (imported) {
        currentBooksMap.set(imported.hash, imported);
        booksAdded++;
      }
    } catch (error) {
      console.warn(`Failed to import orphan book from ${hash}:`, error);
    }
  }

  // Save merged library
  if (!restore.isPrivate) await appService.saveLibraryBooks(currentBooks);
  return { booksAdded, booksUpdated, ...(restore.isPrivate && { booksSkipped }) };
}

/**
 * Create and save a backup zip file.
 * On Tauri, streams directly to disk to avoid holding the entire zip in memory.
 * On web, builds the zip in memory and triggers a download.
 */
export async function saveBackupFile(
  appService: AppService,
  filename: string,
  onProgress?: ProgressCallback,
): Promise<boolean> {
  if (isTauriAppPlatform()) {
    // Tauri: stream directly to the chosen file path
    const { save: saveDialog } = await import('@tauri-apps/plugin-dialog');
    const ext = filename.split('.').pop() || 'zip';
    const filePath = await saveDialog({
      defaultPath: filename,
      filters: [{ name: ext.toUpperCase(), extensions: [ext] }],
    });
    if (!filePath) return false;
    await createBackupZipToFile(appService, filePath, onProgress);
    return true;
  } else {
    // Web: build zip in memory then save
    const check = beginLibraryExport();
    const zipData = await createBackupZip(appService, onProgress, check);
    check?.();
    return appService.saveFile(filename, zipData, { mimeType: 'application/zip' });
  }
}
