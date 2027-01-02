import { transferOwner } from './transfer-account';

// A delayed stop belongs to the account that opened the book. Never adopt an
// unowned position or let a stale controller write under the next account.
export function bindSpeedReadingPositionKey(ordinaryKey: string) {
  const owner = transferOwner();
  if (owner === undefined) return () => ordinaryKey;
  if (!owner) return () => null;
  const scopedKey = `learningbored:rsvp:v1:${encodeURIComponent(owner)}:${ordinaryKey}`;
  return () => (transferOwner() === owner ? scopedKey : null);
}
