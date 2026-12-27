import { z } from 'zod';
import { createSupabaseAdminClient } from '@/utils/supabase';
import { clearRemovedBackup } from './backup-state';
import { readerBookFilePrefix, readerPermanentFile } from './permanent-storage-key';
import {
  createReaderUploadService,
  deletePrivateReaderObject,
  ReaderUploadError,
} from './upload-session-server';

const admissionSchema = z.object({
  attemptId: z.string().uuid(),
  sessionId: z.string().uuid().nullable(),
  objectKey: z.string().min(1),
});

const outstandingUploads = z.array(
  z
    .object({
      userId: z.string().uuid(),
      fileKey: z.string().regex(/^[^/]+\/[A-Za-z0-9_-]+$/u),
    })
    .passthrough(),
);

const abortable = z
  .object({
    id: z.string().uuid(),
    objectKey: z.string(),
    pendingKind: z.null(),
    completed: z.literal(false),
  })
  .and(
    z.discriminatedUnion('state', [
      z.object({ state: z.literal('open'), providerUploadId: z.null() }),
      z.object({ state: z.literal('uploading'), providerUploadId: z.string().min(1) }),
    ]),
  );

async function pendingUploads(
  supabase: ReturnType<typeof createSupabaseAdminClient>,
  userId: string,
) {
  const sessions = await supabase.rpc(
    'learningbored_reader_upload_cleanup_sessions',
    { p_user_id: userId },
    { count: 'exact' },
  );
  const uploads = outstandingUploads.safeParse(sessions.data);
  if (
    sessions.error ||
    !uploads.success ||
    sessions.count !== uploads.data.length ||
    uploads.data.some((s) => s.userId !== userId || !s.fileKey.startsWith(`${userId}/`))
  )
    throw new ReaderUploadError(503, 'File deletion state is unavailable.');
  return uploads.data;
}

// An interrupted browser may never resume a multipart upload. Explicit removal
// can settle it between requests. The journal serializes abort admission with
// every part and finalization, and rejects any unresolved provider mutation.
async function settleUploads(
  supabase: ReturnType<typeof createSupabaseAdminClient>,
  userId: string,
  matches: (key: string) => boolean,
) {
  const targets = async () =>
    (await pendingUploads(supabase, userId)).filter((upload) => matches(upload.fileKey));
  const uploads = await targets();
  if (!uploads.length) return 'absent';
  let pending = false;
  for (const upload of uploads) {
    const parsed = abortable.safeParse(upload);
    if (
      !parsed.success ||
      parsed.data.objectKey !== upload.fileKey + '_' + parsed.data.id.replaceAll('-', '')
    ) {
      pending = true;
      continue;
    }
    try {
      const { id, objectKey } = parsed.data;
      const receipt = await createReaderUploadService().abort(userId, id);
      if (
        receipt.state !== 'deleted' ||
        receipt.pendingKind !== null ||
        receipt.id !== id ||
        receipt.userId !== userId ||
        receipt.fileKey !== upload.fileKey ||
        receipt.objectKey !== objectKey
      )
        pending = true;
    } catch {
      pending = true;
    }
  }
  // A new upload can reserve the same key as soon as the abort settles.
  return pending || (await targets()).length ? 'pending' : 'aborted';
}

/** Hide the file and retain its exact remote identity before any DELETE can leave the service. */
export async function deletePrivateReaderFile(
  userId: string,
  fileKey: string,
  token: string,
  remainingBookHashes?: Set<string>,
): Promise<boolean> {
  const supabase = createSupabaseAdminClient();
  const admit = () =>
    supabase.rpc('learningbored_begin_reader_file_delete', {
      p_user_id: userId,
      p_file_key: fileKey,
    });
  let admission = await admit();
  let aborted = false;
  if (admission.error?.code === 'LB005') {
    // A file row only exists after publication. An interrupted upload can still publish later.
    const outcome = await settleUploads(supabase, userId, (key) => key === fileKey);
    if (outcome === 'pending') return false;
    aborted = outcome === 'aborted';
    // Finalization can replace the obligation with a file between the two reads.
    admission = await admit();
  }
  if (admission.error) {
    if (admission.error.code === 'LB005') {
      // The first attempt may have removed the object but lost the metadata update.
      if (!(await clearRemovedBackup(userId, fileKey, token, remainingBookHashes))) return false;
      if (aborted) return true;
      throw new ReaderUploadError(404, 'File not found.');
    }
    throw new ReaderUploadError(503, 'File deletion state is unavailable.');
  }
  const attempt = admissionSchema.parse(admission.data);
  if (!attempt.objectKey.startsWith(`${userId}/`))
    throw new ReaderUploadError(503, 'File deletion identity is invalid.');
  const receipt = (success: boolean) =>
    supabase.rpc('learningbored_record_reader_file_delete', {
      p_user_id: userId,
      p_attempt_id: attempt.attemptId,
      p_success: success,
    });
  try {
    await deletePrivateReaderObject(attempt.objectKey);
    const result = await receipt(true);
    if (result.error || result.data !== true) return false;
  } catch {
    // A timeout or failed receipt cannot prove that the provider did not process the request.
    // The already-committed pending row remains a barrier even if recording unknown also fails.
    await Promise.resolve(receipt(false)).catch(() => undefined);
    return false;
  }
  return clearRemovedBackup(userId, fileKey, token, remainingBookHashes);
}

/** Library removal includes other filenames for the same book. Covers have a separate receipt. */
export async function deletePrivateReaderBookFiles(
  userId: string,
  bookFileKey: string,
  token: string,
): Promise<boolean> {
  const source = readerPermanentFile(userId, bookFileKey);
  if (!source?.hash || source.name === 'cover.png') {
    throw new ReaderUploadError(400, 'Invalid Reader book file.');
  }
  const hash = source.hash;
  const prefix = readerBookFilePrefix(userId, hash);
  const supabase = createSupabaseAdminClient();
  const isBookCopy = (key: string) => {
    const file = readerPermanentFile(userId, key);
    if (!file) throw new ReaderUploadError(503, 'Book file identity is unavailable.');
    return file.hash === hash && file.name !== 'cover.png';
  };
  const inventory = async () => {
    // Include hidden rows so an interrupted deletion resumes against the same object.
    const { data, error, count } = await supabase
      .from('files')
      .select('file_key', { count: 'exact' })
      .eq('user_id', userId)
      .like('file_key', prefix + '%');
    if (error || !data || count !== data.length) {
      throw new ReaderUploadError(503, 'Book file inventory is unavailable.');
    }
    return data.map((row) => row.file_key).filter(isBookCopy);
  };
  let pending = false;
  for (const key of await inventory()) {
    try {
      if (!(await deletePrivateReaderFile(userId, key, token))) pending = true;
    } catch (error) {
      // Another removal may have settled this exact key after the inventory read.
      if (!(error instanceof ReaderUploadError && error.status === 404)) throw error;
    }
  }
  if ((await settleUploads(supabase, userId, isBookCopy)) === 'pending' || pending) return false;
  // Publication can replace an outstanding upload with a new filename between reads.
  if ((await inventory()).length) return false;
  return clearRemovedBackup(userId, bookFileKey, token);
}
