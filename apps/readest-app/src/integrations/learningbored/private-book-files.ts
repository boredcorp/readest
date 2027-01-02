import type { Book } from '@/types/book';
import type { FileSystem } from '@/types/system';
import { getLocalBookFilename } from '@/utils/book';
import { fileSha256 } from './file-content';
import {
  getLearningBoredPrivateBetaPolicy,
  PENDING_BOOK_REMOVAL_MESSAGE,
} from './private-beta-policy';
import { readRemoval } from './removal-journal';
import { transferLifetime, transferOwner } from './transfer-account';
import type { RestoredFile } from './private-backup';
import { type Download, writeDownload } from './download-removal';

// Keep prepared bytes off disk until parsing finishes. Each web import then
// shares the same compare-and-save transaction as private archive restoration.
export function preparePrivateImport(fs: FileSystem, overwrite: boolean) {
  if (!fs.writePrivateImport) return;
  const publish = fs.writePrivateImport.bind(fs);
  const owner = transferOwner();
  const lifetime = transferLifetime();
  const files: RestoredFile[] = [];
  function checkAccount() {
    if (owner !== transferOwner() || lifetime !== transferLifetime()) {
      throw new Error('The active transfer account changed.');
    }
  }
  return {
    files,
    checkAccount,
    async addBinary(path: string, content: ArrayBuffer) {
      const before =
        overwrite && (await fs.exists(path, 'Books'))
          ? await fs.readFile(path, 'Books', 'binary')
          : undefined;
      files.push({ path, content, before });
    },
    publish(book: Book, previous: Book | undefined, sampled: string, download: Download) {
      const check = () => {
        checkAccount();
        download?.check();
        assertPrivateImportAvailable(book.hash, sampled);
      };
      return writeDownload(download, () => {
        check();
        return publish({ book, previous, files, check });
      });
    },
  };
}

// A stale tab may still show an active book after device cleanup. Until the
// full removal settles, a retry can delete the local file again. Check the
// journal directly, including the legacy ID whose bytes may already be gone.
export function assertPrivateImportAvailable(hash: string, sampled: string) {
  const owner = transferOwner();
  if (!owner) return;
  for (const id of [hash, sampled]) {
    if (readRemoval(owner, id)?.removalTarget?.deletedAt) {
      throw new Error(PENDING_BOOK_REMOVAL_MESSAGE);
    }
  }
}

// Batch imports run concurrently. Wait only for another import of the exact same
// book, then look it up again once the first import has published or failed.
const imports = new Map<string, Promise<void>>();

export async function reservePrivateImport(hash: string) {
  const previous = imports.get(hash);
  let release!: () => void;
  const promise = new Promise<void>((resolve) => {
    release = resolve;
  });
  imports.set(hash, promise);
  await previous;
  return () => {
    if (imports.get(hash) === promise) imports.delete(hash);
    release();
  };
}

// Keep existing references only when the original local bytes prove this is the same book.
// A cloud-only record or a matching sample cannot identify the contents of a new import.
export async function privateBookHash(fs: FileSystem, file: File, legacy?: Book) {
  const digest = await fileSha256(file);
  if (legacy && !legacy.deletedAt) {
    const path = getLocalBookFilename(legacy);
    if (await fs.exists(path, 'Books')) {
      const stored = await fs.openFile(path, 'Books');
      if (stored.size === file.size && (await fileSha256(stored)) === digest) return legacy.hash;
    }
  }
  // The Reader storage and sync contracts require 32 lowercase hex characters.
  return digest.slice(0, 32);
}

export async function localBookCopies(fs: FileSystem, book: Book) {
  const original = getLocalBookFilename(book);
  const files = new Set([original]);
  // Earlier private reimports could save renamed copies beside the original. Match
  // only direct children of this book's own directory with its exact file format.
  if (
    getLearningBoredPrivateBetaPolicy().active &&
    fs.listFileNames &&
    /^[a-f0-9]{32}$/u.test(book.hash)
  ) {
    const extension = original.slice(original.lastIndexOf('.'));
    for (const name of await fs.listFileNames(book.hash, 'Books')) {
      if (name.endsWith(extension) && !name.includes('/') && !name.includes('\\')) {
        files.add(book.hash + '/' + name);
      }
    }
  }
  return [...files];
}
