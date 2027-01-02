import type { SyncResult } from '@/libs/sync';
import type { BookConfig, BookNote } from '@/types/book';
import { sanitizeString } from '@/utils/sanitize';
import { getLearningBoredPrivateBetaPolicy } from './private-beta-policy';

// Only an intentional edit advances the revision. The device clock may lag
// behind the last observed change from another device or the server.
export function noteEditTime(note: Pick<BookNote, 'updatedAt'>) {
  const now = Date.now();
  return getLearningBoredPrivateBetaPolicy().active
    ? Math.max(now, (note.updatedAt ?? 0) + 1)
    : now;
}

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
  latest?: BookConfig | null,
): {
  receipts: Map<string, string>;
  accepted: NonNullable<SyncResult['notes']>;
  booknotes: BookNote[] | undefined;
} {
  const returned = new Map(rows?.map((row) => [row.id, row]));
  const local = new Map(latest?.booknotes?.map((note) => [note.id, note]));
  const rebased = new Map<string, BookNote>();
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
    // An edit made during the insert can predate the server's receipt. Move
    // that pending edit just past its verified base, never past another edit
    // or a removal. The receipt still covers only the snapshot we sent.
    const current = local.get(note.id);
    if (
      latest &&
      current &&
      !current.deletedAt &&
      !row.deleted_at &&
      row.updated_at != null &&
      current.type === note.type &&
      current.cfi === note.cfi &&
      (!current.bookHash || current.bookHash === note.bookHash) &&
      current.updatedAt >= note.updatedAt &&
      notePending(latest, current)
    ) {
      // The edit can share the original millisecond. Highlight changes may
      // replace createdAt but retain the same note ID and anchor.
      const changed =
        current.updatedAt > note.updatedAt ||
        current.note !== note.note ||
        current.text !== note.text ||
        current.color !== note.color ||
        current.style !== note.style;
      const base = new Date(row.updated_at).getTime();
      if (changed && current.updatedAt <= base) {
        rebased.set(note.id, { ...current, updatedAt: base + 1 });
      } else if (!changed && current.updatedAt < base) {
        // A subsequent pull can be empty. Keep the acknowledged server time
        // so the next intentional edit can advance it even on a slower device.
        const acknowledged = { ...current, updatedAt: base };
        rebased.set(note.id, acknowledged);
        receipts.set(note.id, noteRevision(acknowledged));
      }
    }
  }
  const booknotes = rebased.size
    ? latest?.booknotes?.map((note) => rebased.get(note.id) ?? note)
    : undefined;
  return { receipts, accepted, booknotes };
}
