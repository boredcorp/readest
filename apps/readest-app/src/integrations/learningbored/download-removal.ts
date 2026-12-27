import type { Book } from '@/types/book';
import { getLearningBoredPrivateBetaPolicy } from './private-beta-policy';
import { trackCloudCopy } from './removal-journal';
import { requireTransferOwner, transferOwner } from './transfer-account';

// Separate from the cloud queue lock. A queued download already holds that lock,
// while a direct open or a cover sync does not. Never hold this lock over a fetch.
const deviceKey = (owner: string, hash: string) =>
  'learningbored:device:v1:' + encodeURIComponent(owner) + ':' + encodeURIComponent(hash);

function withDeviceLock<T>(key: string | undefined, run: () => Promise<T>) {
  return key && typeof navigator !== 'undefined' && navigator.locks
    ? navigator.locks.request(key, run)
    : run();
}

export function deviceGeneration(owner: string, hash: string) {
  return localStorage.getItem(deviceKey(owner, hash))?.slice(1);
}

export function deviceRemoved(owner: string | undefined, hash: string) {
  return !!owner && localStorage.getItem(deviceKey(owner, hash))?.startsWith('-') === true;
}

// The local path is shared by copies of a Book, including stale library snapshots.
// Track it only while work is in flight. A signed-out device removal must also
// invalidate work started before sign-out.
interface Activity {
  revision: number;
  downloads: number;
  removals: number;
  writes: Set<Promise<unknown>>;
}
const active = new Map<string, Activity>();
// A cover batch saves one snapshot of the entire library.
const libraryWrites = new Set<Promise<void>>();

export async function saveDownloadedLibrary(save: Promise<void> | undefined) {
  if (!save || !getLearningBoredPrivateBetaPolicy().active) return save;
  libraryWrites.add(save);
  try {
    await save;
  } finally {
    libraryWrites.delete(save);
  }
}

function activity(hash: string) {
  const state = active.get(hash) ?? {
    revision: 0,
    downloads: 0,
    removals: 0,
    writes: new Set<Promise<unknown>>(),
  };
  active.set(hash, state);
  return state;
}

function release(hash: string, state: Activity) {
  if (!state.downloads && !state.removals) active.delete(hash);
}

export function trackDownload(
  book: Pick<Book, 'hash' | 'deletedAt'>,
  owner: string | undefined,
  signal?: AbortSignal,
  source: 'device' | 'cloud' = 'device',
) {
  if (!owner) return;
  const state = activity(book.hash);
  const key = deviceKey(owner, book.hash);
  const generation = deviceGeneration(owner, book.hash);
  const cloudCurrent = source === 'cloud' ? trackCloudCopy(owner, book.hash) : undefined;
  const revision = state.removals ? -1 : state.revision;
  state.downloads++;
  return {
    key,
    signal,
    removedDuringWrite() {
      return (
        transferOwner() === owner &&
        generation !== deviceGeneration(owner, book.hash) &&
        deviceRemoved(owner, book.hash)
      );
    },
    check() {
      signal?.throwIfAborted();
      requireTransferOwner(owner);
      if (
        book.deletedAt ||
        (cloudCurrent && !cloudCurrent()) ||
        revision !== state.revision ||
        generation !== deviceGeneration(owner, book.hash)
      )
        throw new Error('Book removed');
    },
    async confirm() {
      if (!generation) return;
      await withDeviceLock(key, async () => {
        this.check();
        // Keep the generation so old queued downloads remain invalid after a fresh copy.
        localStorage.setItem(key, '+' + generation);
      });
    },
    writes: state.writes,
    finish() {
      state.downloads--;
      release(book.hash, state);
    },
  };
}

export type Download = ReturnType<typeof trackDownload>;

// Neither the legacy sample nor the full ID exists when an import starts.
// Snapshot this account's removal generations before opening the file. A later
// removal must win even if it completes while parsing or waiting on another import.
export function beginPrivateImport() {
  const owner = transferOwner();
  const generations = new Map<string, string | undefined>();
  if (owner) {
    const prefix = deviceKey(owner, '');
    for (let i = 0; i < localStorage.length; i++) {
      const key = localStorage.key(i);
      if (key?.startsWith(prefix)) {
        generations.set(key.slice(prefix.length), localStorage.getItem(key)?.slice(1));
      }
    }
  }
  return (book: Book, sampled: string) => {
    if (transferOwner() !== owner) throw new Error('The active transfer account changed.');
    if (!owner) return;
    const download = trackDownload(book, owner);
    // A legacy removal can also remove the only bytes needed to prove the match,
    // in which case the same import would otherwise appear to have a new ID.
    for (const hash of [book.hash, sampled]) {
      if (deviceGeneration(owner, hash) !== generations.get(encodeURIComponent(hash))) {
        download?.finish();
        throw new Error('Book removed');
      }
    }
    return download;
  };
}

export async function writeDownload<T>(
  download: Download,
  write: () => Promise<T>,
  discard?: () => Promise<void>,
) {
  if (!download) return write();
  return withDeviceLock(download.key, async () => {
    download.check();
    const pending = write();
    download.writes.add(pending);
    try {
      const result = await pending;
      // Without Web Locks a different tab can finish removal while IndexedDB
      // is still writing. Only discard bytes for a still-removed device copy.
      if (discard && download.removedDuringWrite()) await discard();
      download.check();
      return result;
    } finally {
      download.writes.delete(pending);
    }
  });
}

export async function removeLocalCopies(hash: string, remove: () => Promise<void>) {
  if (!getLearningBoredPrivateBetaPolicy().active) return remove();
  const state = activity(hash);
  const owner = transferOwner();
  const key = owner ? deviceKey(owner, hash) : undefined;
  state.revision++;
  state.removals++;
  try {
    // Don't wait for network responses. Only writes that already reached
    // storage must settle before checking which files remain on the device.
    await withDeviceLock(key, async () => {
      if (owner && key) {
        requireTransferOwner(owner);
        localStorage.setItem(key, '-' + crypto.randomUUID());
      }
      await Promise.allSettled(state.writes);
      await remove();
    });
    await Promise.allSettled(libraryWrites);
  } finally {
    state.removals--;
    release(hash, state);
  }
}
