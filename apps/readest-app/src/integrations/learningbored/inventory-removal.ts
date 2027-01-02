import { purgeFiles } from '@/libs/storage';
import { CloudCleanupPending } from './cloud-deletion';
import { readerPermanentFile } from './permanent-storage-key';
import { requireTransferOwner } from './transfer-account';

// The inventory may contain just one part of a book or a book absent from this device.
// Never reconstruct another key from local metadata or widen the selected set on retry.
export async function removeInventoryFiles(
  owner: string,
  keys: string[],
  onConfirmed: (key: string, stillBackedUp: boolean) => void,
): Promise<void> {
  requireTransferOwner(owner);
  const requested = new Set(keys);
  const files = new Map(keys.map((key) => [key, readerPermanentFile(owner, key)]));
  if (!requested.size || keys.some((key) => !files.get(key))) {
    throw new Error('Invalid inventory removal.');
  }
  const result = await purgeFiles([...requested], true, owner);
  requireTransferOwner(owner);
  const { success, pending = [], failed, remainingBookHashes = [] } = result;
  const receipts = [...success, ...pending, ...failed.map((entry) => entry.fileKey)];
  const confirmedHashes = new Set(success.map((key) => files.get(key)?.hash));
  if (
    success.length !== result.deletedCount ||
    pending.length !== (result.pendingCount ?? 0) ||
    failed.length !== result.failedCount ||
    receipts.some((key) => !requested.delete(key)) ||
    requested.size > 0 ||
    !Array.isArray(remainingBookHashes) ||
    remainingBookHashes.some((hash) => !confirmedHashes.has(hash))
  ) {
    throw new Error('Invalid inventory removal receipt.');
  }
  for (const key of success) {
    const hash = files.get(key)?.hash;
    onConfirmed(key, !!hash && remainingBookHashes.includes(hash));
  }
  if (failed.length) throw new Error('File deletion failed');
  if (pending.length) throw new CloudCleanupPending();
}
