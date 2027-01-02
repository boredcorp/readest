import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import BookItem from '@/app/library/components/BookItem';
import { saveSysSettings } from '@/helpers/settings';
import { observeAutoUploadChoice } from '@/integrations/learningbored/auto-upload';
import {
  publishImportBatch,
  queueIndexedImports,
} from '@/integrations/learningbored/import-uploads';
import { eventDispatcher } from '@/utils/event';
import { loadSettings, saveSettings } from '@/services/settingsService';
import { transferManager } from '@/services/transferManager';
import { useSettingsStore } from '@/store/settingsStore';
import { useLibraryStore } from '@/store/libraryStore';
import type { EnvConfigType } from '@/services/environment';
import type { Book } from '@/types/book';
import type { FileSystem } from '@/types/system';

vi.mock('@/store/bookDataStore', () => ({}));
vi.mock('@/store/readerStore', () => ({}));
vi.mock('@/utils/style', () => ({}));
vi.mock('@/utils/access', () => ({}));
vi.mock('@/utils/nav', () => ({}));
vi.mock('@/context/EnvContext', () => ({ useEnv: () => ({ appService: {} }) }));
vi.mock('@/context/AuthContext', () => ({ useAuth: () => ({ user: { id: 'learner' } }) }));
vi.mock('next/navigation', () => ({ useRouter: () => ({}) }));
vi.mock('@/hooks/useTranslation', () => ({ useTranslation: () => (key: string) => key }));
vi.mock('@/hooks/useResponsiveSize', () => ({ useResponsiveSize: () => 15 }));
vi.mock('@/components/BookCover', () => ({ default: () => null }));
vi.mock('@/app/library/components/ReadingProgress', () => ({ default: () => null }));
vi.mock('@/i18n/i18n', () => ({ default: {} }));
vi.mock('@/utils/time', () => ({ initDayjs: vi.fn() }));

const disk = new Map<string, string>();
const fs = {
  getPrefix: async () => 'Books',
  readFile: async (name: string) => disk.get(name),
  writeFile: async (name: string, _base: string, value: string) => disk.set(name, value),
} as unknown as FileSystem;
const context = { fs, isMobile: false, isAppDataSandbox: false, isEink: false };
const env = {
  getAppService: async () => ({ saveSettings: saveSettings.bind(null, fs) }),
} as unknown as EnvConfigType;
const book: Book = {
  hash: 'sample',
  title: 'The Olive Grove',
  author: 'A. Writer',
  format: 'EPUB',
  createdAt: 1,
  updatedAt: 1,
};

describe('private whole-book upload choice', () => {
  beforeEach(async () => {
    vi.stubEnv('NEXT_PUBLIC_LEARNINGBORED_DEPLOYMENT_PROFILE', 'private_beta');
    localStorage.clear();
    disk.clear();
    useSettingsStore.getState().setSettings(await loadSettings(context));
  });

  afterEach(() => {
    cleanup();
    useLibraryStore.getState().setLibrary([]);
    vi.restoreAllMocks();
    vi.unstubAllEnvs();
    localStorage.clear();
  });

  it('indexes slow and later batches before an immediate upload receipt can arrive', async () => {
    const first = { ...book };
    const slow = { ...book, hash: 'slow' };
    const later = { ...book, hash: 'later' };
    const pending = Promise.withResolvers<Book>();
    const receipts: Promise<void>[] = [];
    const saved = vi.fn();
    const config = {
      getAppService: async () => ({ saveLibraryBooks: saved }),
    } as unknown as EnvConfigType;
    const enqueue = vi.fn((row: Book) => {
      const store = useLibraryStore.getState();
      expect(store.getBookByHash(row.hash)).toBe(row);
      receipts.push(store.updateBook(config, row, (current) => ({ ...current, uploadedAt: 123 })));
    });
    const batch = publishImportBatch(
      config,
      [Promise.resolve(first), pending.promise, Promise.resolve(null)],
      enqueue,
    );
    await Promise.resolve();
    expect(enqueue).not.toHaveBeenCalled();
    pending.resolve(slow);
    await batch;
    await Promise.all(receipts);
    await publishImportBatch(config, [Promise.resolve(later)], enqueue);
    await Promise.all(receipts);
    expect(enqueue).toHaveBeenCalledTimes(3);
    expect(saved).toHaveBeenLastCalledWith(
      [first, slow, later].map((row) => ({ ...row, uploadedAt: 123 })),
    );
  });

  it('checks the live row before a delayed open-with upload', () => {
    const enqueue = vi.fn();
    for (const rows of [
      [],
      [{ ...book, deletedAt: 3 }],
      [{ ...book, uploadedAt: 4 }],
      [{ ...book, createdAt: 5 }],
    ]) {
      useLibraryStore.getState().setLibrary(rows);
      queueIndexedImports([book], enqueue);
    }
    expect(enqueue).not.toHaveBeenCalled();
    const live = { ...book, updatedAt: 7 };
    useLibraryStore.getState().setLibrary([live]);
    queueIndexedImports([book], enqueue);
    expect(enqueue).toHaveBeenCalledExactlyOnceWith(live);
  });

  it('keeps an explicit opt-out through an older tab saving a library sync and a reload', async () => {
    const older = await loadSettings(context);
    expect(older.autoUpload).toBe(true);
    await saveSysSettings(env, 'autoUpload', false);
    await saveSettings(fs, { ...older, lastSyncedAtBooks: 123 });
    const reloaded = await loadSettings(context);
    expect(reloaded.autoUpload).toBe(false);
    expect(reloaded.lastSyncedAtBooks).toBe(123);
    useSettingsStore.getState().setSettings(older);
    expect(useSettingsStore.getState().settings.autoUpload).toBe(false);
    await saveSysSettings(env, 'autoUpload', true);
    await saveSettings(fs, reloaded);
    expect((await loadSettings(context)).autoUpload).toBe(true);
  });

  it('checks the choice when a delayed automatic upload reaches the queue', async () => {
    const enqueue = vi.spyOn(transferManager, 'queueUpload').mockReturnValue('queued');
    await saveSysSettings(env, 'autoUpload', false);
    transferManager.queueAutoUpload(book, 'learner', (key) => key);
    expect(enqueue).not.toHaveBeenCalled();
    await saveSysSettings(env, 'autoUpload', true);
    transferManager.queueAutoUpload(book, 'learner', (key) => key);
    expect(enqueue).toHaveBeenCalledOnce();
  });

  it('does not queue an automatic upload with an unreadable or damaged preference', () => {
    const enqueue = vi.spyOn(transferManager, 'queueUpload').mockReturnValue('queued');
    localStorage.setItem('learningbored.auto-upload.v1', 'invalid');
    transferManager.queueAutoUpload(book, 'learner', (key) => key);
    vi.spyOn(Storage.prototype, 'getItem').mockImplementation(() => {
      throw new Error('Storage blocked');
    });
    transferManager.queueAutoUpload(book, 'learner', (key) => key);
    expect(enqueue).not.toHaveBeenCalled();
  });

  it('rereads the latest cross-tab choice even for a stale notification', () => {
    const change = vi.fn();
    const stop = observeAutoUploadChoice(change);
    const key = 'learningbored.auto-upload.v1';
    try {
      localStorage.setItem(key, 'false');
      window.dispatchEvent(new StorageEvent('storage', { key, newValue: 'true' }));
      expect(change).toHaveBeenCalledExactlyOnceWith(false);
    } finally {
      stop?.();
    }
    window.dispatchEvent(new StorageEvent('storage', { key }));
    expect(change).toHaveBeenCalledOnce();
  });

  it('warns without claiming that a failed opt-out was saved', async () => {
    const send = vi.spyOn(eventDispatcher, 'dispatch').mockResolvedValue();
    vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => {
      throw new Error('Storage full');
    });
    await saveSysSettings(env, 'autoUpload', false);
    expect(useSettingsStore.getState().settings.autoUpload).toBe(true);
    expect(send).toHaveBeenCalledWith(
      'toast',
      expect.objectContaining({
        type: 'error',
        message: expect.stringMatching(/before importing/),
      }),
    );
  });

  it('leaves ordinary Readest settings and uploads independent of the pilot', async () => {
    vi.stubEnv('NEXT_PUBLIC_LEARNINGBORED_DEPLOYMENT_PROFILE', undefined);
    vi.stubEnv('NEXT_PUBLIC_LEARNINGBORED_ENABLED', undefined);
    localStorage.setItem('learningbored.auto-upload.v1', 'false');
    expect((await loadSettings(context)).autoUpload).toBe(true);
    const enqueue = vi.spyOn(transferManager, 'queueUpload').mockReturnValue('queued');
    transferManager.queueAutoUpload(book, 'learner', (key) => key);
    expect(enqueue).toHaveBeenCalledOnce();
    await saveSysSettings(env, 'autoUpload', false);
    await saveSysSettings(env, 'autoUpload', true);
    expect(localStorage.getItem('learningbored.auto-upload.v1')).toBe('false');
  });

  it.each(['grid', 'list'] as const)('shows a missing file instead of a dead %s upload', (mode) => {
    render(
      <BookItem
        book={{ ...book, uploadedAt: null }}
        mode={mode}
        coverFit='fit'
        isSelectMode={false}
        bookSelected={false}
        transferProgress={null}
        handleBookUpload={vi.fn()}
        handleBookDownload={vi.fn()}
        showBookDetailsModal={vi.fn()}
      />,
    );
    expect(screen.queryByRole('button', { name: /Upload Book/ })).toBeNull();
    expect(screen.getByText('Reimport file')).toBeTruthy();
  });

  it.each(['grid', 'list'] as const)(
    'shows deliberate manual upload outside %s selection only',
    async (mode) => {
      await saveSysSettings(env, 'autoUpload', false);
      const upload = vi.fn();
      const item = (selecting: boolean) => (
        <BookItem
          book={{ ...book, downloadedAt: 1 }}
          mode={mode}
          coverFit='fit'
          isSelectMode={selecting}
          bookSelected={false}
          transferProgress={null}
          handleBookUpload={upload}
          handleBookDownload={vi.fn()}
          showBookDetailsModal={vi.fn()}
        />
      );
      const view = render(item(false));
      const action = screen.getByRole('button', { name: 'Upload Book: The Olive Grove' });
      expect(action.querySelector('svg')).not.toBeNull();
      fireEvent.click(action);
      expect(upload).toHaveBeenCalledExactlyOnceWith({ ...book, downloadedAt: 1 });
      view.rerender(item(true));
      expect(screen.queryByRole('button', { name: /Upload Book/ })).toBeNull();
    },
  );
});
