import { useEffect, useEffectEvent, useMemo, useRef } from 'react';
import { useTranslation } from '@/hooks/useTranslation';
import { SYNC_NOTES_INTERVAL_SEC } from '@/services/constants';
import type { BookConfig } from '@/types/book';
import { eventDispatcher } from '@/utils/event';
import { notePending, noteRevision } from './private-note-sync';

// Keep the first pull immediate. A second edit during an upload or the cooldown
// gets a trailing flush. Pulling unrelated changes must not retry a failed push
// forever, and a sync cursor change must not reset the timer.
export function usePrivateNoteDelivery(
  bookKey: string,
  owner: string | undefined,
  config: BookConfig | null,
  uploadFailed: boolean,
  send: (signal: AbortSignal) => Promise<void>,
) {
  const deliver = useEffectEvent(send);
  const _ = useTranslation();
  const notify = useEffectEvent(() =>
    eventDispatcher.dispatch('toast', {
      message: _('Note changes could not sync. Choose Sync in the reader menu to try again.'),
      type: 'error',
    }),
  );
  useEffect(() => {
    if (owner && uploadFailed) void notify();
  }, [owner, uploadFailed]);
  const changed = useRef<((pending: Map<string, string>) => void) | null>(null);
  const pending = useMemo(() => {
    const revisions = new Map<string, string>();
    if (owner && config?.booknotes) {
      for (const note of config.booknotes) {
        if (notePending(config, note)) revisions.set(note.id, noteRevision(note));
      }
    }
    return revisions;
  }, [owner, config?.booknotes, config?.privateNoteReceipts]);

  useEffect(() => {
    if (!owner) return;
    const controller = new AbortController();
    let timer: ReturnType<typeof setTimeout> | undefined;
    let next = 0;
    let running = false;
    let queued = false;
    const flush = async () => {
      if (controller.signal.aborted) return;
      clearTimeout(timer);
      if (running) {
        queued = true;
        return;
      }
      running = true;
      next = Date.now() + SYNC_NOTES_INTERVAL_SEC * 1000;
      try {
        await deliver(controller.signal);
      } finally {
        running = false;
        if (queued && !controller.signal.aborted) {
          queued = false;
          schedule();
        }
      }
    };
    const schedule = () => {
      clearTimeout(timer);
      const delay = next - Date.now();
      if (delay > 0) timer = setTimeout(flush, delay);
      else void flush();
    };
    const manual = (event: CustomEvent) => (event.detail.bookKey === bookKey ? flush() : undefined);
    let previous = new Map<string, string>();
    changed.current = (revisions) => {
      // Pull once on open, even with no edits. A partial acknowledgement
      // clearing some pending revisions is not another edit.
      if (!next || [...revisions].some(([id, revision]) => previous.get(id) !== revision))
        schedule();
      previous = revisions;
    };
    eventDispatcher.on('sync-book-progress', manual);
    window.addEventListener('online', flush);
    return () => {
      controller.abort();
      clearTimeout(timer);
      changed.current = null;
      eventDispatcher.off('sync-book-progress', manual);
      window.removeEventListener('online', flush);
    };
  }, [bookKey, owner]);

  useEffect(() => {
    changed.current?.(pending);
  }, [bookKey, owner, pending]);
}
