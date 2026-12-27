import { createTransfer, type TransferItem } from '@/store/transferStore';
import type { Book } from '@/types/book';
import { isUnfinishedRemoval } from './cloud-deletion';
import { requireTransferOwner } from './transfer-account';
import { readerPermanentFile } from './permanent-storage-key';
import type { FileRecord } from '@/libs/storage';

// Each tab owns a snapshot of ordinary transfers. A later snapshot from
// another tab must never erase a deletion or republish a settled job.
const prefix = (owner: string) => 'learningbored:remove:v1:' + encodeURIComponent(owner) + ':';
const key = (owner: string, hash: string) => prefix(owner) + encodeURIComponent(hash);

function entry(owner: string, hash: string): TransferItem | string | undefined {
  const raw = localStorage.getItem(key(owner, hash));
  if (raw === null) return;
  const job: TransferItem | string = JSON.parse(raw);
  if (typeof job === 'string') {
    if (!job) throw new Error('Empty cloud removal record');
    return job;
  }
  if (
    !job ||
    typeof job.id !== 'string' ||
    !job.id ||
    job.bookHash !== hash ||
    !isUnfinishedRemoval(job) ||
    !['pending', 'in_progress', 'failed', 'cleanup_pending'].includes(job.status) ||
    (job.remaining !== undefined &&
      (!Array.isArray(job.remaining) ||
        job.remaining.some((part) => part !== 'book' && part !== 'cover'))) ||
    (job.inventory !== undefined &&
      (!Array.isArray(job.inventory?.keys) ||
        typeof job.inventory.bookRemoved !== 'boolean' ||
        job.inventory.keys.some(
          (file) => typeof file !== 'string' || inventoryHash(owner, file, hash) !== hash,
        )))
  ) {
    throw new Error('Invalid cloud removal record');
  }
  return job;
}

export function readRemoval(owner: string, hash: string) {
  const saved = entry(owner, hash);
  return typeof saved === 'string' ? undefined : saved;
}

export function lastRemoval(owner: string, hash: string) {
  const saved = entry(owner, hash);
  return typeof saved === 'string' ? saved : undefined;
}

// Read the pending job or its receipt in one snapshot. A removal can settle
// between two separate reads, even before the first download check.
function cloudCopyGeneration(owner: string, hash: string) {
  try {
    const saved = entry(owner, hash);
    return typeof saved === 'object' ? null : saved;
  } catch {
    // An unreadable record blocks this book only, including in a cover batch.
    return null;
  }
}

export function trackCloudCopy(owner: string, hash: string) {
  const generation = cloudCopyGeneration(owner, hash);
  return () => generation !== null && generation === cloudCopyGeneration(owner, hash);
}

export function reserveRemoval(
  owner: string,
  book: Book,
  removeDevice: boolean,
  priority: number,
  background: boolean,
) {
  requireTransferOwner(owner);
  const saved = readRemoval(owner, book.hash);
  if (saved?.inventory) throw new Error('Finish selected file cleanup first');
  if (saved?.removalTarget && (!removeDevice || saved.removalTarget.deletedAt)) return saved;
  const job = saved ?? createTransfer(book.hash, book.title, 'delete', priority, background);
  const target = job.removalTarget ?? { format: book.format, sourceTitle: book.sourceTitle };
  if (removeDevice && !target.deletedAt) target.deletedAt = book.deletedAt || Date.now();
  job.removalTarget = target;
  // This is the write that must succeed before cancellation, local removal
  // or telling the learner their request is queued.
  localStorage.setItem(key(owner, book.hash), JSON.stringify(job));
  return job;
}

function inventoryHash(owner: string, fileKey: string, bookHash: string | null) {
  const file = readerPermanentFile(owner, fileKey);
  if (!file || (file.hash && bookHash && file.hash !== bookHash))
    throw new Error('Invalid inventory file.');
  // Standalone objects have no local copies to invalidate. Keep reversible
  // filenames in the outstanding keys only, never in the durable journal name.
  return file.hash ?? bookHash ?? 'standalone';
}

export function inventoryJobs(owner: string, files: FileRecord[]) {
  requireTransferOwner(owner);
  if (!files.length) throw new Error('No files selected');
  const groups = new Map<string, Set<string>>();
  for (const file of files) {
    const hash = inventoryHash(owner, file.file_key, file.book_hash);
    if (readRemoval(owner, hash)) throw new Error('Finish existing cleanup first');
    const keys = groups.get(hash) ?? new Set<string>();
    keys.add(file.file_key);
    groups.set(hash, keys);
  }
  return Array.from(groups, ([hash, keys]) => {
    const names = Array.from(keys, (k) => readerPermanentFile(owner, k)!.name);
    const job = createTransfer(hash, names.join(', '), 'delete', 1, true);
    job.inventory = { keys: [...keys], bookRemoved: false };
    return job;
  });
}

export function reserveInventoryJob(owner: string, job: TransferItem) {
  requireTransferOwner(owner);
  if (readRemoval(owner, job.bookHash)) throw new Error('Finish existing cleanup first');
  localStorage.setItem(key(owner, job.bookHash), JSON.stringify(job));
}

export function restoreRemovals(owner: string, transfers: Record<string, TransferItem>) {
  const start = prefix(owner);
  const blocked = new Set<string>();
  for (let i = 0; i < localStorage.length; i++) {
    const name = localStorage.key(i);
    if (!name?.startsWith(start)) continue;
    const suffix = name.slice(start.length);
    try {
      const hash = decodeURIComponent(suffix);
      const job = readRemoval(owner, hash);
      if (job) transfers[job.id] = job;
    } catch {
      // Preserve the damaged entry in place. Never treat it as permission to copy.
      blocked.add(suffix);
    }
  }
  // Import unfinished work from the previous owner-scoped queue once.
  for (const job of Object.values(transfers)) {
    if (blocked.has(encodeURIComponent(job.bookHash))) {
      delete transfers[job.id];
      continue;
    }
    if (!isUnfinishedRemoval(job)) continue;
    const saved = entry(owner, job.bookHash);
    if (!saved) localStorage.setItem(key(owner, job.bookHash), JSON.stringify(job));
    else if (typeof saved === 'string' || saved.id !== job.id) delete transfers[job.id];
  }
  return blocked.size;
}

export function checkpointRemoval(owner: string, job: TransferItem) {
  requireTransferOwner(owner);
  const saved = readRemoval(owner, job.bookHash);
  if (saved?.id !== job.id) return;
  const name = key(owner, job.bookHash);
  // Never downgrade a full removal or lose receipts obtained by another tab.
  const remaining = saved.remaining?.filter(
    (part) => !job.remaining || job.remaining.includes(part),
  );
  localStorage.setItem(
    name,
    JSON.stringify({
      ...job,
      removalTarget: saved.removalTarget,
      remaining: remaining ?? job.remaining,
      inventory:
        saved.inventory && job.inventory
          ? {
              keys: saved.inventory.keys.filter((k) => job.inventory!.keys.includes(k)),
              bookRemoved: saved.inventory.bookRemoved || job.inventory.bookRemoved,
            }
          : saved.inventory,
    }),
  );
}

export function settleRemoval(owner: string, executed: TransferItem, removedDevice: boolean) {
  requireTransferOwner(owner);
  const saved = readRemoval(owner, executed.bookHash);
  if (saved?.id !== executed.id) throw new Error('Cloud removal changed');
  const name = key(owner, executed.bookHash);
  if (saved.removalTarget?.deletedAt && !removedDevice) {
    // Another tab requested both copies during the cloud request.
    const pending: TransferItem = { ...saved, status: 'pending', remaining: [] };
    localStorage.setItem(name, JSON.stringify(pending));
    return pending;
  }
  // Keep only an opaque generation, so even after settlement a stale tab
  // cannot restore its pre-removal upload or download. Discard the title.
  localStorage.setItem(name, JSON.stringify(executed.id));
  return undefined;
}

// Even if the library index has already dropped the book, the deletion
// still has the original filename inputs. Never journal the book or token.
export function removalBook(job: TransferItem, source?: Book): Book | undefined {
  const target = job.removalTarget;
  if (!target) return source && { ...source };
  return {
    hash: job.bookHash,
    title: job.bookTitle,
    author: '',
    createdAt: job.createdAt,
    updatedAt: job.createdAt,
    ...target,
    deletedAt: source?.deletedAt || target.deletedAt,
  };
}

export function runBookTransfer(owner: string, hash: string, run: () => Promise<void>) {
  return typeof navigator !== 'undefined' && navigator.locks
    ? navigator.locks.request(key(owner, hash), run)
    : run();
}
