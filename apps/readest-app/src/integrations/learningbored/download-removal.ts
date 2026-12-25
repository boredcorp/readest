import type { Book } from '@/types/book';
import { getLearningBoredPrivateBetaPolicy } from './private-beta-policy';
import { requireTransferOwner } from './transfer-account';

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

export function trackDownload(book: Book, owner: string | undefined) {
  if (!owner) return;
  const state = activity(book.hash);
  const revision = state.removals ? -1 : state.revision;
  state.downloads++;
  return {
    check() {
      requireTransferOwner(owner);
      if (book.deletedAt || revision !== state.revision) throw new Error('Book removed');
    },
    writes: state.writes,
    finish() {
      state.downloads--;
      release(book.hash, state);
    },
  };
}

export type Download = ReturnType<typeof trackDownload>;

export async function writeDownload<T>(download: Download, write: () => Promise<T>) {
  if (!download) return write();
  download.check();
  const pending = write();
  download.writes.add(pending);
  try {
    const result = await pending;
    download.check();
    return result;
  } finally {
    download.writes.delete(pending);
  }
}

export async function removeLocalCopies(hash: string, remove: () => Promise<void>) {
  if (!getLearningBoredPrivateBetaPolicy().active) return remove();
  const state = activity(hash);
  state.revision++;
  state.removals++;
  try {
    // Don't wait for network responses. Only writes that already reached
    // storage must settle before checking which files remain on the device.
    await Promise.allSettled(state.writes);
    await remove();
    await Promise.allSettled(libraryWrites);
  } finally {
    state.removals--;
    release(hash, state);
  }
}
