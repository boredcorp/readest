import { useCallback, useEffect } from 'react';
import { useAuth } from '@/context/AuthContext';
import { useSync } from '@/hooks/useSync';
import { getBookLookupMetaHash, matchesSyncedBook } from '@/integrations/learningbored/book';
import { getLearningBoredPrivateBetaPolicy } from '@/integrations/learningbored/private-beta-policy';
import { notePending, noteRevision } from '@/integrations/learningbored/private-note-sync';
import { usePrivateNoteDelivery } from '@/integrations/learningbored/usePrivateNoteDelivery';
import { removeBookNoteOverlays } from '@/app/reader/utils/annotatorUtil';
import { BookNote, FIXED_LAYOUT_FORMATS } from '@/types/book';
import { useBookDataStore } from '@/store/bookDataStore';
import { useReaderStore } from '@/store/readerStore';
import { SYNC_NOTES_INTERVAL_SEC } from '@/services/constants';
import { throttle } from '@/utils/throttle';
import { getXPointerFromCFI, getCFIFromXPointer, XCFI } from '@/utils/xcfi';
import { getIndexFromCfi } from '@/utils/cfi';

export const useNotesSync = (bookKey: string) => {
  const { user } = useAuth();
  const { syncedNotes, syncNotes, lastSyncedAtNotes, useSyncInited, noteUploadFailed } =
    useSync(bookKey);
  const { getConfig, setConfig, getBookData } = useBookDataStore();
  const { getView } = useReaderStore();

  const config = getConfig(bookKey);
  const privateNotes = getLearningBoredPrivateBetaPolicy().active;

  const populateXPointersForPush = async (notes: BookNote[]): Promise<BookNote[]> => {
    const bookData = getBookData(bookKey);
    const book = bookData?.book;
    if (!book || FIXED_LAYOUT_FORMATS.has(book.format)) return notes;

    const view = getView(bookKey);
    if (!view) return notes;

    const enriched: BookNote[] = [];
    for (const note of notes) {
      if (note.cfi && !note.xpointer0 && !(privateNotes && note.deletedAt)) {
        try {
          const contents = view.renderer.getContents();
          const primaryIndex = view.renderer.primaryIndex;
          const content = contents.find((x) => x.index === primaryIndex) ?? contents[0];
          if (content) {
            const xpResult = await getXPointerFromCFI(
              note.cfi,
              content.doc,
              content.index || 0,
              bookData.bookDoc ?? undefined,
            );
            enriched.push({
              ...note,
              xpointer0: xpResult.pos0 || xpResult.xpointer,
              xpointer1: xpResult.pos1,
              // Converting an existing position is not a new edit.
              updatedAt: privateNotes ? note.updatedAt : Date.now(),
            });
            continue;
          }
        } catch {
          // Conversion failed — push without xpointers
        }
      }
      enriched.push(note);
    }
    return enriched;
  };

  const convertXPointersOnPull = async (notes: BookNote[]): Promise<BookNote[]> => {
    const bookData = getBookData(bookKey);
    const book = bookData?.book;
    if (!book || FIXED_LAYOUT_FORMATS.has(book.format)) {
      return notes.filter((n) => n.cfi || (privateNotes && n.deletedAt));
    }

    const view = getView(bookKey);
    const converted: BookNote[] = [];
    for (const note of notes) {
      if (privateNotes && note.deletedAt) {
        converted.push(note);
      } else if (note.xpointer0 && !note.cfi) {
        try {
          let cfi: string | undefined;
          if (note.xpointer1) {
            const spineIndex = XCFI.extractSpineIndex(note.xpointer0);
            const doc = await bookData.bookDoc?.sections?.[spineIndex]?.createDocument();
            if (doc) {
              const converter = new XCFI(doc, spineIndex);
              cfi = converter.xPointerToCFI(note.xpointer0, note.xpointer1);
            }
          } else {
            const contents = view?.renderer.getContents() ?? [];
            const primaryIndex = view?.renderer.primaryIndex;
            const content = contents.find((x) => x.index === primaryIndex) ?? contents[0];
            cfi = await getCFIFromXPointer(
              note.xpointer0,
              content?.doc,
              content?.index,
              bookData.bookDoc ?? undefined,
            );
          }
          if (cfi) {
            let page = note.page;
            if (view) {
              try {
                const progress = await view.getCFIProgress(cfi);
                if (progress) {
                  page = progress.location.current + 1;
                }
              } catch {
                // Page resolution failed — keep original page
              }
            }
            converted.push({
              ...note,
              cfi,
              page,
              updatedAt: privateNotes ? note.updatedAt : Date.now(),
            });
          }
        } catch {
          // Conversion failed — discard note
        }
      } else if (note.cfi) {
        converted.push(note);
      }
      // Discard notes with neither cfi nor xpointer
    }
    return converted;
  };

  const getNewNotes = useCallback(() => {
    const config = getConfig(bookKey);
    const book = getBookData(bookKey)?.book;
    if (!config?.location || !book || !user) return {};

    const bookNotes = config.booknotes ?? [];
    // Editors can mutate a note in place during conversion or upload. Always
    // acknowledge the exact snapshot sent, never a later removal or edit.
    const newNotes = bookNotes
      .filter((note) =>
        privateNotes
          ? notePending(config, note)
          : !note.xpointer0 ||
            lastSyncedAtNotes < note.updatedAt ||
            lastSyncedAtNotes < (note.deletedAt ?? 0),
      )
      .map((note) => ({ ...note, bookHash: book.hash, metaHash: book.metaHash }));
    return {
      notes: newNotes,
      lastSyncedAt: lastSyncedAtNotes,
    };
  }, [user, bookKey, lastSyncedAtNotes, getConfig, getBookData, privateNotes]);

  usePrivateNoteDelivery(
    bookKey,
    privateNotes && config?.location && useSyncInited ? user?.id : undefined,
    config,
    noteUploadFailed,
    async (signal) => {
      const book = getBookData(bookKey)?.book;
      if (!book) return;
      const notes = await populateXPointersForPush(getNewNotes().notes ?? []);
      if (!signal.aborted)
        await syncNotes(notes, book.hash, getBookLookupMetaHash(book.metaHash), 'both');
    },
  );

  // eslint-disable-next-line react-hooks/exhaustive-deps
  const handleAutoSync = useCallback(
    throttle(
      () => {
        const book = getBookData(bookKey)?.book;
        if (!book) return;
        const metaHash = getBookLookupMetaHash(book.metaHash);
        const newNotes = getNewNotes();
        if (newNotes.notes?.length) {
          populateXPointersForPush(newNotes.notes).then((enriched) => {
            syncNotes(enriched, book.hash, metaHash, 'both');
          });
        } else {
          syncNotes(newNotes.notes, book.hash, metaHash, 'both');
        }
      },
      SYNC_NOTES_INTERVAL_SEC * 1000,
      { emitLast: false },
    ),
    [syncNotes],
  );

  useEffect(() => {
    if (privateNotes || !config?.location || !user) return;
    handleAutoSync();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [config?.booknotes, handleAutoSync]);

  useEffect(() => {
    const processNewNote = (note: BookNote, existingNote?: BookNote) => {
      if (existingNote) {
        if (privateNotes && existingNote.deletedAt && !note.deletedAt) return existingNote;
        if (
          existingNote.updatedAt < note.updatedAt ||
          (existingNote.deletedAt ?? 0) < (note.deletedAt ?? 0)
        ) {
          return { ...existingNote, ...note };
        } else {
          return { ...note, ...existingNote };
        }
      }
      return note;
    };
    const processSyncedNotes = async () => {
      if (!syncedNotes?.length || !config) return;
      const view = getView(bookKey);
      const book = getBookData(bookKey)?.book;
      if (!book) return;
      const newNotes = syncedNotes.filter((note) => matchesSyncedBook(note, book));
      if (!newNotes.length) return;
      // Convert xpointer-only notes (from KOReader) to CFI
      const convertedNotes = await convertXPointersOnPull(newNotes);
      const latest = getConfig(bookKey);
      if (!latest) return;
      const oldNotes = latest.booknotes ?? [];
      const receipts = { ...latest.privateNoteReceipts };
      const byId = new Map(oldNotes.map((note) => [note.id, note]));
      const merged = convertedNotes.map((incoming) => {
        const previous = byId.get(incoming.id);
        // A live remote revision cannot acknowledge or replace unsent work.
        // A remote deletion still retires that ID, even after a local edit.
        const pending = privateNotes && previous && notePending(latest, previous);
        const resolved =
          pending && !incoming.deletedAt ? previous : processNewNote(incoming, previous);
        if (privateNotes && (!pending || incoming.deletedAt)) {
          receipts[incoming.id] = noteRevision(resolved);
        }
        const note = privateNotes ? resolved : incoming;
        if (privateNotes && note.deletedAt && previous?.cfi && !previous.deletedAt) {
          removeBookNoteOverlays(view, previous);
        } else if (
          !note.deletedAt &&
          note.cfi &&
          getIndexFromCfi(note.cfi) === view?.renderer.primaryIndex
        ) {
          view?.addAnnotation(note);
        }
        return resolved;
      });
      const mergedNotes = [
        ...oldNotes.filter((oldNote) => !convertedNotes.some((n) => n.id === oldNote.id)),
        ...merged,
      ];
      setConfig(bookKey, {
        booknotes: mergedNotes,
        ...(privateNotes && { privateNoteReceipts: receipts }),
      });
    };
    processSyncedNotes();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [syncedNotes]);
};
