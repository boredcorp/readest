import type { AppService, DeleteAction } from '@/types/system';
import type { Book } from '@/types/book';
import type { TransferItem } from '@/store/transferStore';
import { requireTransferOwner, transferOwner } from './transfer-account';
import { getLearningBoredPrivateBetaPolicy } from './private-beta-policy';

// Until the last receipt arrives this is actionable work, even when retries
// have been exhausted. Ordinary Readest history remains dismissible.
export function isUnfinishedRemoval(item?: TransferItem) {
  return (
    item?.type === 'delete' &&
    item.status !== 'completed' &&
    getLearningBoredPrivateBetaPolicy().active
  );
}

// The signed-out library can contain old device files. It cannot authorize
// a cloud request, even if a book still carries an upload timestamp.
export function removalScope(action: DeleteAction, subject?: string) {
  const owner = transferOwner();
  if (owner === undefined) return 'ordinary';
  if (!subject && owner === null && action !== 'cloud') return 'device';
  if (!owner || owner !== subject) throw new Error('The active transfer account changed.');
  return action === 'local' ? 'device' : 'queue';
}

export async function removeLibraryCopy(
  service: Pick<AppService, 'deleteBook'>,
  book: Book,
  scope: ReturnType<typeof removalScope>,
) {
  if (scope === 'ordinary') return service.deleteBook(book, 'local');
  await service.deleteBook(book, 'local', { removeLocalCover: true });
  book.coverImageUrl = null;
}

export type CloudPart = 'book' | 'cover';
export interface PrivateRemoval {
  removeLocalCover?: boolean;
  remaining?: CloudPart[];
  onConfirmed?: (part: CloudPart) => void;
}

export class CloudCleanupPending extends Error {}

// Keep the cleanup obligation on the deletion itself. A learner can clear
// cancelled uploads from history while the request is still in flight.
export function reconcileDeletions(
  transfers: Record<string, TransferItem>,
  discardCopies: boolean,
) {
  const jobs = Object.values(transfers);
  const deletions = new Map(
    jobs
      .filter((job) => job.type === 'delete' && job.status === 'pending')
      .map((job) => [job.bookHash, job]),
  );
  if (!deletions.size) return;
  const next = { ...transfers };
  for (const copy of jobs) {
    const deletion = deletions.get(copy.bookHash);
    if (!deletion || copy.type === 'delete' || copy.status === 'completed') continue;
    if (copy.type === 'upload' && copy.startedAt && !deletion.remaining && !deletion.inventory) {
      next[deletion.id] = { ...deletion, remaining: ['book', 'cover'] };
    }
    if (discardCopies) delete next[copy.id];
  }
  return next;
}

// A failed or delayed book receipt cannot prevent the independent cover
// removal. Save only confirmed parts and recheck ownership before each call.
export async function removeCloudCopies(
  owner: string,
  remove: (part: CloudPart) => Promise<'deleted' | 'cleanup_pending' | undefined>,
  progress?: PrivateRemoval,
) {
  let failed = false;
  let pending = false;
  for (const part of progress?.remaining ?? (['book', 'cover'] as const)) {
    requireTransferOwner(owner);
    try {
      const state = await remove(part);
      requireTransferOwner(owner);
      if (state === 'deleted') progress?.onConfirmed?.(part);
      else if (state === 'cleanup_pending') pending = true;
      else failed = true;
    } catch {
      failed = true;
    }
  }
  if (failed) throw new Error('File deletion failed');
  if (pending) throw new CloudCleanupPending();
}
