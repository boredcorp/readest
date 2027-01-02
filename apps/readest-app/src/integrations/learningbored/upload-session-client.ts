import { UPLOAD_CHUNK_BYTES, uploadSessionResponseSchema } from '@learningbored/sdk';
import { fileSha256 } from './file-content';
import { getUserID } from '@/utils/access';
import { fetchWithAuth } from '@/utils/fetch';
import type { ProgressHandler } from '@/utils/transfer';

export class DeletedReaderUpload extends Error {
  constructor() {
    super('This upload was deleted. Choose Upload again to create a new copy.');
  }
}

/** The private-beta browser sends bytes only to its authenticated Reader service. */
export async function uploadPrivateReaderFile(
  endpoint: string,
  file: File,
  onProgress?: ProgressHandler,
  bookHash?: string,
  expectedOwner?: string,
  signal?: AbortSignal,
) {
  const userId = await getUserID();
  if (!userId || (expectedOwner !== undefined && expectedOwner !== userId))
    throw new Error('Not authenticated');
  const send = (url: string, options: RequestInit) => {
    signal?.throwIfAborted();
    return fetchWithAuth(url, { ...options, signal }, userId);
  };
  const sha256 = await fileSha256(file, signal);
  signal?.throwIfAborted();
  const storageKey = `learningbored:reader-upload:${userId}:${sha256}:${file.name}`;
  const uploadId = localStorage.getItem(storageKey) ?? crypto.randomUUID();
  // Retain the caller-chosen id before creation: a lost HTTP response must not create another upload.
  localStorage.setItem(storageKey, uploadId);
  const forgetAttempt = () => {
    if (localStorage.getItem(storageKey) === uploadId) localStorage.removeItem(storageKey);
  };
  const readReceipt = async (response: Response, allowExisting = false) => {
    const receipt = uploadSessionResponseSchema.parse(await response.json());
    // A dispatched request may have landed. Keep the attempt for Retry to reconcile.
    signal?.throwIfAborted();
    if (
      receipt.byteSize !== file.size ||
      (receipt.uploadId !== uploadId && !(allowExisting && receipt.state === 'ready'))
    )
      throw new Error('Unexpected upload session identity.');
    if (receipt.state === 'deleted') {
      forgetAttempt();
      throw new DeletedReaderUpload();
    }
    return receipt;
  };
  const sessionEndpoint = endpoint.replace(/\/upload$/u, `/upload-session/${uploadId}`);
  let response = await send(endpoint, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      uploadId,
      fileName: file.name,
      byteSize: file.size,
      contentType: file.type || 'application/octet-stream',
      sha256,
      ...(bookHash ? { bookHash } : {}),
    }),
  });
  let session = await readReceipt(response, true);
  if (session.state === 'unknown') {
    response = await send(sessionEndpoint, { method: 'GET' });
    session = await readReceipt(response);
  }
  if (session.state === 'unknown' || session.state === 'cleanup_pending')
    throw new Error('This upload is not settled. Contact support before trying again.');
  const started = Date.now();
  while (session.state !== 'ready' && session.nextChunkIndex * UPLOAD_CHUNK_BYTES < file.size) {
    signal?.throwIfAborted();
    const index = session.nextChunkIndex;
    const part = file.slice(
      index * UPLOAD_CHUNK_BYTES,
      Math.min((index + 1) * UPLOAD_CHUNK_BYTES, file.size),
    );
    response = await send(`${sessionEndpoint}/chunks/${index}`, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/octet-stream' },
      body: part,
    });
    session = await readReceipt(response);
    if (session.state !== 'uploading' || session.nextChunkIndex !== index + 1)
      throw new Error('This upload is not settled. Check its status before continuing.');
    const progress = Math.min(session.nextChunkIndex * UPLOAD_CHUNK_BYTES, file.size);
    onProgress?.({
      progress,
      total: file.size,
      transferSpeed: progress / Math.max((Date.now() - started) / 1000, 0.001),
    });
  }
  if (session.state !== 'ready') {
    response = await send(`${sessionEndpoint}/finalize`, { method: 'POST' });
    session = await readReceipt(response);
  }
  if (session.state !== 'ready')
    throw new Error('This upload is not settled. Check its status before continuing.');
  forgetAttempt();
}
