import { z } from 'zod';
import { createSupabaseAdminClient } from '@/utils/supabase';
import { clearRemovedBackup } from './backup-state';
import { deletePrivateReaderObject, ReaderUploadError } from './upload-session-server';

const admissionSchema = z.object({
  attemptId: z.string().uuid(),
  sessionId: z.string().uuid().nullable(),
  objectKey: z.string().min(1),
});

const outstandingUploads = z.array(
  z.object({
    userId: z.string().uuid(),
    fileKey: z.string().regex(/^[^/]+\/[A-Za-z0-9_-]+$/u),
  }),
);

/** Hide the file and retain its exact remote identity before any DELETE can leave the service. */
export async function deletePrivateReaderFile(
  userId: string,
  fileKey: string,
  token: string,
): Promise<boolean> {
  const supabase = createSupabaseAdminClient();
  const admit = () =>
    supabase.rpc('learningbored_begin_reader_file_delete', {
      p_user_id: userId,
      p_file_key: fileKey,
    });
  let admission = await admit();
  if (admission.error?.code === 'LB005') {
    // A file row only exists after publication. An interrupted upload can still publish later.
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
    if (uploads.data.some((s) => s.fileKey === fileKey)) return false;
    // Finalization can replace the obligation with a file between the two reads.
    admission = await admit();
  }
  if (admission.error) {
    if (admission.error.code === 'LB005') {
      // The first attempt may have removed the object but lost the metadata update.
      if (!(await clearRemovedBackup(userId, fileKey, token))) return false;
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
  return clearRemovedBackup(userId, fileKey, token);
}
