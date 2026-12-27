import type { SyncResult } from '@/libs/sync';
import type { BookConfig, BookNote } from '@/types/book';
import { sanitizeString } from '@/utils/sanitize';

// A newer download, even for this same book, says nothing about an upload.
// Older libraries without receipts replay once, including retired note IDs.
export function noteRevision(note: Pick<BookNote, 'updatedAt' | 'deletedAt'>) {
  return `${note.updatedAt}:${note.deletedAt ?? 0}`;
}

export function notePending(config: BookConfig, note: BookNote) {
  return config.privateNoteReceipts?.[note.id] !== noteRevision(note);
}

// POST returns the winning row, including when a stale write lost. An insert
// can be stamped by the server, so compare the edit itself, not just its date.
export function reviewPrivateNoteReply(
  notes: Partial<BookNote>[],
  rows: SyncResult['notes'],
): { receipts: Map<string, string>; accepted: NonNullable<SyncResult['notes']> } {
  const returned = new Map(rows?.map((row) => [row.id, row]));
  const receipts = new Map<string, string>();
  const accepted: NonNullable<SyncResult['notes']> = [];
  for (const note of notes) {
    if (!note.id || !note.bookHash || note.updatedAt == null) continue;
    const row = returned.get(note.id);
    if (!row || row.book_hash !== note.bookHash) continue;
    if (row.deleted_at) {
      // A retired ID cannot be edited or re-added, even by a later client.
      if (!(new Date(row.deleted_at).getTime() > 0)) continue;
    } else if (
      note.deletedAt ||
      row.type !== note.type ||
      (row.note ?? '') !== (note.note ?? '') ||
      (row.text ?? '') !== (sanitizeString(note.text) ?? '') ||
      (row.color ?? '') !== (note.color ?? '') ||
      (row.style ?? '') !== (note.style ?? '') ||
      (row.cfi !== note.cfi &&
        !(
          row.xpointer0 &&
          row.xpointer0 === note.xpointer0 &&
          (row.xpointer1 ?? '') === (note.xpointer1 ?? '')
        ))
    ) {
      continue;
    }
    receipts.set(note.id, noteRevision({ updatedAt: note.updatedAt, deletedAt: note.deletedAt }));
    accepted.push(row);
  }
  return { receipts, accepted };
}
