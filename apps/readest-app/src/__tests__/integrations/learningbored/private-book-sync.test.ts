import { cleanup, renderHook, waitFor } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { useNotesSync } from '@/app/reader/hooks/useNotesSync';
import { useProgressSync } from '@/app/reader/hooks/useProgressSync';

const syncNotes = vi.fn();
const syncConfigs = vi.fn();
const setConfig = vi.fn();
const book = { hash: 'first', format: 'PDF', metaHash: undefined as string | undefined };

vi.mock('@/context/AuthContext', () => ({ useAuth: () => ({ user: { id: 'owner' } }) }));
vi.mock('@/hooks/useTranslation', () => ({ useTranslation: () => (key: string) => key }));
vi.mock('@/store/settingsStore', () => ({ useSettingsStore: () => ({ settings: {} }) }));
vi.mock('@/store/readerStore', () => ({
  useReaderStore: () => ({ getView: () => null, getProgress: () => ({}) }),
}));
vi.mock('@/store/bookDataStore', () => ({
  useBookDataStore: () => ({
    getBookData: () => ({ book }),
    getConfig: () => ({ location: 'local', updatedAt: 1 }),
    setConfig,
  }),
}));
vi.mock('@/hooks/useSync', () => ({
  useSync: () => ({
    syncNotes,
    syncConfigs,
    syncedNotes: [
      { bookHash: 'second', metaHash: book.metaHash, id: 'other', cfi: 'epubcfi(/6/2)' },
      { bookHash: 'first', metaHash: book.metaHash, id: 'mine', cfi: 'epubcfi(/6/4)' },
    ],
    syncedConfigs: [
      { bookHash: 'second', metaHash: book.metaHash, progress: [9, 10], updatedAt: 3 },
      { bookHash: 'first', metaHash: book.metaHash, progress: [1, 10], updatedAt: 2 },
    ],
  }),
}));

describe('private document sync', () => {
  afterEach(() => {
    cleanup();
    vi.clearAllMocks();
    vi.unstubAllEnvs();
  });

  it.each(['shared', undefined])(
    'limits notes and progress to the file hash (metadata: %s)',
    async (metaHash) => {
      vi.stubEnv('NEXT_PUBLIC_LEARNINGBORED_DEPLOYMENT_PROFILE', 'private_beta');
      book.metaHash = metaHash;
      renderHook(() => {
        useNotesSync('first-view');
        useProgressSync('first-view');
      });

      await waitFor(() => expect(setConfig).toHaveBeenCalledTimes(2));
      expect(setConfig).toHaveBeenCalledWith('first-view', {
        booknotes: [expect.objectContaining({ id: 'mine' })],
      });
      expect(setConfig).toHaveBeenCalledWith(
        'first-view',
        expect.objectContaining({ progress: [1, 10] }),
      );
      expect(syncNotes).toHaveBeenCalledWith([], 'first', undefined, 'both');
      expect(syncConfigs).toHaveBeenCalledWith([], 'first', undefined, 'pull');
    },
  );
});
