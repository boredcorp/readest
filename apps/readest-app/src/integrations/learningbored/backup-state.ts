import { createSupabaseClient } from '@/utils/supabase';
import { readerPermanentFile } from './permanent-storage-key';
import { getLearningBoredPrivateBetaPolicy } from './private-beta-policy';

type AccountClient = ReturnType<typeof createSupabaseClient>;
type BackupRecord = { book_hash: string; uploaded_at?: unknown };

// Only an active book object proves a backup. A cover can survive a partial deletion.
async function backedUpHashes(client: AccountClient, owner: string, hashes: string[]) {
  const active = new Map<string, string | undefined>();
  for (let i = 0; i < hashes.length; i += 50) {
    const { data, count, error } = await client
      .from('files')
      .select('book_hash,file_key,created_at,updated_at', { count: 'exact' })
      .eq('user_id', owner)
      .is('deleted_at', null)
      .in('book_hash', hashes.slice(i, i + 50));
    if (error || !data || count !== data.length) throw new Error('Backup inventory unavailable.');
    for (const row of data) {
      const file = readerPermanentFile(owner, row.file_key);
      if (file?.hash && file.hash === row.book_hash && file.name !== 'cover.png') {
        const stamp = row.updated_at ?? row.created_at ?? undefined;
        const previous = active.get(file.hash);
        if (!previous || (stamp && Date.parse(stamp) > Date.parse(previous))) {
          active.set(file.hash, stamp);
        }
      }
    }
  }
  return active;
}

// A stale device can push a newer title or reading position after the file was removed.
export async function reconcileBookBackups(
  client: AccountClient,
  owner: string,
  books: BackupRecord[],
) {
  if (!getLearningBoredPrivateBetaPolicy().active) return;
  // Metadata edits and upload receipts can reach the server in either order.
  // Check even unmarked rows so an offline title edit cannot hide a valid file.
  const hashes = [...new Set(books.map((book) => book.book_hash))];
  const active = await backedUpHashes(client, owner, hashes);
  // Both file timestamps are nullable. A matching book receipt is a fallback
  // only when the inventory independently confirms an active file.
  for (const { book_hash, uploaded_at } of books) {
    if (active.has(book_hash) && !active.get(book_hash) && typeof uploaded_at === 'string') {
      active.set(book_hash, uploaded_at);
    }
  }
  for (const book of books) {
    if (!active.has(book.book_hash)) book.uploaded_at = null;
    else if (!book.uploaded_at) book.uploaded_at = active.get(book.book_hash) ?? null;
  }
}

// Account storage works without a local library. Advance the row timestamp so
// incremental pulls on other devices also receive the change.
export async function clearRemovedBackup(
  owner: string,
  fileKey: string,
  token: string,
  remainingBookHashes?: Set<string>,
) {
  const file = readerPermanentFile(owner, fileKey);
  if (!file?.hash || file.name === 'cover.png') return true;
  try {
    const client = createSupabaseClient(token);
    if ((await backedUpHashes(client, owner, [file.hash])).has(file.hash)) {
      remainingBookHashes?.add(file.hash);
      return true;
    }
    const { error } = await client
      .from('books')
      .update({ uploaded_at: null, updated_at: new Date().toISOString() })
      .eq('user_id', owner)
      .eq('book_hash', file.hash)
      .not('uploaded_at', 'is', null);
    // A later key in this same purge may have removed the surviving copy.
    if (!error) remainingBookHashes?.delete(file.hash);
    return !error;
  } catch {
    return false;
  }
}
