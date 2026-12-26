import { createTransfer, type TransferItem } from '@/store/transferStore';
import type { Book } from '@/types/book';
import { isUnfinishedRemoval } from './cloud-deletion';
import { requireTransferOwner } from './transfer-account';

// Each tab owns a snapshot of ordinary transfers. A later snapshot from
// another tab must never erase a deletion or republish a settled job.
const prefix = (owner: string) => 'learningbored:remove:v1:' + encodeURIComponent(owner) + ':';
const key = (owner: string, hash: string) => prefix(owner) + encodeURIComponent(hash);

function entry(owner: string, hash: string): TransferItem | string | undefined {
  const raw = localStorage.getItem(key(owner, hash));
  if (!raw) return;
  const job: TransferItem | string = JSON.parse(raw);
  if (typeof job === 'string') return job;
  if (!job.id || job.bookHash !== hash || !isUnfinishedRemoval(job)) {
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

export function reserveRemoval(
  owner: string,
  book: Book,
  removeDevice: boolean,
  priority: number,
  background: boolean,
) {
  requireTransferOwner(owner);
  const saved = readRemoval(owner, book.hash);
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

export function restoreRemovals(owner: string, transfers: Record<string, TransferItem>) {
  const start = prefix(owner);
  for (let i = 0; i < localStorage.length; i++) {
    const name = localStorage.key(i);
    if (!name?.startsWith(start)) continue;
    const hash = decodeURIComponent(name.slice(start.length));
    const job = readRemoval(owner, hash);
    if (job) transfers[job.id] = job;
  }
  // Import unfinished work from the previous owner-scoped queue once.
  for (const job of Object.values(transfers)) {
    if (!isUnfinishedRemoval(job)) continue;
    const saved = entry(owner, job.bookHash);
    if (!saved) localStorage.setItem(key(owner, job.bookHash), JSON.stringify(job));
    else if (typeof saved === 'string' || saved.id !== job.id) delete transfers[job.id];
  }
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
