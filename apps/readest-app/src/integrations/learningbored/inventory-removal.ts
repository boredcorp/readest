import { purgeFiles } from '@/libs/storage';
import { CloudCleanupPending } from './cloud-deletion';
import { readerPermanentFileName } from './permanent-storage-key';
import { requireTransferOwner } from './transfer-account';

// The inventory may contain just one part of a book or a book absent from this device.
// Never reconstruct another key from local metadata or widen the selected set on retry.
export async function removeInventoryFiles(
  owner: string,
  keys: string[],
  onConfirmed: (key: string) => void,
): Promise<void> {
  requireTransferOwner(owner);
  const requested = new Set(keys);
  if (!requested.size || keys.some((key) => readerPermanentFileName(owner, key) === null)) {
    throw new Error('Invalid inventory removal.');
  }
  const result = await purgeFiles([...requested], true, owner);
  requireTransferOwner(owner);
  const { success, pending = [], failed } = result;
  const receipts = [...success, ...pending, ...failed.map((entry) => entry.fileKey)];
  if (
    success.length !== result.deletedCount ||
    pending.length !== (result.pendingCount ?? 0) ||
    failed.length !== result.failedCount ||
    receipts.some((key) => !requested.delete(key)) ||
    requested.size > 0
  ) {
    throw new Error('Invalid inventory removal receipt.');
  }
  for (const key of success) onConfirmed(key);
  if (failed.length) throw new Error('File deletion failed');
  if (pending.length) throw new CloudCleanupPending();
}
