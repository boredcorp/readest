import { transferManager } from '@/services/transferManager';
import { useTransferStore } from '@/store/transferStore';
import type { Book } from '@/types/book';
import type { TranslationFunc } from '@/hooks/useTranslation';
import { eventDispatcher } from '@/utils/event';
import { checkpointRemoval } from './removal-journal';
import { transferLifetime, transferOwner } from './transfer-account';

export async function removeBothCopies(
  book: Book,
  subject: string | undefined,
  removeLocal: (current: () => boolean) => Promise<void>,
  _: TranslationFunc,
) {
  const lifetime = transferLifetime();
  const current = () => transferLifetime() === lifetime && transferOwner() === subject;
  const job = transferManager.prepareRemoval(book, subject, 'both');
  if (!subject || !job) throw new Error('Cannot reserve removal');

  // The reservation can resume on reload. Show it now, but keep the queue
  // from dispatching a second local delete while this device is saving.
  const { transfers } = useTransferStore.getState();
  if (transfers[job.id]?.status === 'in_progress') return true;
  useTransferStore.setState({
    transfers: { ...transfers, [job.id]: { ...job, status: 'in_progress', error: undefined } },
  });
  try {
    await removeLocal(current);
  } catch {
    if (!current()) return false;
    const message = _(
      'Removal saved. Device cleanup is unconfirmed. Retry in the transfer queue. Removal may resume on reload.',
    );
    useTransferStore.getState().setTransferStatus(job.id, 'cleanup_pending', message);
    try {
      checkpointRemoval(subject, { ...job, status: 'cleanup_pending', error: message });
    } catch {
      // Storage may be full. The original reservation is still durable.
    }
    eventDispatcher.dispatch('toast', { message, type: 'error' });
    return false;
  }
  if (!current()) return false;
  transferManager.retryTransfer(job.id);
  return true;
}
