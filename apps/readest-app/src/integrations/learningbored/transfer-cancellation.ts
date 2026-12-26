import { useTransferStore, type TransferItem } from '@/store/transferStore';

// A peer can replace the entire queue with an older snapshot. Keep permission
// for each private copy attempt separate. Cancelling only removes a key, so it
// still works when storage is full. Individual Retry creates a different key.
function key(owner: string, attempt: string) {
  return 'learningbored:copy:v1:' + encodeURIComponent(owner) + ':' + attempt;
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
