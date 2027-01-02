import { getAPIBaseUrl, isWebAppPlatform } from '@/services/environment';
import { AppService } from '@/types/system';
import { getUserID } from '@/utils/access';
import { fetchWithAuth, FetchResponseError } from '@/utils/fetch';
import { getLearningBoredPrivateBetaPolicy } from '@/integrations/learningbored/private-beta-policy';
import { buildReaderPermanentStorageKey } from '@/integrations/learningbored/permanent-storage-key';
import { listInventoryByName } from '@/integrations/learningbored/storage-inventory';
import { uploadPrivateReaderFile } from '@/integrations/learningbored/upload-session-client';
import { requireTransferOwner } from '@/integrations/learningbored/transfer-account';
import { type Download, writeDownload } from '@/integrations/learningbored/download-removal';
import {
  tauriUpload,
  tauriDownload,
  webUpload,
  webDownload,
  ProgressHandler,
  ProgressPayload,
} from '@/utils/transfer';

const API_ENDPOINTS = {
  upload: getAPIBaseUrl() + '/storage/upload',
  download: getAPIBaseUrl() + '/storage/download',
  delete: getAPIBaseUrl() + '/storage/delete',
  stats: getAPIBaseUrl() + '/storage/stats',
  list: getAPIBaseUrl() + '/storage/list',
  purge: getAPIBaseUrl() + '/storage/purge',
};

const buildPermanentFileKey = (userId: string, relativePath: string) =>
  getLearningBoredPrivateBetaPolicy().active
    ? buildReaderPermanentStorageKey(userId, relativePath)
    : `${userId}/${relativePath}`;

export const createProgressHandler = (
  totalFiles: number,
  completedFilesRef: { count: number },
  onProgress?: ProgressHandler,
) => {
  return (progress: ProgressPayload) => {
    const fileProgress = progress.progress / progress.total;
    const overallProgress = ((completedFilesRef.count + fileProgress) / totalFiles) * 100;

    if (onProgress) {
      onProgress({
        progress: overallProgress,
        total: 100,
        transferSpeed: progress.transferSpeed,
      });
    }
  };
};

export const uploadFile = async (
  file: File,
  fileFullPath: string,
  onProgress?: ProgressHandler,
  bookHash?: string,
  temp = false,
  owner?: string,
  signal?: AbortSignal,
) => {
  try {
    if (getLearningBoredPrivateBetaPolicy().active) {
      if (temp) throw new Error('Temporary public storage is unavailable.');
      await uploadPrivateReaderFile(
        API_ENDPOINTS.upload,
        file,
        onProgress,
        bookHash,
        owner,
        signal,
      );
      return undefined;
    }
    const response = await fetchWithAuth(API_ENDPOINTS.upload, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({
        fileName: file.name,
        fileSize: file.size,
        bookHash,
        temp,
      }),
    });

    const { uploadUrl, downloadUrl }: { uploadUrl: string; downloadUrl?: string } =
      await response.json();
    if (isWebAppPlatform()) {
      await webUpload(file, uploadUrl, onProgress);
    } else {
      await tauriUpload(uploadUrl, fileFullPath, 'PUT', onProgress);
    }
    return temp ? downloadUrl : undefined;
  } catch (error) {
    signal?.throwIfAborted();
    console.error('File upload failed.');
    if (error instanceof Error) {
      throw error;
    }
    throw new Error('File upload failed');
  }
};

export const batchGetDownloadUrls = async (
  files: { lfp: string; cfp: string }[],
  owner?: string,
) => {
  try {
    const userId = owner ?? (await getUserID());
    if (!userId) {
      throw new Error('Not authenticated');
    }
    const filePaths = files.map((file) => file.cfp);
    const fileKeys = filePaths.map((path) => buildPermanentFileKey(userId, path));
    const response = await fetchWithAuth(
      `${API_ENDPOINTS.download}`,
      {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({ fileKeys }),
      },
      owner,
    );

    const { downloadUrls } = await response.json();
    return files.map((file) => {
      const fileKey = buildPermanentFileKey(userId, file.cfp);
      return {
        lfp: file.lfp,
        cfp: file.cfp,
        downloadUrl: downloadUrls[fileKey],
      };
    });
  } catch {
    console.error('Batch get download URLs failed.');
    throw new Error('Batch get download URLs failed');
  }
};

type DownloadFileParams = {
  owner?: string;
  download?: Download;
  appService: AppService;
  dst: string;
  cfp: string;
  url?: string;
  headers?: Record<string, string>;
  singleThreaded?: boolean;
  skipSslVerification?: boolean;
  onProgress?: ProgressHandler;
};

export const downloadFile = async ({
  owner,
  download,
  appService,
  dst,
  cfp,
  url,
  headers,
  singleThreaded,
  skipSslVerification,
  onProgress,
}: DownloadFileParams) => {
  try {
    download?.check();
    let downloadUrl = url;
    if (!downloadUrl) {
      const userId = owner ?? (await getUserID());
      if (!userId) {
        throw new Error('Not authenticated');
      }
      const fileKey = buildPermanentFileKey(userId, cfp);
      const response = await fetchWithAuth(
        `${API_ENDPOINTS.download}?fileKey=${encodeURIComponent(fileKey)}`,
        {
          method: 'GET',
          signal: download?.signal,
        },
        owner,
      );

      const { downloadUrl: url } = await response.json();
      downloadUrl = url;
    }

    if (!downloadUrl) {
      throw new Error('No download URL available');
    }

    if (owner) requireTransferOwner(owner);
    download?.check();
    if (isWebAppPlatform()) {
      const { headers: responseHeaders, blob } = await webDownload(
        downloadUrl,
        onProgress,
        headers,
        download?.signal,
      );
      download?.check();
      const bytes = await blob.arrayBuffer();
      if (owner) requireTransferOwner(owner);
      await writeDownload(
        download,
        () => appService.writeFile(dst, 'None', bytes, download?.signal),
        () => appService.deleteFile(dst, 'None'),
      );
      return responseHeaders;
    } else {
      return await writeDownload(download, () =>
        tauriDownload(
          downloadUrl,
          dst,
          onProgress,
          headers,
          undefined,
          singleThreaded,
          skipSslVerification,
        ),
      );
    }
  } catch (error) {
    download?.signal?.throwIfAborted();
    console.error('File download failed.');
    throw error;
  }
};

export const deleteFile = async (
  filePath: string,
  owner?: string,
  scope: 'fileKey' | 'bookFileKey' = 'fileKey',
) => {
  try {
    const userId = owner ?? (await getUserID());
    if (!userId) {
      throw new Error('Not authenticated');
    }

    const fileKey = buildPermanentFileKey(userId, filePath);
    const response = await fetchWithAuth(
      `${API_ENDPOINTS.delete}?${scope}=${encodeURIComponent(fileKey)}`,
      {
        method: 'DELETE',
      },
      owner,
    );
    if (owner) {
      const { state } = await response.json();
      if (response.status === 200 && state === 'deleted') return 'deleted' as const;
      if (response.status === 202 && state === 'cleanup_pending') return 'cleanup_pending' as const;
      throw new Error('Invalid deletion receipt.');
    }
    return undefined;
  } catch (error) {
    // An absent exact key settles an optional cover. Whole-book removal
    // needs an explicit receipt for all filenames even if the first is absent.
    if (
      owner &&
      scope === 'fileKey' &&
      error instanceof FetchResponseError &&
      error.status === 404 &&
      error.message === 'File not found.'
    ) {
      return 'deleted' as const;
    }
    console.error('File deletion failed.');
    throw new Error('File deletion failed');
  }
};

export interface StorageStats {
  totalFiles: number;
  totalSize: number;
  usage: number;
  quota: number;
  usagePercentage: number;
  byBookHash: Array<{
    bookHash: string | null;
    fileCount: number;
    totalSize: number;
  }>;
}

export const getStorageStats = async (owner?: string): Promise<StorageStats> => {
  try {
    const response = await fetchWithAuth(
      API_ENDPOINTS.stats,
      {
        method: 'GET',
      },
      owner,
    );

    return await response.json();
  } catch {
    console.error('Get storage stats failed.');
    throw new Error('Get storage stats failed');
  }
};

export interface FileRecord {
  file_key: string;
  file_size: number;
  book_hash: string | null;
  created_at: string;
  updated_at: string | null;
}

export interface ListFilesParams {
  page?: number;
  pageSize?: number;
  sortBy?: 'created_at' | 'updated_at' | 'file_size' | 'file_key';
  sortOrder?: 'asc' | 'desc';
  bookHash?: string;
  search?: string;
}

export interface ListFilesResponse {
  files: FileRecord[];
  total: number;
  page: number;
  pageSize: number;
  totalPages: number;
}

export const listFiles = async (
  params?: ListFilesParams,
  owner?: string,
): Promise<ListFilesResponse> => {
  if (!owner && getLearningBoredPrivateBetaPolicy().active) {
    throw new Error('Private inventory requires an active account.');
  }
  if (owner && (params?.search || params?.sortBy === 'file_key')) {
    return listInventoryByName(owner, params, listFilesPage);
  }
  return listFilesPage(params, owner);
};

const listFilesPage = async (
  params?: ListFilesParams,
  owner?: string,
): Promise<ListFilesResponse> => {
  try {
    const queryParams = new URLSearchParams();

    if (params?.page) queryParams.set('page', params.page.toString());
    if (params?.pageSize) queryParams.set('pageSize', params.pageSize.toString());
    if (params?.sortBy) queryParams.set('sortBy', params.sortBy);
    if (params?.sortOrder) queryParams.set('sortOrder', params.sortOrder);
    if (params?.bookHash) queryParams.set('bookHash', params.bookHash);
    if (params?.search) queryParams.set('search', params.search);

    const url = queryParams.toString()
      ? `${API_ENDPOINTS.list}?${queryParams.toString()}`
      : API_ENDPOINTS.list;

    const response = await fetchWithAuth(
      url,
      {
        method: 'GET',
      },
      owner,
    );

    return await response.json();
  } catch {
    console.error('List files failed.');
    throw new Error('List files failed');
  }
};

interface PurgeFilesResult {
  success: string[];
  remainingBookHashes?: string[];
  pending?: string[];
  pendingCount?: number;
  failed: Array<{ fileKey: string; error: string }>;
  deletedCount: number;
  failedCount: number;
}

export const purgeFiles = async (
  filePathsOrKeys: string[],
  isFileKeys = false,
  owner?: string,
): Promise<PurgeFilesResult> => {
  try {
    let fileKeys: string[];

    if (isFileKeys) {
      fileKeys = filePathsOrKeys;
    } else {
      const userId = owner ?? (await getUserID());
      if (!userId) {
        throw new Error('Not authenticated');
      }
      fileKeys = filePathsOrKeys.map((path) => buildPermanentFileKey(userId, path));
    }

    const response = await fetchWithAuth(
      API_ENDPOINTS.purge,
      {
        method: 'DELETE',
        headers: {
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({ fileKeys }),
      },
      owner,
    );

    const result: PurgeFilesResult = await response.json();
    if (owner && response.status !== (result.pendingCount ? 202 : result.failedCount ? 207 : 200)) {
      throw new Error('Invalid inventory removal status.');
    }
    return result;
  } catch {
    console.error('Purge files failed.');
    throw new Error('Purge files failed');
  }
};
