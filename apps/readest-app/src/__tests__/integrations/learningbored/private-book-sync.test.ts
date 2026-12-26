import { createElement } from 'react';
import { cleanup, fireEvent, render, renderHook, waitFor } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import BookmarkToggler from '@/app/reader/components/BookmarkToggler';
import type { BookNote } from '@/types/book';
import { useNotesSync } from '@/app/reader/hooks/useNotesSync';
import { useProgressSync } from '@/app/reader/hooks/useProgressSync';

const syncNotes = vi.fn();
const syncConfigs = vi.fn();
const setConfig = vi.fn();
const addAnnotation = vi.fn();
const updateBooknotes = vi.fn();
let booknotes: BookNote[] | undefined;
let remoteChange: Partial<BookNote> = {};
const note: BookNote = {
  id: 'mine',
  type: 'annotation',
  cfi: 'epubcfi(/6/4)',
  createdAt: 1,
  updatedAt: 10,
  note: '',
};
const book = { hash: 'first', format: 'PDF', metaHash: undefined as string | undefined };

vi.mock('@/context/AuthContext', () => ({ useAuth: () => ({ user: { id: 'owner' } }) }));
vi.mock('@/hooks/useTranslation', () => ({ useTranslation: () => (key: string) => key }));
vi.mock('@/store/settingsStore', () => ({ useSettingsStore: () => ({ settings: {} }) }));
vi.mock('@/context/EnvContext', () => ({ useEnv: () => ({ envConfig: {} }) }));
vi.mock('@/utils/xcfi', () => ({ getXPointerFromCFI: async () => ({ xpointer: 'point' }) }));
vi.mock('@/utils/cfi', () => ({ getIndexFromCfi: () => 0, isCfiInLocation: () => true }));
vi.mock('@/components/Button', () => ({
  default: ({ onClick }: { onClick: () => void }) => createElement('button', { onClick }),
}));
vi.mock('@/store/readerStore', () => ({
  useReaderStore: () => ({
    getView: () => ({
      renderer: { primaryIndex: 0, getContents: () => [{ index: 0, doc: document }] },
      addAnnotation,
    }),
    getProgress: () => ({
      location: note.cfi,
      range: { startContainer: { textContent: 'Fiction' } },
    }),
    getViewState: () => ({}),
    setBookmarkRibbonVisibility: vi.fn(),
  }),
}));
vi.mock('@/store/bookDataStore', () => ({
  useBookDataStore: () => ({
    getBookData: () => ({ book }),
    getConfig: () => ({ location: 'local', updatedAt: 1, booknotes }),
    updateBooknotes,
    setConfig,
  }),
}));
vi.mock('@/hooks/useSync', () => ({
  useSync: () => ({
    syncNotes,
    syncConfigs,
    syncedNotes: [
      { bookHash: 'second', metaHash: book.metaHash, id: 'other', cfi: 'epubcfi(/6/2)' },
      { ...note, updatedAt: 30, bookHash: 'first', metaHash: book.metaHash, ...remoteChange },
    ],
    syncedConfigs: [
      { bookHash: 'second', metaHash: book.metaHash, progress: [9, 10], updatedAt: 3 },
      { bookHash: 'first', metaHash: book.metaHash, progress: [1, 10], updatedAt: 2 },
    ],
  }),
}));

describe('private document sync', () => {
  afterEach(() => {
    book.format = 'PDF';
    booknotes = undefined;
    remoteChange = {};
    cleanup();
    vi.clearAllMocks();
    vi.unstubAllEnvs();
  });

  it('does not stamp an automatic CFI conversion as a new edit', async () => {
    vi.stubEnv('NEXT_PUBLIC_LEARNINGBORED_DEPLOYMENT_PROFILE', 'private_beta');
    book.format = 'EPUB';
    booknotes = [{ ...note }];
    renderHook(() => useNotesSync('first-view'));
    await waitFor(() =>
      expect(syncNotes).toHaveBeenCalledWith(
        [expect.objectContaining({ xpointer0: 'point', updatedAt: 10 })],
        'first',
        undefined,
        'both',
      ),
    );
  });

  it('does not display or restore an older copy of a removed note on pull', async () => {
    vi.stubEnv('NEXT_PUBLIC_LEARNINGBORED_DEPLOYMENT_PROFILE', 'private_beta');
    booknotes = [{ ...note, deletedAt: 20 }];
    renderHook(() => useNotesSync('first-view'));
    await waitFor(() =>
      expect(setConfig).toHaveBeenCalledWith('first-view', {
        booknotes: [expect.objectContaining({ id: note.id, deletedAt: 20, updatedAt: 10 })],
      }),
    );
    expect(addAnnotation).not.toHaveBeenCalled();
  });

  it('clears a local highlight and bubble even if the removal has no usable position', async () => {
    vi.stubEnv('NEXT_PUBLIC_LEARNINGBORED_DEPLOYMENT_PROFILE', 'private_beta');
    booknotes = [{ ...note, style: 'highlight', note: 'A reminder', updatedAt: 40 }];
    remoteChange = { cfi: '', deletedAt: 20 };
    renderHook(() => useNotesSync('first-view'));
    await waitFor(() =>
      expect(setConfig).toHaveBeenCalledWith('first-view', {
        booknotes: [expect.objectContaining({ id: note.id, deletedAt: 20 })],
      }),
    );
    expect(addAnnotation).toHaveBeenCalledTimes(2);
    expect(addAnnotation).toHaveBeenCalledWith(expect.objectContaining({ value: note.cfi }), true);
  });

  it('deliberately restoring a bookmark uses a new identity and retains the old removal', () => {
    vi.stubEnv('NEXT_PUBLIC_LEARNINGBORED_DEPLOYMENT_PROFILE', 'private_beta');
    booknotes = [{ ...note, type: 'bookmark', deletedAt: 20 }];
    const ui = render(createElement(BookmarkToggler, { bookKey: 'first-view' }));
    fireEvent.click(ui.getByRole('button'));
    expect(updateBooknotes).toHaveBeenCalledOnce();
    expect(booknotes).toHaveLength(2);
    expect(booknotes[0]).toMatchObject({ id: 'mine', deletedAt: 20 });
    expect(booknotes[1]?.id).not.toBe('mine');
    expect(booknotes[1]?.deletedAt).toBeFalsy();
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
