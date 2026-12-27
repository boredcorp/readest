import { useTransferStore, type TransferItem } from '@/store/transferStore';

// A peer can replace the entire queue with an older snapshot. Keep permission
// for each private copy attempt separate. Cancelling only removes a key, so it
// still works when storage is full. Individual Retry creates a different key.
function key(owner: string, attempt: string) {
  return 'learningbored:copy:v1:' + encodeURIComponent(owner) + ':' + attempt;
}

// A queue snapshot is only this tab's view. Save each outstanding copy separately
// so another tab can enqueue unrelated work without losing this request. A job
// record on its own can never reinstate a withdrawn permission.
function jobKey(owner: string, attempt = '') {
  return 'learningbored:copy-job:v1:' + encodeURIComponent(owner) + ':' + attempt;
}

export function saveQueuedCopy(owner: string, transfer: TransferItem) {
  if (!transfer.copyAttempt || !copyAllowed(owner, transfer)) return false;
  try {
    localStorage.setItem(jobKey(owner, transfer.copyAttempt), JSON.stringify(transfer));
    return true;
  } catch {
    return false;
  }
}

// Read under the book lock. A peer can schedule a retry after this tab
// restored the same copy attempt but before it acquired the lock.
export function queuedCopyRetry(owner: string, transfer: TransferItem) {
  if (!transfer.copyAttempt) return;
  const raw = localStorage.getItem(jobKey(owner, transfer.copyAttempt));
  if (!raw) return;
  const job: TransferItem = JSON.parse(raw);
  if (
    job?.id === transfer.id &&
    job.copyAttempt === transfer.copyAttempt &&
    job.bookHash === transfer.bookHash &&
    job.type === transfer.type &&
    job.status === 'pending' &&
    Number.isSafeInteger(job.retryAt) &&
    Number.isSafeInteger(job.retryCount) &&
    job.retryCount >= transfer.retryCount
  )
    return { retryAt: job.retryAt, retryCount: job.retryCount };
  return undefined;
}

export function forgetQueuedCopy(owner: string, transfer: TransferItem) {
  if (!transfer.copyAttempt) return;
  try {
    localStorage.removeItem(jobKey(owner, transfer.copyAttempt));
  } catch {
    // Permission is checked separately, including on every restored copy.
  }
}

export function restoreQueuedCopies(owner: string, transfers: Record<string, TransferItem>) {
  const prefix = jobKey(owner);
  for (const name of Object.keys(localStorage)) {
    if (!name.startsWith(prefix)) continue;
    try {
      const job: TransferItem = JSON.parse(localStorage.getItem(name) ?? 'null');
      if (
        !job?.copyAttempt ||
        jobKey(owner, job.copyAttempt) !== name ||
        typeof job.id !== 'string' ||
        typeof job.bookHash !== 'string' ||
        typeof job.bookTitle !== 'string' ||
        (job.type !== 'upload' && job.type !== 'download') ||
        job.status !== 'pending' ||
        !copyAllowed(owner, job)
      )
        continue;
      const previous = transfers[job.id];
      // Retain progress for this attempt. Older entries without permission
      // still require an explicit Retry. A fresh Retry supersedes a stale ID.
      if (!previous || (previous.copyAttempt && !copyAllowed(owner, previous)))
        transfers[job.id] = job;
    } catch {
      // A damaged record must not prevent recovery of other jobs.
    }
  }
}

export function allowCopy(owner: string, id: string) {
  const { transfers } = useTransferStore.getState();
  const transfer = transfers[id];
  if (!transfer) return false;
  try {
    const copyAttempt = crypto.randomUUID();
    localStorage.setItem(key(owner, copyAttempt), id);
    useTransferStore.setState({
      transfers: { ...transfers, [id]: { ...transfer, copyAttempt } },
    });
    return true;
  } catch {
    return false;
  }
}

export function copyAllowed(owner: string, transfer: TransferItem) {
  if (transfer.type === 'delete') return true;
  try {
    return (
      !!transfer.copyAttempt &&
      localStorage.getItem(key(owner, transfer.copyAttempt)) === transfer.id
    );
  } catch {
    return false;
  }
}

export function stopCopy(owner: string, transfer: TransferItem) {
  if (!transfer.copyAttempt || transfer.type === 'delete') return true;
  try {
    localStorage.removeItem(key(owner, transfer.copyAttempt));
    forgetQueuedCopy(owner, transfer);
    return true;
  } catch {
    return false;
  }
}

export function watchCopy(owner: string, transfer: TransferItem, stop: () => void) {
  if (!transfer.copyAttempt || typeof window === 'undefined') return;
  const name = key(owner, transfer.copyAttempt);
  const changed = (event: StorageEvent) => {
    if ((event.key === name || event.key === null) && !copyAllowed(owner, transfer)) stop();
  };
  window.addEventListener('storage', changed);
  return () => window.removeEventListener('storage', changed);
}
