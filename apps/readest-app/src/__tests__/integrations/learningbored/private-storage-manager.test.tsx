import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import StorageManager from '@/app/user/components/StorageManager';
import { buildReaderPermanentStorageKey } from '@/integrations/learningbored/permanent-storage-key';
import { updateTransferSession } from '@/integrations/learningbored/transfer-account';
import { getStorageStats, listFiles, purgeFiles } from '@/libs/storage';
import { eventDispatcher } from '@/utils/event';
import { useTransferStore } from '@/store/transferStore';
import { useTransferQueue } from '@/hooks/useTransferQueue';

const state = vi.hoisted(() => ({
  subject: 'cedar',
  library: [{ hash: 'moon', uploadedAt: 1 }],
  setLibrary: vi.fn(),
  saveLibraryBooks: vi.fn(),
  queueFileRemovals: vi.fn(),
  translate: (key: string, values?: { name?: string }) =>
    key.replace('{{name}}', values?.name ?? ''),
}));
vi.mock('@/context/AuthContext', () => ({ useAuth: () => ({ user: { id: state.subject } }) }));
vi.mock('@/context/EnvContext', () => ({ useEnv: () => ({ appService: state }) }));
vi.mock('@/hooks/useLibrary', () => ({ useLibrary: () => ({ libraryLoaded: true }) }));
vi.mock('@/hooks/useTransferQueue', () => ({ useTransferQueue: vi.fn() }));
vi.mock('@/services/transferManager', () => ({ transferManager: state }));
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

function twoPages() {
  const first = { ...inventory('cedar.epub'), total: 2, totalPages: 2 };
  const second = { ...inventory('moon.epub'), page: 2, total: 2, totalPages: 2 };
  vi.mocked(listFiles).mockResolvedValueOnce(first);
  return { first, second };
}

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
    useTransferStore.setState({ transfers: {} });
    vi.useRealTimers();
    vi.restoreAllMocks();
    updateTransferSession(null);
    localStorage.clear();
    vi.unstubAllEnvs();
    vi.resetAllMocks();
  });

  it('discards page one selection and confirmation before deleting on an equally sized page', async () => {
    const { second } = twoPages();
    vi.mocked(listFiles).mockResolvedValueOnce(second);
    render(<StorageManager />);
    await selectBook();
    fireEvent.click(screen.getByText('Next'));
    await screen.findByText('moon.epub');
    expect(screen.queryByText('Confirm')).toBeNull();
    expect(screen.getByLabelText<HTMLInputElement>('Select all files').checked).toBe(false);
    expect(screen.getByText<HTMLButtonElement>('Delete Selected').disabled).toBe(true);
    expect(purgeFiles).not.toHaveBeenCalled();

    fireEvent.click(screen.getByLabelText('Select all files'));
    fireEvent.click(screen.getByText('Delete Selected'));
    fireEvent.click(screen.getByText('Confirm'));
    await waitFor(() =>
      expect(state.queueFileRemovals).toHaveBeenCalledExactlyOnceWith(second.files, 'cedar'),
    );
    expect(purgeFiles).not.toHaveBeenCalled();
  });

  it('closes confirmations and clears selection on sort and while a search is debounced', async () => {
    render(<StorageManager />);
    await selectBook();
    vi.mocked(listFiles).mockResolvedValueOnce(inventory('sorted.epub'));
    fireEvent.change(screen.getByLabelText('Sort files'), { target: { value: 'file_key-asc' } });
    await screen.findByText('sorted.epub');
    expect(screen.queryByText('Confirm')).toBeNull();
    expect(screen.getByText<HTMLButtonElement>('Delete Selected').disabled).toBe(true);
    fireEvent.click(screen.getByLabelText('Select all files'));
    fireEvent.click(screen.getByText('Delete Selected'));
    expect(screen.getByText('Confirm')).toBeTruthy();

    vi.useFakeTimers();
    fireEvent.change(screen.getByLabelText('Search files'), { target: { value: 'cedar' } });
    expect(screen.queryByText('Confirm')).toBeNull();
    expect(screen.getByLabelText<HTMLInputElement>('Select all files').disabled).toBe(true);
    await act(async () => {
      await vi.advanceTimersByTimeAsync(1000);
    });
    expect(screen.getByText('cedar.epub')).toBeTruthy();
    expect(screen.getByLabelText<HTMLInputElement>('Select all files').checked).toBe(false);
    expect(purgeFiles).not.toHaveBeenCalled();
  });

  it('keeps the newest page and its selection when an older page arrives last', async () => {
    const { first, second } = twoPages();
    const late = Promise.withResolvers<ReturnType<typeof inventory>>();
    vi.mocked(listFiles).mockReturnValueOnce(late.promise).mockResolvedValueOnce(first);
    render(<StorageManager />);
    await screen.findByText('cedar.epub');
    fireEvent.click(screen.getByText('Next'));
    fireEvent.click(screen.getByText('Previous'));
    await selectBook();
    await act(async () => late.resolve(second));
    expect(screen.queryByText('moon.epub')).toBeNull();
    expect(screen.getByText('cedar.epub')).toBeTruthy();
    expect(screen.getByText('Confirm')).toBeTruthy();
    expect(purgeFiles).not.toHaveBeenCalled();
  });

  it('ignores a stale error and keeps selection disabled until the current page arrives', async () => {
    const { first } = twoPages();
    const late = Promise.withResolvers<ReturnType<typeof inventory>>();
    const current = Promise.withResolvers<ReturnType<typeof inventory>>();
    vi.mocked(listFiles).mockReturnValueOnce(late.promise).mockReturnValueOnce(current.promise);
    render(<StorageManager />);
    await screen.findByText('cedar.epub');
    fireEvent.click(screen.getByText('Next'));
    fireEvent.click(screen.getByText('Previous'));
    await act(async () => late.reject(new Error('Outdated response')));
    expect(eventDispatcher.dispatch).not.toHaveBeenCalled();
    expect(screen.getByLabelText<HTMLInputElement>('Select all files').disabled).toBe(true);
    expect(screen.getByText<HTMLButtonElement>('Delete Selected').disabled).toBe(true);
    await act(async () => current.resolve(first));
    expect(screen.getByLabelText<HTMLInputElement>('Select all files').disabled).toBe(false);
  });

  it('discards the outgoing page as soon as a new search starts', async () => {
    twoPages();
    const late = Promise.withResolvers<ReturnType<typeof inventory>>();
    vi.mocked(listFiles).mockReturnValueOnce(late.promise);
    render(<StorageManager />);
    await screen.findByText('cedar.epub');
    fireEvent.click(screen.getByText('Next'));
    fireEvent.change(screen.getByLabelText('Search files'), { target: { value: 'cedar' } });
    await act(async () => late.reject(new Error('Outdated response')));
    expect(eventDispatcher.dispatch).not.toHaveBeenCalled();
    expect(screen.getByLabelText<HTMLInputElement>('Select all files').disabled).toBe(true);
  });

  it('cannot purge an old page after the requested page fails to load', async () => {
    twoPages();
    vi.spyOn(console, 'error').mockImplementation(() => {});
    vi.mocked(listFiles).mockRejectedValueOnce(new Error('Unavailable'));
    render(<StorageManager />);
    await selectBook();
    fireEvent.click(screen.getByText('Next'));
    await waitFor(() => expect(eventDispatcher.dispatch).toHaveBeenCalledOnce());
    expect(screen.queryByText('cedar.epub')).toBeNull();
    expect(screen.queryByText('Confirm')).toBeNull();
    expect(screen.getByLabelText<HTMLInputElement>('Select all files').disabled).toBe(true);
    expect(purgeFiles).not.toHaveBeenCalled();
  });

  it('discards files, search, statistics and confirmations on direct account replacement', async () => {
    const view = render(<StorageManager />);
    await screen.findByText('cedar.epub');
    vi.useFakeTimers();
    fireEvent.change(screen.getByLabelText('Search files'), { target: { value: 'cedar' } });
    await act(async () => {
      await vi.advanceTimersByTimeAsync(1000);
    });
    vi.useRealTimers();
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
    expect(state.queueFileRemovals).not.toHaveBeenCalled();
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

  it('does not apply an outgoing queue request to another account with the same book hash', async () => {
    const old = Promise.withResolvers<void>();
    state.queueFileRemovals.mockReturnValueOnce(old.promise);
    const view = render(<StorageManager />);
    await selectBook();
    fireEvent.click(screen.getByText('Confirm'));
    authenticate('elm');
    view.rerender(<StorageManager />);
    await act(async () => old.resolve());
    expect(state.library[0]?.uploadedAt).toBe(1);
    expect(state.saveLibraryBooks).not.toHaveBeenCalled();
    expect(eventDispatcher.dispatch).not.toHaveBeenCalled();
    expect(state.queueFileRemovals).toHaveBeenCalledWith(inventory('cedar.epub').files, 'cedar');
    expect(purgeFiles).not.toHaveBeenCalled();
  });

  it('announces queueing without claiming success and refreshes on pending and confirmed cleanup', async () => {
    render(<StorageManager />);
    await selectBook();
    expect(useTransferQueue).toHaveBeenCalledWith(true);
    fireEvent.click(screen.getByText('Confirm'));
    await waitFor(() =>
      expect(eventDispatcher.dispatch).toHaveBeenCalledWith(
        'toast',
        expect.objectContaining({
          message: expect.stringMatching(/transfer queue/i),
        }),
      ),
    );
    expect(eventDispatcher.dispatch).toHaveBeenCalledTimes(1);
    expect(purgeFiles).not.toHaveBeenCalled();
    const store = useTransferStore.getState();
    act(() => {
      const id = store.addTransfer('moon', 'Moon', 'delete');
      store.setTransferStatus(id, 'cleanup_pending');
    });
    await waitFor(() => expect(listFiles).toHaveBeenCalledTimes(2));
    const id = Object.keys(useTransferStore.getState().transfers)[0]!;
    act(() => store.setTransferStatus(id, 'completed'));
    await waitFor(() => expect(listFiles).toHaveBeenCalledTimes(3));
    expect(getStorageStats).toHaveBeenCalledTimes(3);
  });

  it('directs the learner to the queue after partial reservation failure and never purges directly', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {});
    state.queueFileRemovals.mockRejectedValueOnce(new Error('Device storage full'));
    render(<StorageManager />);
    await selectBook();
    fireEvent.click(screen.getByText('Confirm'));
    await waitFor(() =>
      expect(eventDispatcher.dispatch).toHaveBeenCalledWith(
        'toast',
        expect.objectContaining({ message: expect.stringMatching(/could not.*transfer queue/i) }),
      ),
    );
    expect(purgeFiles).not.toHaveBeenCalled();
    expect(state.saveLibraryBooks).not.toHaveBeenCalled();
    expect(screen.queryByText('Confirm')).toBeNull();
  });

  it('shows the original title and queues only the selected encoded cover', async () => {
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
    render(<StorageManager />);
    await screen.findByText('Café.epub');
    fireEvent.click(screen.getByText('+'));
    fireEvent.click(screen.getByLabelText('Select cover.png'));
    fireEvent.click(screen.getByText('Delete Selected'));
    fireEvent.click(screen.getByText('Confirm'));
    await waitFor(() =>
      expect(state.queueFileRemovals).toHaveBeenCalledExactlyOnceWith([response.files[0]], owner),
    );
    expect(purgeFiles).not.toHaveBeenCalled();
    expect(state.saveLibraryBooks).not.toHaveBeenCalled();
  });

  it('preserves direct purge for ordinary Readest and keeps the book uploaded after cover-only success', async () => {
    vi.stubEnv('NEXT_PUBLIC_LEARNINGBORED_DEPLOYMENT_PROFILE', undefined);
    vi.stubEnv('NEXT_PUBLIC_LEARNINGBORED_ENABLED', undefined);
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
    expect(purgeFiles).toHaveBeenCalledWith(['cedar.epub', 'cover.png'], true, undefined);
    expect(state.queueFileRemovals).not.toHaveBeenCalled();
    expect(state.saveLibraryBooks).not.toHaveBeenCalled();
  });
});
