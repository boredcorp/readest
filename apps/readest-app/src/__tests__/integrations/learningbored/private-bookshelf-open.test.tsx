import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import BookshelfItem from '@/app/library/components/BookshelfItem';
import { removeLocalCopies } from '@/integrations/learningbored/download-removal';
import { reserveRemoval, settleRemoval } from '@/integrations/learningbored/removal-journal';
import { updateTransferSession } from '@/integrations/learningbored/transfer-account';
import { useLibraryStore } from '@/store/libraryStore';
import type { Book } from '@/types/book';

const service = vi.hoisted(() => ({
  isBookAvailable: vi.fn<() => Promise<boolean>>(),
  saveLibraryBooks: vi.fn(),
}));
const getAppService = vi.hoisted(() => vi.fn(async () => service));
const navigateToReader = vi.hoisted(() => vi.fn());
vi.mock('@/context/EnvContext', () => ({
  useEnv: () => ({ appService: service, envConfig: { getAppService } }),
}));
vi.mock('@/services/environment', () => ({ isTauriAppPlatform: () => false }));
vi.mock('@/hooks/useAppRouter', () => ({ useAppRouter: () => ({}) }));
vi.mock('@/hooks/useTranslation', () => ({ useTranslation: () => (key: string) => key }));
vi.mock('@/store/settingsStore', () => ({ useSettingsStore: () => ({ settings: {} }) }));
vi.mock('@/utils/nav', () => ({ navigateToReader }));
vi.mock('@/app/library/components/BookItem', () => ({ default: () => null }));
vi.mock('@/app/library/components/GroupItem', () => ({ default: () => null }));

function authenticate(id: string) {
  localStorage.setItem('user', JSON.stringify({ id }));
  localStorage.setItem('token', 'fictional-' + id);
  updateTransferSession({ user: { id }, access_token: 'fictional-' + id });
}

const download = vi.fn<(book: Book) => Promise<boolean>>();
const reimport = vi.fn();
const { setLibrary, getBookByHash } = useLibraryStore.getState();
let book: Book;

async function clickBook(action = book.title) {
  render(
    <BookshelfItem
      item={book}
      mode='grid'
      coverFit='fit'
      isSelectMode={false}
      itemSelected={false}
      transferProgress={null}
      setLoading={vi.fn()}
      toggleSelection={vi.fn()}
      handleGroupBooks={vi.fn()}
      handleImportBooks={reimport}
      handleBookDownload={download}
      handleBookUpload={vi.fn()}
      handleBookDelete={vi.fn()}
      handleSetSelectMode={vi.fn()}
      handleShowDetailsBook={vi.fn()}
      handleLibraryNavigation={vi.fn()}
      handleUpdateReadingStatus={vi.fn()}
    />,
  );
  await act(async () => {
    fireEvent.click(screen.getByRole('button', { name: action }));
    await vi.runAllTimersAsync();
  });
}

describe('bookshelf click to open', () => {
  beforeEach(() => {
    vi.useFakeTimers();
    vi.stubEnv('NEXT_PUBLIC_LEARNINGBORED_DEPLOYMENT_PROFILE', 'private_beta');
    authenticate('cedar');
    book = {
      hash: 'moon',
      title: 'Moon',
      author: 'A. Writer',
      format: 'EPUB',
      createdAt: 1,
      updatedAt: 1,
      uploadedAt: 1,
    };
    setLibrary([book]);
    service.isBookAvailable.mockResolvedValue(false);
  });

  afterEach(() => {
    cleanup();
    setLibrary([]);
    updateTransferSession(null);
    localStorage.clear();
    vi.unstubAllEnvs();
    vi.resetAllMocks();
    vi.useRealTimers();
  });

  it('offers reimport when the last cloud file was removed on a device with no download', async () => {
    book.uploadedAt = null;
    await clickBook('Reimport file: Moon');
    expect(reimport).toHaveBeenCalledOnce();
    expect(download).not.toHaveBeenCalled();
    expect(navigateToReader).not.toHaveBeenCalled();
    expect(getBookByHash(book.hash)).toBe(book);
  });

  it('recovers a real on-device file despite missing copy markers', async () => {
    book.uploadedAt = null;
    service.isBookAvailable.mockResolvedValue(true);
    await clickBook('Reimport file: Moon');
    expect(reimport).not.toHaveBeenCalled();
    expect(getBookByHash(book.hash)?.downloadedAt).toBeTruthy();
    expect(navigateToReader).toHaveBeenCalledOnce();
  });

  it('leaves a replacement tombstone alone when the direct download was invalidated', async () => {
    const deleted = { ...book, deletedAt: 2 };
    download.mockImplementationOnce(async () => {
      setLibrary([deleted]);
      return false;
    });
    await clickBook();
    expect(download).toHaveBeenCalledWith(book, { queued: false });
    expect(getBookByHash(book.hash)).toBe(deleted);
    expect(service.saveLibraryBooks).not.toHaveBeenCalled();
    expect(navigateToReader).not.toHaveBeenCalled();
  });

  it('opens a successful direct download without rewriting the saved record', async () => {
    const saved = { ...book, downloadedAt: 2, title: 'Updated' };
    download.mockImplementationOnce(async () => {
      setLibrary([saved]);
      return true;
    });
    await clickBook();
    expect(download).toHaveBeenCalledWith(book, { queued: false });
    expect(getBookByHash(book.hash)).toBe(saved);
    expect(service.saveLibraryBooks).not.toHaveBeenCalled();
    expect(navigateToReader).toHaveBeenCalledOnce();
  });

  it('rechecks removal before deferred navigation after a successful download', async () => {
    const deleted = { ...book, deletedAt: 3 };
    download.mockImplementationOnce(async () => {
      setLibrary([{ ...book, downloadedAt: 2 }]);
      setTimeout(() => setLibrary([deleted]), 0);
      return true;
    });
    await clickBook();
    expect(getBookByHash(book.hash)).toBe(deleted);
    expect(navigateToReader).not.toHaveBeenCalled();
  });

  it('honors deletion of a different object during the on-device library update', async () => {
    const deleted = { ...book, deletedAt: 2 };
    service.isBookAvailable.mockResolvedValue(true);
    getAppService.mockImplementationOnce(async () => {
      setLibrary([deleted]);
      return service;
    });
    await clickBook();
    expect(getBookByHash(book.hash)).toBe(deleted);
    expect(book.downloadedAt).toBeUndefined();
    expect(service.saveLibraryBooks).not.toHaveBeenCalled();
    expect(navigateToReader).not.toHaveBeenCalled();
  });

  it.each([true, false])('stops after device removal during availability (%s)', async (present) => {
    service.isBookAvailable.mockImplementationOnce(async () => {
      await removeLocalCopies(book.hash, async () => {});
      return present;
    });
    await clickBook();
    expect(service.isBookAvailable).toHaveBeenCalledOnce();
    expect(download).not.toHaveBeenCalled();
    expect(service.saveLibraryBooks).not.toHaveBeenCalled();
    expect(navigateToReader).not.toHaveBeenCalled();
  });

  it('does not start a cloud download if removal settled during the local file check', async () => {
    service.isBookAvailable.mockImplementationOnce(async () => {
      const job = reserveRemoval('cedar', book, false, 1, false);
      settleRemoval('cedar', job, false);
      return false;
    });
    await clickBook();
    expect(download).not.toHaveBeenCalled();
    expect(navigateToReader).not.toHaveBeenCalled();
  });

  it('keeps the existing local file readable during cloud-only removal', async () => {
    reserveRemoval('cedar', book, false, 1, false);
    service.isBookAvailable.mockResolvedValue(true);
    await clickBook();
    expect(download).not.toHaveBeenCalled();
    expect(navigateToReader).toHaveBeenCalledOnce();
  });

  it('merges on-device availability into the current record', async () => {
    service.isBookAvailable.mockImplementationOnce(async () => {
      setLibrary([{ ...book, title: 'Updated', coverDownloadedAt: 2 }]);
      return true;
    });
    await clickBook();
    expect(getBookByHash(book.hash)).toMatchObject({
      title: 'Updated',
      downloadedAt: expect.any(Number),
      coverDownloadedAt: 2,
    });
    expect(service.saveLibraryBooks).toHaveBeenCalledOnce();
    expect(navigateToReader).toHaveBeenCalledOnce();
  });

  it('does not open a cached copy after an account switch', async () => {
    service.isBookAvailable.mockImplementationOnce(async () => {
      authenticate('elm');
      return true;
    });
    await clickBook();
    expect(service.saveLibraryBooks).not.toHaveBeenCalled();
    expect(navigateToReader).not.toHaveBeenCalled();
  });

  it.each([true, false])('keeps signed-out access local only (on device: %s)', async (present) => {
    updateTransferSession(null);
    localStorage.clear();
    service.isBookAvailable.mockResolvedValue(present);
    await clickBook();
    expect(download).not.toHaveBeenCalled();
    expect(service.saveLibraryBooks).not.toHaveBeenCalled();
    expect(navigateToReader).toHaveBeenCalledTimes(present ? 1 : 0);
  });

  it('still opens an ordinary Readest on-device copy', async () => {
    vi.stubEnv('NEXT_PUBLIC_LEARNINGBORED_DEPLOYMENT_PROFILE', undefined);
    service.isBookAvailable.mockResolvedValue(true);
    await clickBook();
    expect(getBookByHash(book.hash)?.downloadedAt).toBeTruthy();
    expect(service.saveLibraryBooks).toHaveBeenCalledOnce();
    expect(navigateToReader).toHaveBeenCalledOnce();
  });
});
