import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import StorageManager from '@/app/user/components/StorageManager';
import { buildReaderPermanentStorageKey } from '@/integrations/learningbored/permanent-storage-key';
import { updateTransferSession } from '@/integrations/learningbored/transfer-account';
import { getStorageStats, listFiles, purgeFiles } from '@/libs/storage';
import { eventDispatcher } from '@/utils/event';

const state = vi.hoisted(() => ({
  subject: 'cedar',
  library: [{ hash: 'moon', uploadedAt: 1 }],
  setLibrary: vi.fn(),
  saveLibraryBooks: vi.fn(),
  translate: (key: string) => key,
}));
vi.mock('@/context/AuthContext', () => ({ useAuth: () => ({ user: { id: state.subject } }) }));
vi.mock('@/context/EnvContext', () => ({ useEnv: () => ({ appService: state }) }));
vi.mock('@/hooks/useLibrary', () => ({ useLibrary: () => ({ libraryLoaded: true }) }));
vi.mock('@/hooks/useTranslation', () => ({ useTranslation: () => state.translate }));
vi.mock('@/store/themeStore', () => ({ useThemeStore: () => ({}) }));
vi.mock('@/store/libraryStore', () => ({ useLibraryStore: { getState: () => state } }));
vi.mock('@/libs/storage', () => ({
  listFiles: vi.fn(),
  getStorageStats: vi.fn(),
  purgeFiles: vi.fn(),
}));
vi.mock('@/utils/event', () => ({ eventDispatcher: { dispatch: vi.fn() } }));
vi.mock('@/components/Spinner', () => ({ default: () => null }));
vi.mock('@/components/Alert', () => ({
  default: ({ onConfirm }: { onConfirm: () => void }) => (
    <button onClick={onConfirm}>Confirm</button>
  ),
}));

function authenticate(id: string) {
  state.subject = id;
  localStorage.setItem('user', JSON.stringify({ id }));
  localStorage.setItem('token', 'fictional-' + id);
  updateTransferSession({ user: { id }, access_token: 'fictional-' + id });
}

function inventory(name: string) {
  return {
    files: [
      {
        file_key: name,
        file_size: 20,
        book_hash: 'moon',
        created_at: '2026-01-01',
        updated_at: null,
      },
    ],
    total: 1,
    totalPages: 1,
    page: 1,
    pageSize: 20,
  };
}

function stats(usagePercentage: number) {
  return { totalFiles: 1, totalSize: 20, usage: 20, quota: 100, usagePercentage, byBookHash: [] };
}

const deleted = { success: ['cedar.epub'], failed: [], deletedCount: 1, failedCount: 0 };

async function selectBook() {
  await screen.findByText('cedar.epub');
  fireEvent.click(screen.getByLabelText('Select all files'));
  fireEvent.click(screen.getByText('Delete Selected'));
  expect(screen.getByText('Confirm')).toBeTruthy();
}

describe('private Reader cloud inventory', () => {
  beforeEach(() => {
    vi.stubEnv('NEXT_PUBLIC_LEARNINGBORED_DEPLOYMENT_PROFILE', 'private_beta');
    authenticate('cedar');
    state.library = [{ hash: 'moon', uploadedAt: 1 }];
    vi.mocked(listFiles).mockResolvedValue(inventory('cedar.epub'));
    vi.mocked(getStorageStats).mockResolvedValue(stats(20));
  });

  afterEach(() => {
    cleanup();
    updateTransferSession(null);
    localStorage.clear();
    vi.unstubAllEnvs();
    vi.resetAllMocks();
  });

  it('discards files, search, statistics and confirmations on direct account replacement', async () => {
    const view = render(<StorageManager />);
    await screen.findByText('cedar.epub');
    fireEvent.change(screen.getByLabelText('Search files'), { target: { value: 'cedar' } });
    await selectBook();
    authenticate('elm');
    vi.mocked(listFiles).mockResolvedValue(inventory('elm.epub'));
    vi.mocked(getStorageStats).mockResolvedValue(stats(41));
    view.rerender(<StorageManager />);
    expect(screen.queryByText('cedar.epub')).toBeNull();
    expect(screen.queryByText('20%')).toBeNull();
    expect(screen.queryByText('Confirm')).toBeNull();
    expect(screen.queryByDisplayValue('cedar')).toBeNull();
    expect(await screen.findByText('elm.epub')).toBeTruthy();
    expect(screen.getByText('41%')).toBeTruthy();
    expect(listFiles).toHaveBeenLastCalledWith(
      expect.not.objectContaining({ search: 'cedar' }),
      'elm',
    );
    expect(getStorageStats).toHaveBeenLastCalledWith('elm');
  });

  it('rejects a stale confirmation and hides the inventory while cross-tab auth is unsettled', async () => {
    render(<StorageManager />);
    await selectBook();
    localStorage.setItem('token', 'fictional-elm');
    fireEvent.click(screen.getByText('Confirm'));
    expect(purgeFiles).not.toHaveBeenCalled();
    act(() => {
      window.dispatchEvent(new StorageEvent('storage', { key: 'token' }));
    });
    expect(screen.queryByText('cedar.epub')).toBeNull();
  });

  it('ignores a late response from the outgoing inventory', async () => {
    const old = Promise.withResolvers<ReturnType<typeof inventory>>();
    vi.mocked(listFiles).mockReturnValueOnce(old.promise).mockResolvedValue(inventory('elm.epub'));
    const view = render(<StorageManager />);
    authenticate('elm');
    view.rerender(<StorageManager />);
    await act(async () => old.resolve(inventory('cedar.epub')));
    expect(screen.queryByText('cedar.epub')).toBeNull();
    expect(screen.getByText('elm.epub')).toBeTruthy();
  });

  it('requires a verified owner for private inventory but keeps ordinary Readest available', async () => {
    updateTransferSession(null);
    const view = render(<StorageManager />);
    expect(listFiles).not.toHaveBeenCalled();
    expect(getStorageStats).not.toHaveBeenCalled();
    vi.stubEnv('NEXT_PUBLIC_LEARNINGBORED_DEPLOYMENT_PROFILE', undefined);
    vi.stubEnv('NEXT_PUBLIC_LEARNINGBORED_ENABLED', undefined);
    view.rerender(<StorageManager />);
    expect(await screen.findByText('cedar.epub')).toBeTruthy();
    expect(listFiles).toHaveBeenCalledWith(expect.anything(), undefined);
  });

  it('does not apply an outgoing purge to another account with the same book hash', async () => {
    const old = Promise.withResolvers<typeof deleted>();
    vi.mocked(purgeFiles).mockReturnValueOnce(old.promise);
    const view = render(<StorageManager />);
    await selectBook();
    fireEvent.click(screen.getByText('Confirm'));
    authenticate('elm');
    view.rerender(<StorageManager />);
    await act(async () => old.resolve(deleted));
    expect(state.library[0]?.uploadedAt).toBe(1);
    expect(state.saveLibraryBooks).not.toHaveBeenCalled();
    expect(eventDispatcher.dispatch).not.toHaveBeenCalled();
    expect(purgeFiles).toHaveBeenCalledWith(['cedar.epub'], true, 'cedar');
  });

  it('reports pending cleanup separately from confirmed deletion', async () => {
    const pending = {
      ...deleted,
      success: [],
      deletedCount: 0,
      pendingCount: 1,
      pending: ['cedar.epub'],
    };
    vi.mocked(purgeFiles).mockResolvedValueOnce(pending);
    render(<StorageManager />);
    await selectBook();
    fireEvent.click(screen.getByText('Confirm'));
    await waitFor(() =>
      expect(eventDispatcher.dispatch).toHaveBeenCalledWith(
        'toast',
        expect.objectContaining({
          message: expect.stringMatching(/pending/i),
        }),
      ),
    );
    expect(eventDispatcher.dispatch).toHaveBeenCalledTimes(1);
    expect(listFiles).toHaveBeenCalledTimes(2);
  });

  it('shows the original title and keeps the book uploaded after purging only an encoded cover', async () => {
    const owner = '11111111-1111-4111-8111-111111111111';
    authenticate(owner);
    const hash = 'a'.repeat(32);
    state.library = [{ hash, uploadedAt: 1 }];
    const path = 'Readest/Books/' + hash + '/';
    const cover = buildReaderPermanentStorageKey(owner, path + 'cover.png');
    const book = buildReaderPermanentStorageKey(owner, path + 'Café.epub');
    const response = inventory(cover);
    response.files.push(...inventory(book).files);
    for (const file of response.files) file.book_hash = hash;
    vi.mocked(listFiles).mockResolvedValueOnce(response);
    vi.mocked(purgeFiles).mockResolvedValueOnce({
      success: [cover],
      failed: [{ fileKey: book, error: 'Unavailable' }],
      deletedCount: 1,
      failedCount: 1,
    });
    render(<StorageManager />);
    await screen.findByText('Café.epub');
    fireEvent.click(screen.getByLabelText('Select all files'));
    fireEvent.click(screen.getByText('Delete Selected'));
    fireEvent.click(screen.getByText('Confirm'));
    await waitFor(() => expect(listFiles).toHaveBeenCalledTimes(2));
    expect(purgeFiles).toHaveBeenCalledWith([cover, book], true, owner);
    expect(state.saveLibraryBooks).not.toHaveBeenCalled();
  });

  it('keeps the book uploaded when only its cover was deleted', async () => {
    const response = inventory('cedar.epub');
    response.files.push(...inventory('cover.png').files);
    vi.mocked(listFiles).mockResolvedValueOnce(response);
    vi.mocked(purgeFiles).mockResolvedValueOnce({
      success: ['cover.png'],
      failed: [{ fileKey: 'cedar.epub', error: 'Unavailable' }],
      deletedCount: 1,
      failedCount: 1,
    });
    render(<StorageManager />);
    await selectBook();
    fireEvent.click(screen.getByText('Confirm'));
    await waitFor(() =>
      expect(eventDispatcher.dispatch).toHaveBeenCalledWith(
        'toast',
        expect.objectContaining({
          message: expect.stringMatching(/failed/i),
        }),
      ),
    );
    expect(state.library[0]?.uploadedAt).toBe(1);
    expect(state.saveLibraryBooks).not.toHaveBeenCalled();
  });
});
