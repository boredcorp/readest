import { Book } from '@/types/book';
import { AppService } from '@/types/system';
import { useTransferStore, TransferItem } from '@/store/transferStore';
import { TranslationFunc } from '@/hooks/useTranslation';
import { ProgressPayload } from '@/utils/transfer';
import { eventDispatcher } from '@/utils/event';
import { autoUploadEnabled } from '@/integrations/learningbored/auto-upload';
import {
  allowCopy,
  copyAllowed,
  forgetQueuedCopy,
  queuedCopyRetry,
  restoreQueuedCopies,
  saveQueuedCopy,
  stopCopy,
  watchCopy,
} from '@/integrations/learningbored/transfer-cancellation';
import { DeletedReaderUpload } from '@/integrations/learningbored/upload-session-client';
import type { FileRecord } from '@/libs/storage';
import {
  deviceGeneration,
  trackDownload,
  writeDownload,
} from '@/integrations/learningbored/download-removal';
import { readerPermanentFileName } from '@/integrations/learningbored/permanent-storage-key';
import { removeInventoryFiles } from '@/integrations/learningbored/inventory-removal';
import {
  CloudCleanupPending,
  type CloudPart,
  isUnfinishedRemoval,
  reconcileDeletions,
} from '@/integrations/learningbored/cloud-deletion';
import {
  checkpointRemoval,
  inventoryJobs,
  lastRemoval,
  readRemoval,
  removalBook,
  reserveInventoryJob,
  reserveRemoval,
  restoreRemovals,
  runBookTransfer,
  settleRemoval,
} from '@/integrations/learningbored/removal-journal';
import {
  type TransferSession,
  canRetryInBulk,
  transferOwner,
  updateTransferSession,
} from '@/integrations/learningbored/transfer-account';

const TRANSFER_QUEUE_KEY = 'readest_transfer_queue';
const RETRY_DELAY_BASE_MS = 2000;

function retryDeadline(job: TransferItem) {
  return typeof job.retryAt === 'number' && Number.isSafeInteger(job.retryAt) ? job.retryAt : 0;
}

function queueKey() {
  const owner = transferOwner();
  // Never attribute the legacy unscoped queue to a private account.
  if (owner === undefined) return TRANSFER_QUEUE_KEY;
  return owner ? `${TRANSFER_QUEUE_KEY}:v2:${encodeURIComponent(owner)}` : null;
}

function canQueue(subject?: string) {
  const owner = transferOwner();
  return owner === undefined || (owner !== null && owner === subject);
}

function canCopy(book: Book, subject?: string) {
  if (!canQueue(subject)) return false;
  const owner = transferOwner();
  if (!owner) return true;
  try {
    if (readRemoval(owner, book.hash)) return false;
  } catch {
    return false;
  }
  return (
    !book.deletedAt &&
    !Object.values(useTransferStore.getState().transfers).some(
      (item) => item.bookHash === book.hash && isUnfinishedRemoval(item),
    )
  );
}

function staleCopy(owner: string, copy: TransferItem, removal: TransferItem | undefined) {
  return (
    !!removal ||
    lastRemoval(owner, copy.bookHash) !== copy.copyAfter ||
    (copy.type === 'download' && deviceGeneration(owner, copy.bookHash) !== copy.deviceGeneration)
  );
}

function withoutBackup(current: Book): Book {
  // The sync server keeps its own version on ties, including after clock skew.
  return {
    ...current,
    uploadedAt: null,
    updatedAt: Math.max(Date.now(), current.updatedAt + 1, (current.syncedAt ?? 0) + 1),
    syncedAt: null,
  };
}

interface PersistedQueueData {
  transfers: Record<string, TransferItem>;
  isQueuePaused: boolean;
}

type UpdateBook = (book: Book, resolve?: (current: Book) => Book | undefined) => Promise<void>;

class TransferManager {
  private static instance: TransferManager;
  private appService: AppService | null = null;
  private isProcessing = false;
  private queueTimer?: ReturnType<typeof setTimeout>;
  private queueRevision = 0;
  private abortControllers: Map<string, AbortController> = new Map();
  private isInitialized = false;
  private getLibrary: (() => Book[]) | null = null;
  private updateBook: UpdateBook | null = null;
  private queueRestoreFailed = false;
  private lastQueueSnapshot: string | null = null;
  private _: TranslationFunc | null = null;

  private constructor() {}

  static getInstance(): TransferManager {
    if (!TransferManager.instance) {
      TransferManager.instance = new TransferManager();
    }
    return TransferManager.instance;
  }

  async initialize(
    appService: AppService,
    getLibrary: () => Book[],
    updateBook: UpdateBook,
    translationFn: TranslationFunc,
  ): Promise<void> {
    if (this.isInitialized) return;

    this.appService = appService;
    this.getLibrary = getLibrary;
    this.updateBook = updateBook;
    this._ = translationFn;
    this.loadPersistedQueue();
    this.isInitialized = true;

    // Start processing queue
    this.processQueue();
  }

  isReady(): boolean {
    return this.isInitialized && this.appService !== null;
  }

  setSession(session: TransferSession | null): void {
    if (!updateTransferSession(session)) {
      if (this.isInitialized && transferOwner()) void this.processQueue();
      return;
    }
    if (typeof window !== 'undefined') window.removeEventListener('storage', this.onPauseChange);
    this.lastQueueSnapshot = null;
    this.queueRevision++;
    clearTimeout(this.queueTimer);
    this.isProcessing = false;
    for (const controller of this.abortControllers.values()) controller.abort();
    this.abortControllers.clear();
    useTransferStore.setState({
      transfers: {},
      isQueuePaused: false,
      activeCount: 0,
      isTransferQueueOpen: false,
    });
    if (!this.isInitialized) return;
    this.loadPersistedQueue();
    void this.processQueue();
  }

  queueAutoUpload(book: Book, subject: string, _: TranslationFunc): void {
    // The import may have started before another tab disabled automatic uploads.
    if (!autoUploadEnabled(true)) return;
    if (this.queueUpload(book, undefined, subject)) return;
    const owner = transferOwner();
    // A cached user can precede the verified session. Never carry the import
    // forward to whoever signs in next, or show the book title in a stale tab.
    if (owner === null || owner === subject) {
      eventDispatcher.dispatch('toast', {
        type: 'error',
        message: _(
          'This import is only on this device. Sign in to the same account and upload the book from your library.',
        ),
      });
    }
  }

  queueUpload(book: Book, priority: number = 10, subject?: string): string | null {
    if (!canCopy(book, subject)) return null;
    if (!this.isReady()) {
      console.warn('TransferManager not initialized');
      return null;
    }

    const store = useTransferStore.getState();

    // Check if already queued or in progress
    const existing = store.getTransferByBookHash(book.hash, 'upload');
    if (existing) {
      return existing.id;
    }

    const owner = transferOwner();
    const transferId = store.addTransfer(
      book.hash,
      book.title,
      'upload',
      priority,
      false,
      owner ? lastRemoval(owner, book.hash) : undefined,
    );
    return this.startCopy(transferId, owner);
  }

  queueDownload(book: Book, priority: number = 10, subject?: string): string | null {
    if (!canCopy(book, subject)) return null;
    if (!this.isReady()) {
      console.warn('TransferManager not initialized');
      return null;
    }

    const store = useTransferStore.getState();

    const owner = transferOwner();
    const generation = owner ? deviceGeneration(owner, book.hash) : undefined;
    const existing = store.getTransferByBookHash(book.hash, 'download');
    if (existing) {
      if (!owner || existing.deviceGeneration === generation) return existing.id;
      this.cancelTransfer(existing.id);
      store.removeTransfer(existing.id);
    }

    const transferId = store.addTransfer(
      book.hash,
      book.title,
      'download',
      priority,
      false,
      owner ? lastRemoval(owner, book.hash) : undefined,
      generation,
    );
    return this.startCopy(transferId, owner);
  }

  private startCopy(transferId: string, owner: string | null | undefined) {
    if (owner === null || (owner && !this.saveCopy(owner, transferId))) {
      useTransferStore.getState().removeTransfer(transferId);
      return null;
    }
    if (!owner) this.persistQueue();
    this.processQueue();
    return transferId;
  }

  private saveCopy(owner: string, id: string, allowNewAttempt = true) {
    const current = useTransferStore.getState().transfers[id];
    if (!current || owner !== transferOwner()) return false;
    const allowed = copyAllowed(owner, current);
    if (!allowed && !allowNewAttempt) return false;
    if (allowed || allowCopy(owner, id)) {
      const copy = useTransferStore.getState().transfers[id]!;
      if (saveQueuedCopy(owner, copy) && this.persistQueue()) return true;
      stopCopy(owner, copy);
    }
    eventDispatcher.dispatch('toast', {
      type: 'error',
      message: this._!('Could not save this transfer. Check device storage and try again.'),
    });
    return false;
  }

  async queueFileRemovals(files: FileRecord[], owner: string): Promise<void> {
    if (!this.isReady() || !owner || owner !== transferOwner())
      throw new Error('Cannot queue removal');
    const jobs = inventoryJobs(owner, files);
    try {
      for (const job of jobs) {
        reserveInventoryJob(owner, job);
        const { transfers } = useTransferStore.getState();
        useTransferStore.setState({ transfers: { ...transfers, [job.id]: job } });
        this.cancelCopies(job.bookHash, false);
      }
    } finally {
      // Earlier reservations remain actionable even if the device fills up mid-selection.
      this.persistQueue();
      void this.processQueue();
    }
  }

  queueDelete(
    book: Book,
    priority: number = 10,
    isBackground: boolean = false,
    subject?: string,
  ): string | null {
    if (!canQueue(subject)) return null;
    if (!this.isReady()) {
      console.warn('TransferManager not initialized');
      return null;
    }

    const store = useTransferStore.getState();

    if (transferOwner()) {
      let job: TransferItem | undefined;
      try {
        job = this.prepareRemoval(
          book,
          subject,
          book.deletedAt ? 'both' : 'cloud',
          priority,
          isBackground,
        );
      } catch {
        return null;
      }
      if (!job) return null;
      const { transfers } = useTransferStore.getState();
      const previous = transfers[job.id];
      if (previous?.status === 'in_progress' || previous?.status === 'pending') return job.id;
      useTransferStore.setState({ transfers: { ...transfers, [job.id]: job } });
      this.reconcileQueue(false);
      this.retryTransfer(job.id);
      return job.id;
    }
    const existing = store.getTransferByBookHash(book.hash, 'delete');
    if (existing) return existing.id;
    const transferId = store.addTransfer(book.hash, book.title, 'delete', priority, isBackground);
    this.persistQueue();
    this.processQueue();
    return transferId;
  }

  // Stop conflicting copies before the first local write. The processing
  // batch waits for any in-flight operations before dispatching deletion.
  prepareRemoval(
    book: Book,
    subject?: string,
    scope: 'local' | 'cloud' | 'both' = 'cloud',
    priority = 1,
    background = false,
  ) {
    if (!canQueue(subject) || !this.isReady()) throw new Error('Cannot queue removal');
    const owner = transferOwner();
    const job =
      owner && scope !== 'local'
        ? reserveRemoval(owner, book, scope === 'both', priority, background)
        : undefined;
    this.cancelCopies(book.hash, scope === 'local');
    return job;
  }

  private cancelCopies(hash: string, localOnly: boolean) {
    const store = useTransferStore.getState();
    for (const copy of Object.values(store.transfers)) {
      if (copy.bookHash !== hash || copy.type === 'delete' || copy.status === 'completed') continue;
      if (localOnly && copy.type !== 'download') continue;
      if (copy.status === 'pending' || copy.status === 'in_progress') this.cancelTransfer(copy.id);
      // A device-only removal has no later cloud job to discard old retries.
      if (localOnly) store.removeTransfer(copy.id);
    }
    if (localOnly) this.persistQueue();
  }

  queueBatchUploads(books: Book[], priority: number = 10, subject?: string): string[] {
    return books
      .map((book) => this.queueUpload(book, priority, subject))
      .filter((id): id is string => id !== null);
  }

  cancelTransfer(transferId: string): void {
    const transfer = useTransferStore.getState().transfers[transferId];
    if (!transfer || isUnfinishedRemoval(transfer)) return;
    const owner = transferOwner();
    if (owner === null || (owner && !stopCopy(owner, transfer))) {
      eventDispatcher.dispatch('toast', {
        type: 'error',
        message: this._!('Could not confirm cancellation in other tabs. Check the transfer queue.'),
      });
    }
    this.stopTransfer(transferId);
    this.persistQueue();
  }

  private stopTransfer(transferId: string): void {
    const controller = this.abortControllers.get(transferId);
    if (controller) {
      controller.abort();
      this.abortControllers.delete(transferId);
    }

    useTransferStore.getState().setTransferStatus(transferId, 'cancelled');
  }

  retryTransfer(transferId: string): void {
    const store = useTransferStore.getState();
    const owner = transferOwner();
    const transfer = store.transfers[transferId];
    if (!transfer || owner === null) return;
    store.retryTransfer(transferId);
    if (owner && transfer.type !== 'delete') {
      if (!this.saveCopy(owner, transferId)) {
        store.setTransferStatus(transferId, 'cancelled');
        return;
      }
    } else this.persistQueue();
    this.processQueue();
  }

  retryAllFailed(): void {
    const store = useTransferStore.getState();
    const failed = store.getFailedTransfers().filter(canRetryInBulk);
    const owner = transferOwner();
    if (owner === null) return;
    failed.forEach((transfer) => {
      store.retryTransfer(transfer.id);
      // A stale tab's bulk retry cannot grant a new permission after cancellation.
      if (owner && transfer.type !== 'delete' && !this.saveCopy(owner, transfer.id, false))
        store.setTransferStatus(transfer.id, 'cancelled');
    });
    this.persistQueue();
    this.processQueue();
  }

  private readonly onPauseChange = ({ key }: StorageEvent) => {
    if (!transferOwner() || key !== queueKey() + ':paused') return;
    if (!this.queuePaused()) void this.processQueue();
  };

  private queuePaused(): boolean {
    const store = useTransferStore.getState();
    if (!transferOwner()) return store.isQueuePaused;
    // Another tab can pause while we wait for the book lock. Storage events
    // update idle controls, but dispatch must verify the latest choice itself.
    let paused = true;
    try {
      const value = localStorage.getItem(queueKey() + ':paused');
      paused = value === null ? store.isQueuePaused : value !== 'false';
    } catch {
      // Hold pending work until the account can confirm resume.
    }
    if (paused !== store.isQueuePaused) useTransferStore.setState({ isQueuePaused: paused });
    return paused;
  }

  pauseQueue(): void {
    const owner = transferOwner();
    if (owner) localStorage.setItem(queueKey() + ':paused', 'true');
    useTransferStore.getState().pauseQueue();
    // A private pause has its own key. Do not overwrite another tab's jobs.
    if (owner === undefined) this.persistQueue();
  }

  resumeQueue(): void {
    const owner = transferOwner();
    if (owner) localStorage.setItem(queueKey() + ':paused', 'false');
    useTransferStore.getState().resumeQueue();
    this.processQueue();
    // Keep history cleared while paused, unless another tab changed the queue.
    this.persistQueue({ onlyIfUnchanged: !!owner });
  }

  private async processQueue(): Promise<void> {
    const store = useTransferStore.getState();
    if (this.isProcessing || this.queuePaused() || !store.getPendingTransfers().length) return;

    const revision = this.queueRevision;
    clearTimeout(this.queueTimer);
    this.isProcessing = true;

    try {
      await this._processQueueInternal();
    } finally {
      if (revision === this.queueRevision) {
        this.isProcessing = false;
        // Restored jobs need a wakeup too. A new job or a peer's resume
        // may wake us sooner, but cannot make a delayed transfer eligible.
        const pending = store.getPendingTransfers();
        if (pending.length && !this.queuePaused() && transferOwner() !== null) {
          const next = pending.reduce((at, job) => Math.min(at, retryDeadline(job)), Infinity);
          const delay = next - Date.now();
          this.queueTimer = setTimeout(
            () => this.processQueue(),
            delay > 0 ? Math.min(delay, 2_147_483_647) : 100,
          );
        }
      }
    }
  }

  private reconcileQueue(discardCopies: boolean) {
    const previous = useTransferStore.getState().transfers;
    const transfers = reconcileDeletions(previous, discardCopies);
    if (!transfers) return;
    const owner = transferOwner();
    if (owner && discardCopies) {
      for (const copy of Object.values(previous)) {
        if (!transfers[copy.id]) stopCopy(owner, copy);
      }
    }
    useTransferStore.setState({ transfers });
  }

  private async _processQueueInternal(): Promise<void> {
    const store = useTransferStore.getState();

    const owner = transferOwner();
    if (owner === null) return;

    // Also reconcile older persisted queues with both actions still pending.
    if (owner) this.reconcileQueue(true);
    const now = Date.now();
    const pending = store.getPendingTransfers().filter((job) => retryDeadline(job) <= now);
    const activeCount = store.getActiveTransfers().length;
    const maxConcurrent = store.maxConcurrent;

    const availableSlots = maxConcurrent - activeCount;
    if (availableSlots <= 0 || pending.length === 0) return;

    // Sort by priority (lower = higher priority) then by createdAt
    const sortedPending = [...pending].sort((a, b) => {
      if (a.priority !== b.priority) return a.priority - b.priority;
      return a.createdAt - b.createdAt;
    });

    const toProcess = sortedPending.slice(0, availableSlots);

    await Promise.all(
      toProcess.map((transfer) => {
        if (!owner) return this.executeTransfer(transfer, owner);
        return runBookTransfer(owner, transfer.bookHash, async () => {
          const current = useTransferStore.getState().transfers[transfer.id];
          if (
            owner !== transferOwner() ||
            this.queuePaused() ||
            current?.status !== 'pending' ||
            current.copyAttempt !== transfer.copyAttempt
          )
            return;
          let job: TransferItem | undefined;
          let retry: Pick<TransferItem, 'retryAt' | 'retryCount'> | undefined;
          let stale = false;
          try {
            job = readRemoval(owner, transfer.bookHash);
            if (transfer.type !== 'delete') stale = staleCopy(owner, transfer, job);
            retry = transfer.type === 'delete' ? job : queuedCopyRetry(owner, current);
          } catch {
            store.setTransferStatus(
              transfer.id,
              'failed',
              this._!('Could not read transfer record.'),
            );
            this.persistQueue();
            return;
          }
          if (transfer.type === 'delete' ? job?.id !== transfer.id : stale) {
            if (stale) stopCopy(owner, transfer);
            store.removeTransfer(transfer.id);
            this.persistQueue();
            return;
          }
          if (!copyAllowed(owner, transfer)) {
            this.stopTransfer(transfer.id);
            this.persistQueue();
            return;
          }
          if (
            retry?.retryAt &&
            (retry.retryAt > Date.now() || retry.retryCount > current.retryCount)
          ) {
            const { transfers } = useTransferStore.getState();
            useTransferStore.setState({
              transfers: {
                ...transfers,
                [current.id]: { ...current, retryAt: retry.retryAt, retryCount: retry.retryCount },
              },
            });
            if (retry.retryAt > Date.now()) return;
          }
          await this.executeTransfer(job ?? transfer, owner);
        });
      }),
    );
  }

  private saveRemaining(id: string, remaining: CloudPart[]) {
    const { transfers } = useTransferStore.getState();
    const current = transfers[id];
    if (!current) return;
    useTransferStore.setState({ transfers: { ...transfers, [id]: { ...current, remaining } } });
    const owner = transferOwner();
    if (owner) checkpointRemoval(owner, { ...current, remaining });
    this.persistQueue();
  }

  private async deleteInventory(transfer: TransferItem, owner: string, stopped: () => boolean) {
    let inventory = transfer.inventory!;
    try {
      if (!inventory.keys.length) return;
      await removeInventoryFiles(owner, inventory.keys, (key, stillBackedUp) => {
        if (stopped()) return;
        inventory = {
          keys: inventory.keys.filter((k) => k !== key),
          bookRemoved:
            inventory.bookRemoved ||
            (!stillBackedUp && readerPermanentFileName(owner, key)?.toLowerCase() !== 'cover.png'),
        };
        const { transfers } = useTransferStore.getState();
        const job = { ...transfers[transfer.id]!, inventory };
        checkpointRemoval(owner, job);
        useTransferStore.setState({ transfers: { ...transfers, [job.id]: job } });
      });
    } finally {
      // A confirmed book receipt is independent of a cover still awaiting cleanup.
      if (inventory.bookRemoved && !stopped()) {
        const source = this.getLibrary!().find((b) => b.hash === transfer.bookHash);
        if (source?.uploadedAt)
          await this.updateBook!(withoutBackup(source), (current) =>
            stopped() ? undefined : withoutBackup(current),
          );
      }
    }
  }

  private async executeTransfer(transfer: TransferItem, owner?: string): Promise<void> {
    if (!this.appService || !this.getLibrary || !this.updateBook) {
      console.error('TransferManager not properly initialized');
      return;
    }

    if (owner !== transferOwner()) return;
    const _ = this._!;
    const store = useTransferStore.getState();
    const abortController = new AbortController();
    this.abortControllers.set(transfer.id, abortController);
    const signal = owner ? abortController.signal : undefined;
    const stop = () => {
      if (this.abortControllers.get(transfer.id) === abortController)
        this.stopTransfer(transfer.id);
    };
    const stopped = () => {
      if (abortController.signal.aborted || owner !== transferOwner()) return true;
      if (!owner || copyAllowed(owner, transfer)) return false;
      stop();
      return true;
    };
    const unwatch = owner ? watchCopy(owner, transfer, stop) : undefined;

    store.setTransferStatus(transfer.id, 'in_progress');
    store.setActiveCount(store.getActiveTransfers().length + 1);

    const progressHandler = (progress: ProgressPayload) => {
      if (stopped()) return;

      const percentage = progress.total > 0 ? (progress.progress / progress.total) * 100 : 0;

      useTransferStore
        .getState()
        .updateTransferProgress(
          transfer.id,
          percentage,
          progress.progress,
          progress.total,
          progress.transferSpeed,
        );
    };

    try {
      const library = this.getLibrary();
      const source = library.find((b) => b.hash === transfer.bookHash);
      // Cloud services update timestamps. Keep them private to this operation
      // until the initiating account is still current at completion.
      const book =
        owner && transfer.type === 'delete'
          ? removalBook(transfer, source)
          : owner && source
            ? { ...source }
            : source;

      if (owner && transfer.type === 'delete' && transfer.inventory) {
        await this.deleteInventory(transfer, owner, stopped);
        if (stopped()) return;
        settleRemoval(owner, transfer, false);
        store.setTransferStatus(transfer.id, 'completed');
        return;
      }
      if (!book) {
        throw new Error(_('Book not found in library'));
      }

      if (stopped()) return;
      if (owner && transfer.type !== 'delete' && book.deletedAt) {
        store.removeTransfer(transfer.id);
        return;
      }
      if (transfer.type === 'upload') {
        if (owner && !this.persistQueue()) throw new Error('Could not save cloud cleanup state');
        await this.appService.uploadBook(book, progressHandler, signal);
        book.uploadedAt = Date.now();
      } else if (transfer.type === 'download') {
        await this.appService.downloadBook(book, false, false, progressHandler, signal);
        book.downloadedAt = Date.now();
      } else if (owner && transfer.type === 'delete') {
        // Only a receipt can settle an object. Inventory changes and partial
        // uploads can leave a cover behind with no book upload timestamp.
        let remaining: CloudPart[] = transfer.remaining ?? ['book', 'cover'];
        // Repeat the local removal after any in-flight download has settled.
        await this.appService.deleteBook(book, book.deletedAt ? 'both' : 'cloud', {
          remaining,
          onConfirmed: (part) => {
            if (stopped()) return;
            remaining = remaining.filter((p) => p !== part);
            this.saveRemaining(transfer.id, remaining);
          },
        });
      } else if (transfer.type === 'delete') {
        await this.appService.deleteBook(book, 'cloud');
      }

      if (stopped()) return;
      if (owner) {
        // Only merge the fields confirmed by this operation. Device removal
        // can win during either the network request or the asynchronous save.
        const resolve = (current: Book) => {
          if (stopped()) return;
          if (transfer.type === 'delete') {
            return book.deletedAt
              ? {
                  ...current,
                  uploadedAt: null,
                  downloadedAt: null,
                  coverDownloadedAt: null,
                  deletedAt: current.deletedAt || book.deletedAt,
                  syncedAt: null,
                }
              : withoutBackup(current);
          }
          if (current.deletedAt || readRemoval(owner, current.hash)) return;
          if (transfer.type === 'upload') {
            return {
              ...current,
              uploadedAt: book.uploadedAt,
              updatedAt: Math.max(book.updatedAt, current.updatedAt),
            };
          }
          return {
            ...current,
            downloadedAt: book.downloadedAt,
            coverDownloadedAt: book.coverDownloadedAt,
          };
        };
        const latest = this.getLibrary().find((entry) => entry.hash === book.hash);
        const update = latest && resolve(latest);
        if (update && transfer.type === 'download') {
          const download = trackDownload(update, owner, signal, 'cloud');
          try {
            if (deviceGeneration(owner, update.hash) !== transfer.deviceGeneration) {
              store.removeTransfer(transfer.id);
              return;
            }
            await writeDownload(download, () => this.updateBook!(update, resolve));
          } finally {
            download?.finish();
          }
        } else if (update) await this.updateBook(update, resolve);
        else if (transfer.type !== 'delete') {
          store.removeTransfer(transfer.id);
          return;
        }
      } else {
        await this.updateBook(book);
      }
      if (stopped()) return;
      if (owner && transfer.type === 'delete') {
        const pending = settleRemoval(owner, transfer, !!book.deletedAt);
        if (pending) {
          const { transfers } = useTransferStore.getState();
          useTransferStore.setState({ transfers: { ...transfers, [pending.id]: pending } });
          return;
        }
      }
      useTransferStore.getState().setTransferStatus(transfer.id, 'completed');
      if (owner) stopCopy(owner, transfer);

      const successMessages = {
        upload: _('Book uploaded: {{title}}', { title: transfer.bookTitle }),
        download: _('Book downloaded: {{title}}', { title: transfer.bookTitle }),
        delete: _('Deleted cloud backup of the book: {{title}}', { title: transfer.bookTitle }),
      };

      if (!transfer.isBackground) {
        eventDispatcher.dispatch('toast', {
          type: 'info',
          timeout: 2000,
          message: successMessages[transfer.type],
        });
      }
    } catch (error) {
      if (stopped()) {
        // Already cancelled, don't update status
        return;
      }

      const errorMessage = error instanceof Error ? error.message : _('Unknown error');
      const currentStore = useTransferStore.getState();
      const currentTransfer = currentStore.transfers[transfer.id];

      if (owner && transfer.type === 'upload' && error instanceof DeletedReaderUpload) {
        // The server retired this upload ID. Withdraw the shared attempt while we
        // still hold the book lock so a waiting tab cannot start a new upload.
        const stoppedCopy = stopCopy(owner, transfer);
        const message = stoppedCopy
          ? _('This upload was deleted. Choose Upload again to create a new copy.')
          : _('Could not confirm cancellation in other tabs. Check the transfer queue.');
        currentStore.setTransferStatus(transfer.id, 'cancelled', message);
        eventDispatcher.dispatch('toast', { type: stoppedCopy ? 'info' : 'error', message });
        return;
      }

      if (owner && error instanceof CloudCleanupPending) {
        const message = _('Cloud cleanup is pending. Retry in the transfer queue to check again.');
        currentStore.setTransferStatus(transfer.id, 'cleanup_pending', message);
        eventDispatcher.dispatch('toast', { type: 'info', message });
        return;
      }

      if (
        currentTransfer &&
        currentTransfer.retryCount < currentTransfer.maxRetries &&
        !(error instanceof DeletedReaderUpload)
      ) {
        // Schedule retry with exponential backoff
        const delay = RETRY_DELAY_BASE_MS * Math.pow(2, currentTransfer.retryCount);
        currentStore.incrementRetryCount(transfer.id, Date.now() + delay);
        currentStore.setTransferStatus(
          transfer.id,
          'pending',
          `Retry ${currentTransfer.retryCount + 1}/${currentTransfer.maxRetries}`,
        );
      } else {
        if (errorMessage.includes('Not authenticated')) {
          eventDispatcher.dispatch('toast', {
            type: 'error',
            message: _('Please log in to continue'),
          });
        } else if (errorMessage.includes('Insufficient storage quota')) {
          eventDispatcher.dispatch('toast', {
            type: 'error',
            message: _('Insufficient storage quota'),
          });
        } else {
          const errorMessages = {
            upload: _('Failed to upload book: {{title}}', { title: transfer.bookTitle }),
            download: _('Failed to download book: {{title}}', { title: transfer.bookTitle }),
            delete: _('Failed to delete cloud backup of the book: {{title}}', {
              title: transfer.bookTitle,
            }),
          };

          eventDispatcher.dispatch('toast', {
            type: 'error',
            message: errorMessages[transfer.type],
          });
        }

        useTransferStore.getState().setTransferStatus(transfer.id, 'failed', errorMessage);
      }
    } finally {
      unwatch?.();
      if (this.abortControllers.get(transfer.id) === abortController)
        this.abortControllers.delete(transfer.id);

      const currentStore = useTransferStore.getState();
      // Another tab can refresh the mirror before Supabase delivers its event.
      // Release the slot and leave the job in this owner's queue. A real switch
      // aborts it and replaces the entire queue instead.
      if (
        !abortController.signal.aborted &&
        owner &&
        owner !== transferOwner() &&
        currentStore.transfers[transfer.id]?.status === 'in_progress'
      ) {
        currentStore.setTransferStatus(transfer.id, 'pending');
      }
      currentStore.setActiveCount(Math.max(0, currentStore.getActiveTransfers().length));
      const job = useTransferStore.getState().transfers[transfer.id];
      if (owner && owner === transferOwner() && transfer.type !== 'delete') {
        if (!job) stopCopy(owner, transfer);
        else if (job.status === 'pending' && job.retryAt) saveQueuedCopy(owner, job);
        else if (job.status === 'failed' || job.status === 'cleanup_pending')
          forgetQueuedCopy(owner, transfer);
      }
      if (
        owner &&
        owner === transferOwner() &&
        job?.type === 'delete' &&
        job.status !== 'completed'
      ) {
        try {
          checkpointRemoval(owner, job);
        } catch {
          // The original reservation remains recoverable if a progress write fails.
          console.error('Failed to save cloud removal progress');
        }
      }
      this.persistQueue();
    }
  }

  private loadPersistedQueue(): void {
    this.queueRestoreFailed = false;
    try {
      if (typeof localStorage === 'undefined') return;

      const key = queueKey();
      if (!key) return;
      const stored = localStorage.getItem(key);
      this.lastQueueSnapshot = stored;
      let data: PersistedQueueData = { transfers: {}, isQueuePaused: false };
      if (stored) {
        try {
          const parsed = JSON.parse(stored);
          if (parsed?.transfers && typeof parsed.transfers === 'object') data = parsed;
        } catch {
          console.error('Could not restore transfer history');
        }
      }
      const store = useTransferStore.getState();
      const owner = transferOwner();
      if (owner) {
        restoreQueuedCopies(owner, data.transfers);
        if (restoreRemovals(owner, data.transfers)) {
          eventDispatcher.dispatch('toast', {
            type: 'error',
            message: this._!('Some cloud cleanup records are damaged. Contact support.'),
          });
        }
        // A pre-upgrade or stale snapshot cannot grant permission. Keep
        // removal conflicts for normal reconciliation under the book lock.
        for (const copy of Object.values(data.transfers)) {
          if (copy.type === 'delete' || copy.status === 'completed' || copy.status === 'cancelled')
            continue;
          if (
            !copyAllowed(owner, copy) &&
            !staleCopy(owner, copy, readRemoval(owner, copy.bookHash))
          )
            copy.status = 'cancelled';
        }
        if (typeof window !== 'undefined') window.addEventListener('storage', this.onPauseChange);
      }

      // Restore all transfers using the store's restore method
      // This preserves the original IDs and handles in_progress -> pending conversion
      store.restoreTransfers(data.transfers, data.isQueuePaused);
    } catch {
      // Do not replace a legacy queue if there wasn't room to migrate it.
      this.queueRestoreFailed = true;
      console.error('Failed to load transfer queue.');
    }
  }

  private persistQueue({ onlyIfUnchanged = false } = {}): boolean {
    try {
      if (this.queueRestoreFailed || typeof localStorage === 'undefined') return false;

      const store = useTransferStore.getState();

      // Persist all transfers including completed (for history)
      const data: PersistedQueueData = {
        transfers: transferOwner()
          ? Object.fromEntries(
              Object.entries(store.transfers).filter(([, job]) => !isUnfinishedRemoval(job)),
            )
          : store.transfers,
        isQueuePaused: store.isQueuePaused,
      };

      const key = queueKey();
      if (!key) return false;
      if (onlyIfUnchanged && localStorage.getItem(key) !== this.lastQueueSnapshot) return false;
      const snapshot = JSON.stringify(data);
      localStorage.setItem(key, snapshot);
      this.lastQueueSnapshot = snapshot;
      return true;
    } catch {
      console.error('Failed to persist transfer queue.');
      return false;
    }
  }
}

export const transferManager = TransferManager.getInstance();
