'use client';

import clsx from 'clsx';
import React, { useState, useEffect, useCallback, useMemo } from 'react';
import { useEnv } from '@/context/EnvContext';
import { useThemeStore } from '@/store/themeStore';
import { useLibraryStore } from '@/store/libraryStore';
import { useTranslation } from '@/hooks/useTranslation';
import { useLibrary } from '@/hooks/useLibrary';
import { useTransferQueue } from '@/hooks/useTransferQueue';
import { useTransferStore } from '@/store/transferStore';
import { transferManager } from '@/services/transferManager';
import { useStorageOwner, useStorageOwnerCheck } from '@/integrations/learningbored/storage-owner';
import { readerPermanentFileName } from '@/integrations/learningbored/permanent-storage-key';
import {
  listFiles,
  getStorageStats,
  purgeFiles,
  type FileRecord,
  type StorageStats,
  type ListFilesParams,
} from '@/libs/storage';
import { eventDispatcher } from '@/utils/event';
import { debounce } from '@/utils/debounce';
import Spinner from '@/components/Spinner';
import Alert from '@/components/Alert';

const StorageManager = () => {
  const owner = useStorageOwner();
  if (owner === null) return null;
  return <StorageInventory key={owner} owner={owner} />;
};

const StorageInventory = ({ owner }: { owner: string | undefined }) => {
  const isCurrent = useStorageOwnerCheck(owner);
  const _ = useTranslation();
  const { appService } = useEnv();
  const { libraryLoaded } = useLibrary();
  useTransferQueue(!!owner && libraryLoaded);
  const { safeAreaInsets } = useThemeStore();
  const [fileStatus, setFileStatus] = useState<'loading' | 'ready' | 'error'>('loading');
  const [deleting, setDeleting] = useState(false);
  const [revision, setRevision] = useState(0);
  const [files, setFiles] = useState<FileRecord[]>([]);
  const [stats, setStats] = useState<StorageStats | null>(null);
  const [selectedFiles, setSelectedFiles] = useState<Set<string>>(new Set());
  const [searchQuery, setSearchQuery] = useState('');
  const [searchInput, setSearchInput] = useState('');
  const [currentPage, setCurrentPage] = useState(1);
  const [totalPages, setTotalPages] = useState(1);
  const [sortBy, setSortBy] = useState<ListFilesParams['sortBy']>('created_at');
  const [sortOrder, setSortOrder] = useState<'asc' | 'desc'>('desc');
  const [showConfirmDelete, setShowConfirmDelete] = useState(false);
  const [expandedBooks, setExpandedBooks] = useState<Set<string>>(new Set());

  const pendingSearch = searchInput !== searchQuery;
  const loading = fileStatus === 'loading' || pendingSearch || deleting;
  const updateSelection = useCallback((keys: Set<string>) => {
    setSelectedFiles(keys);
    setShowConfirmDelete(false);
  }, []);

  // An admitted file disappears from the inventory before cleanup is confirmed.
  // Refresh on the queue's receipts, including partial failures and restored jobs.
  useEffect(() => {
    if (!owner) return;
    return useTransferStore.subscribe(({ transfers }, previous) => {
      if (transfers === previous.transfers || !isCurrent()) return;
      if (
        Object.values(transfers).some(
          (job) =>
            job.type === 'delete' &&
            ['cleanup_pending', 'completed', 'failed'].includes(job.status) &&
            job.status !== previous.transfers[job.id]?.status,
        )
      )
        setRevision((value) => value + 1);
    });
  }, [owner, isCurrent]);

  useEffect(() => {
    if (pendingSearch || !isCurrent()) return;
    let active = true;
    updateSelection(new Set());
    setFileStatus('loading');
    setFiles([]);
    const params: ListFilesParams = { page: currentPage, pageSize: 20, sortBy, sortOrder };
    if (searchQuery.trim()) params.search = searchQuery.trim();

    listFiles(params, owner)
      .then((response) => {
        if (!active || !isCurrent()) return;
        setFiles(response.files);
        const pages = Math.max(1, response.totalPages);
        setTotalPages(pages);
        if (currentPage > pages) setCurrentPage(pages);
        setFileStatus('ready');
      })
      .catch((error) => {
        if (!active || !isCurrent()) return;
        setFileStatus('error');
        console.error('Failed to load files:', error);
        eventDispatcher.dispatch('toast', {
          type: 'info',
          message: _('Failed to load files'),
        });
      });
    return () => {
      active = false;
    };
  }, [
    currentPage,
    sortBy,
    sortOrder,
    searchQuery,
    pendingSearch,
    _,
    owner,
    isCurrent,
    revision,
    updateSelection,
  ]);

  // Stats are independent of pagination and must never enable file actions.
  useEffect(() => {
    if (!isCurrent()) return;
    let active = true;
    getStorageStats(owner)
      .then((data) => {
        if (active && isCurrent()) setStats(data);
      })
      .catch((error) => {
        if (active && isCurrent()) console.error('Failed to load stats:', error);
      });
    return () => {
      active = false;
    };
  }, [owner, isCurrent, revision]);

  // Group files by book_hash
  const groupedFiles = React.useMemo(() => {
    const groups = new Map<string, FileRecord[]>();

    files.forEach((file) => {
      const bookHash = file.book_hash || (owner ? file.file_key : 'no-book');
      if (!groups.has(bookHash)) {
        groups.set(bookHash, []);
      }
      groups.get(bookHash)!.push(file);
    });

    return groups;
  }, [files, owner]);

  const getFileName = (fileKey: string): string => {
    if (owner) return readerPermanentFileName(owner, fileKey) ?? fileKey;
    const parts = fileKey.split('/');
    return parts[parts.length - 1] || fileKey;
  };

  const isCoverFile = (file: FileRecord): boolean => {
    return getFileName(file.file_key).toLowerCase() === 'cover.png';
  };

  // Get main book file (first non-cover file)
  const getMainBookFile = (bookFiles: FileRecord[]): FileRecord | null => {
    return bookFiles.find((f) => !isCoverFile(f)) || bookFiles[0] || null;
  };

  // Get all files for a book including covers
  const getAllBookFiles = (bookFiles: FileRecord[]): FileRecord[] => {
    return bookFiles;
  };

  const toggleBookExpansion = (bookHash: string) => {
    const newExpanded = new Set(expandedBooks);
    if (newExpanded.has(bookHash)) {
      newExpanded.delete(bookHash);
    } else {
      newExpanded.add(bookHash);
    }
    setExpandedBooks(newExpanded);
  };

  const handleSelectAll = (checked: boolean) => {
    updateSelection(new Set(checked ? files.map((f) => f.file_key) : []));
  };

  const handleSelectBook = (bookFiles: FileRecord[], checked: boolean) => {
    const newSelected = new Set(selectedFiles);
    const allBookFiles = getAllBookFiles(bookFiles);

    allBookFiles.forEach((file) => {
      if (checked) {
        newSelected.add(file.file_key);
      } else {
        newSelected.delete(file.file_key);
      }
    });

    updateSelection(newSelected);
  };

  const handleSelectFile = (fileKey: string, checked: boolean) => {
    const newSelected = new Set(selectedFiles);
    if (checked) {
      newSelected.add(fileKey);
    } else {
      newSelected.delete(fileKey);
    }
    updateSelection(newSelected);
  };

  const isBookSelected = (bookFiles: FileRecord[]): boolean => {
    const allBookFiles = getAllBookFiles(bookFiles);
    return allBookFiles.length > 0 && allBookFiles.every((f) => selectedFiles.has(f.file_key));
  };

  const isBookPartiallySelected = (bookFiles: FileRecord[]): boolean => {
    const allBookFiles = getAllBookFiles(bookFiles);
    const selectedCount = allBookFiles.filter((f) => selectedFiles.has(f.file_key)).length;
    return selectedCount > 0 && selectedCount < allBookFiles.length;
  };

  const selection = files.filter((file) => selectedFiles.has(file.file_key));
  const selectedKeys = selection.map((file) => file.file_key);
  const canDelete =
    !loading && selectedKeys.length > 0 && selectedKeys.length === selectedFiles.size;

  const handleDeleteSelected = async () => {
    if (!isCurrent() || !showConfirmDelete || !canDelete) return;
    if (!libraryLoaded || !appService) return;

    setDeleting(true);
    try {
      if (owner) {
        await transferManager.queueFileRemovals(selection, owner);
        if (!isCurrent()) return;
        updateSelection(new Set());
        eventDispatcher.dispatch('toast', {
          type: 'info',
          message: _('Cloud removal queued. Check the transfer queue for confirmation.'),
        });
        return;
      }
      const result = await purgeFiles(selectedKeys, true, owner);
      if (!isCurrent()) return;

      const removed = new Set([...result.success, ...(result.pending ?? [])]);
      if (removed.size) {
        // A failed book deletion or removing only a cover leaves the book available.
        const hashes = new Set(
          files.filter((f) => removed.has(f.file_key) && !isCoverFile(f)).map((f) => f.book_hash),
        );
        if (hashes.size) {
          const { library, setLibrary } = useLibraryStore.getState();
          const updated = library.map((book) =>
            hashes.has(book.hash) ? { ...book, uploadedAt: null, updatedAt: Date.now() } : book,
          );
          setLibrary(updated);
          await appService.saveLibraryBooks(updated);
          if (!isCurrent()) return;
        }
        updateSelection(new Set());
        setRevision((value) => value + 1);
      }
      if (result.deletedCount > 0) {
        eventDispatcher.dispatch('toast', {
          type: 'info',
          message: _('Deleted {{count}} file(s)', { count: result.deletedCount }),
        });
      }
      if (result.pendingCount) {
        eventDispatcher.dispatch('toast', {
          type: 'info',
          message: _('Cloud cleanup pending for {{count}} file(s)', { count: result.pendingCount }),
        });
      }
      if (result.failedCount > 0) {
        eventDispatcher.dispatch('toast', {
          type: 'info',
          message: _('Failed to delete {{count}} file(s)', { count: result.failedCount }),
        });
      }
    } catch (error) {
      if (!isCurrent()) return;
      console.error('Failed to delete files:', error);
      eventDispatcher.dispatch('toast', {
        type: 'info',
        message: owner
          ? _('Some files could not be queued. Check the transfer queue before trying again.')
          : _('Failed to delete files'),
      });
    } finally {
      if (isCurrent()) {
        setDeleting(false);
        setShowConfirmDelete(false);
      }
    }
  };

  const handleSearchChange = useMemo(
    () =>
      debounce((value: string) => {
        setSearchQuery(value);
        setCurrentPage(1);
      }, 1000),
    [setSearchQuery, setCurrentPage],
  );

  useEffect(() => {
    if (!pendingSearch) return;
    handleSearchChange(searchInput);
    return handleSearchChange.cancel;
  }, [pendingSearch, searchInput, handleSearchChange]);

  const formatFileSize = (bytes: number): string => {
    if (bytes === 0) return '0 B';
    if (bytes < 1024) return `${bytes} B`;
    if (bytes < 1e6) return `${Math.round((bytes / 1024) * 10) / 10} KB`;
    const inGB = bytes > 1e9;
    const value = bytes / 1024 / 1024 / (inGB ? 1024 : 1);
    return `${Math.round(value * 10) / 10} ${inGB ? 'GB' : 'MB'}`;
  };

  const formatDate = (dateString: string): string => {
    return new Date(dateString).toLocaleDateString(undefined, {
      year: 'numeric',
      month: 'short',
      day: 'numeric',
    });
  };

  const getBookTotalSize = (bookFiles: FileRecord[]): number => {
    return bookFiles.reduce((sum, file) => sum + file.file_size, 0);
  };

  const isAllSelected = files.length > 0 && files.every((file) => selectedFiles.has(file.file_key));

  return (
    <div className='flex flex-col gap-6'>
      {/* Stats Section */}
      {stats ? (
        <div className='bg-base-100 border-base-300 rounded-lg border p-4'>
          <h3 className='text-base-content mb-4 text-lg font-semibold'>
            {_('Cloud Storage Usage')}
          </h3>
          <div className='grid grid-cols-2 gap-4 sm:grid-cols-4'>
            <div>
              <div className='text-base-content/60 text-sm'>{_('Total Files')}</div>
              <div className='text-base-content text-xl font-semibold'>{stats.totalFiles}</div>
            </div>
            <div>
              <div className='text-base-content/60 text-sm'>{_('Total Size')}</div>
              <div className='text-base-content text-xl font-semibold'>
                {formatFileSize(stats.totalSize)}
              </div>
            </div>
            <div>
              <div className='text-base-content/60 text-sm'>{_('Quota')}</div>
              <div className='text-base-content text-xl font-semibold'>
                {formatFileSize(stats.quota)}
              </div>
            </div>
            <div>
              <div className='text-base-content/60 text-sm'>{_('Used')}</div>
              <div className='text-base-content text-xl font-semibold'>
                {stats.usagePercentage}%
              </div>
            </div>
          </div>
          <div className='bg-base-300 mt-4 h-2 w-full overflow-hidden rounded-full'>
            <div
              className='bg-primary h-full transition-all'
              style={{ width: `${Math.min(stats.usagePercentage, 100)}%` }}
            />
          </div>
        </div>
      ) : (
        <div className='bg-base-100 border-base-300 rounded-lg border p-4'>
          <div className='skeleton mb-4 h-6 w-32'></div>
          <div className='grid grid-cols-2 gap-4 sm:grid-cols-4'>
            <div className='skeleton h-16 w-full'></div>
            <div className='skeleton h-16 w-full'></div>
            <div className='skeleton h-16 w-full'></div>
            <div className='skeleton h-16 w-full'></div>
          </div>
          <div className='skeleton mt-4 h-2 w-full rounded-full'></div>
        </div>
      )}

      {/* Files Section */}
      <div className='bg-base-100 border-base-300 rounded-lg border'>
        <div className='border-base-300 flex flex-col gap-4 border-b p-4 sm:flex-row sm:items-center sm:justify-between'>
          <div className='hidden items-center justify-center sm:flex'>
            <h3 className='text-base-content text-lg font-semibold'>{_('Files')}</h3>
          </div>

          <div className='flex flex-col gap-2 sm:flex-row'>
            <input
              type='text'
              aria-label={_('Search files')}
              placeholder={_('Search files...')}
              value={searchInput}
              onChange={(e) => {
                updateSelection(new Set());
                setSearchInput(e.target.value);
              }}
              className='input input-bordered input-sm w-full sm:w-64'
              disabled={deleting}
            />

            <select
              aria-label={_('Sort files')}
              value={`${sortBy}-${sortOrder}`}
              onChange={(e) => {
                const [newSortBy, newSortOrder] = e.target.value.split('-');
                setSortBy(newSortBy as ListFilesParams['sortBy']);
                setSortOrder(newSortOrder as 'asc' | 'desc');
              }}
              disabled={deleting || pendingSearch}
              className='select select-bordered select-sm'
            >
              <option value='created_at-desc'>{_('Newest First')}</option>
              <option value='created_at-asc'>{_('Oldest First')}</option>
              <option value='file_size-desc'>{_('Largest First')}</option>
              <option value='file_size-asc'>{_('Smallest First')}</option>
              <option value='file_key-asc'>{_('Name A-Z')}</option>
              <option value='file_key-desc'>{_('Name Z-A')}</option>
            </select>
          </div>
        </div>

        {/* Actions Bar */}
        <div className='bg-base-200 border-base-300 flex items-center justify-between border-b p-4'>
          <span className='text-base-content text-sm'>
            {_('{{count}} selected', { count: selectedKeys.length })}
          </span>
          <button
            onClick={() => setShowConfirmDelete(true)}
            className='btn btn-error btn-sm'
            disabled={!canDelete}
          >
            {_('Delete Selected')}
          </button>
        </div>

        {loading && <Spinner loading />}

        {/* Files List - Grouped by Book */}
        <div className='w-full'>
          <table className='table-sm table w-full [&_td]:px-2 [&_td]:py-1 [&_th]:px-2 [&_th]:py-1'>
            <thead className='h-10'>
              <tr>
                <th className='w-12'>
                  <div className='flex items-center'>
                    <label className='inline-flex min-h-11 min-w-11 items-center justify-center'>
                      <span className='sr-only'>{_('Select all files')}</span>
                      <input
                        type='checkbox'
                        checked={isAllSelected}
                        onChange={(e) => handleSelectAll(e.target.checked)}
                        className='checkbox checkbox-sm'
                        disabled={!files.length || loading}
                      />
                    </label>
                  </div>
                </th>
                <th className='!ps-0'>{_('File Name')}</th>
                <th className='hidden sm:table-cell'>{_('Size')}</th>
                <th className='hidden sm:table-cell'>{_('Created')}</th>
              </tr>
            </thead>
            <tbody>
              {fileStatus === 'loading' ? (
                <>
                  {[...Array(5)].map((_, i) => (
                    <tr key={i}>
                      <td className='min-w-16'>
                        <div className='skeleton h-5 w-5'></div>
                      </td>
                      <td className='max-w-0 !ps-0 sm:w-[80%]'>
                        <div className='flex flex-col gap-2'>
                          <div className='skeleton h-4 w-3/4'></div>
                          <div className='skeleton h-3 w-1/2 sm:hidden'></div>
                        </div>
                      </td>
                      <td className='hidden sm:table-cell'>
                        <div className='skeleton h-4 w-16'></div>
                      </td>
                      <td className='hidden sm:table-cell'>
                        <div className='skeleton h-4 w-20'></div>
                      </td>
                    </tr>
                  ))}
                </>
              ) : fileStatus === 'error' ? (
                <tr>
                  <td colSpan={4} className='text-center'>
                    {_('Failed to load files')}
                  </td>
                </tr>
              ) : groupedFiles.size === 0 ? (
                <tr>
                  <td colSpan={4} className='text-center'>
                    <div className='text-base-content/60 py-8'>
                      {searchQuery ? _('No files found') : _('No files uploaded yet')}
                    </div>
                  </td>
                </tr>
              ) : (
                Array.from(groupedFiles.entries()).map(([bookHash, bookFiles]) => {
                  const mainFile = getMainBookFile(bookFiles);
                  const isExpanded = expandedBooks.has(bookHash);
                  const hasMultipleFiles = bookFiles.length > 1;
                  const bookSelected = isBookSelected(bookFiles);
                  const bookPartiallySelected = isBookPartiallySelected(bookFiles);

                  if (!mainFile) return null;

                  return (
                    <React.Fragment key={bookHash}>
                      {/* Main book row */}
                      <tr className='hover'>
                        <td>
                          <div className='flex items-center gap-1'>
                            <label className='inline-flex min-h-11 min-w-11 items-center justify-center'>
                              <span className='sr-only'>
                                {_('Select all files for {{name}}', {
                                  name: getFileName(mainFile.file_key),
                                })}
                              </span>
                              <input
                                type='checkbox'
                                checked={bookSelected}
                                ref={(el) => {
                                  if (el) el.indeterminate = bookPartiallySelected;
                                }}
                                onChange={(e) => handleSelectBook(bookFiles, e.target.checked)}
                                disabled={loading}
                                className='checkbox checkbox-sm'
                              />
                            </label>
                            {hasMultipleFiles && (
                              <button
                                type='button'
                                aria-expanded={isExpanded}
                                aria-label={
                                  isExpanded
                                    ? _('Collapse files for {{name}}', {
                                        name: getFileName(mainFile.file_key),
                                      })
                                    : _('Expand files for {{name}}', {
                                        name: getFileName(mainFile.file_key),
                                      })
                                }
                                onClick={() => toggleBookExpansion(bookHash)}
                                className='btn btn-ghost min-h-11 min-w-11'
                              >
                                {isExpanded ? '−' : '+'}
                              </button>
                            )}
                          </div>
                        </td>
                        <td className='max-w-0 !ps-0 sm:w-[80%]'>
                          <div className='flex flex-col'>
                            <div className='flex items-center gap-2'>
                              <span className='text-base-content block max-w-full truncate font-medium'>
                                {getFileName(mainFile.file_key)}
                              </span>
                              {hasMultipleFiles && (
                                <span className='text-base-content/60 flex-shrink-0 whitespace-nowrap text-xs'>
                                  ({bookFiles.length} {_('files')})
                                </span>
                              )}
                            </div>
                            <span className='text-base-content/60 text-xs sm:hidden'>
                              {formatFileSize(getBookTotalSize(bookFiles))} ·{' '}
                              {formatDate(mainFile.created_at)}
                            </span>
                          </div>
                        </td>
                        <td className='hidden whitespace-nowrap sm:table-cell'>
                          {formatFileSize(getBookTotalSize(bookFiles))}
                        </td>
                        <td className='hidden whitespace-nowrap sm:table-cell'>
                          {formatDate(mainFile.created_at)}
                        </td>
                      </tr>

                      {/* Expanded files (excluding covers unless expanded) */}
                      {isExpanded &&
                        bookFiles.map((file) => (
                          <tr key={file.file_key} className='hover bg-base-200/50'>
                            <td>
                              <div className='pl-4'>
                                <label className='inline-flex min-h-11 min-w-11 items-center justify-center'>
                                  <span className='sr-only'>
                                    {_('Select {{name}}', { name: getFileName(file.file_key) })}
                                  </span>
                                  <input
                                    type='checkbox'
                                    checked={selectedFiles.has(file.file_key)}
                                    onChange={(e) =>
                                      handleSelectFile(file.file_key, e.target.checked)
                                    }
                                    disabled={loading}
                                    className='checkbox checkbox-sm'
                                  />
                                </label>
                              </div>
                            </td>
                            <td className='max-w-0 !ps-0 sm:w-[80%]'>
                              <div className='flex flex-col'>
                                <span className='text-base-content/80 text-xs'>
                                  {getFileName(file.file_key)}
                                </span>
                              </div>
                            </td>
                            <td className='hidden sm:table-cell'>
                              {formatFileSize(file.file_size)}
                            </td>
                            <td className='hidden sm:table-cell'>{formatDate(file.created_at)}</td>
                          </tr>
                        ))}
                    </React.Fragment>
                  );
                })
              )}
            </tbody>
          </table>
        </div>

        {/* Pagination */}
        <div className='border-base-300 flex items-center justify-between border-t p-4'>
          <button
            onClick={() => setCurrentPage((p) => Math.max(1, p - 1))}
            disabled={deleting || pendingSearch || currentPage === 1}
            className='btn btn-sm'
          >
            {_('Previous')}
          </button>
          <span className='text-base-content text-sm'>
            {_('Page {{current}} of {{total}}', { current: currentPage, total: totalPages })}
          </span>
          <button
            onClick={() => setCurrentPage((p) => Math.min(totalPages, p + 1))}
            disabled={deleting || pendingSearch || currentPage === totalPages}
            className='btn btn-sm'
          >
            {_('Next')}
          </button>
        </div>
      </div>

      {/* Confirm Delete Modal */}
      {showConfirmDelete && canDelete && (
        <div
          className={clsx('fixed bottom-0 left-0 right-0 z-50 flex justify-center')}
          style={{
            paddingBottom: `${(safeAreaInsets?.bottom || 0) + 16}px`,
          }}
        >
          <Alert
            title={_('Confirm Deletion')}
            message={_('Are you sure to delete {{count}} selected file(s)?', {
              count: selectedKeys.length,
            })}
            onCancel={() => {
              setShowConfirmDelete(false);
            }}
            onConfirm={() => {
              handleDeleteSelected();
              setShowConfirmDelete(false);
            }}
          />
        </div>
      )}
    </div>
  );
};

export default StorageManager;
