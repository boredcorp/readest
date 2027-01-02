import { beforeEach, describe, expect, it, vi } from 'vitest';
import { buildReaderPermanentStorageKey } from '@/integrations/learningbored/permanent-storage-key';
const mocks = vi.hoisted(() => ({ rpc: vi.fn(), deleteObject: vi.fn(), abort: vi.fn() }));
vi.mock('@/utils/supabase', () => ({ createSupabaseAdminClient: () => ({ rpc: mocks.rpc }) }));
vi.mock('@/integrations/learningbored/upload-session-server', () => ({
  createReaderUploadService: () => ({ abort: mocks.abort }),
  deletePrivateReaderObject: mocks.deleteObject,
  ReaderUploadError: class ReaderUploadError extends Error {
    constructor(
      readonly status: number,
      message: string,
    ) {
      super(message);
    }
  },
}));
import { deletePrivateReaderFile as removeFile } from '@/integrations/learningbored/file-deletion';

const deletePrivateReaderFile = (owner: string, key: string) => removeFile(owner, key, 'fixture');

const owner = '11111111-1111-4111-8111-111111111111';
const id = '22222222-2222-4222-8222-222222222222';
const attemptId = '33333333-3333-4333-8333-333333333333';
const objectKey = `${owner}/book_attempt`;
const fileKey = `${owner}/book`;
const missing = { data: null, error: { code: 'LB005' } };
const outstanding = { id, userId: owner, fileKey, state: 'unknown', pendingKind: 'complete' };
const cover = buildReaderPermanentStorageKey(owner, `Readest/Books/${'a'.repeat(32)}/cover.png`);
const uploading = {
  id,
  userId: owner,
  fileKey: cover,
  objectKey: cover + '_' + id.replaceAll('-', ''),
  state: 'uploading',
  providerUploadId: 'private-id',
  pendingKind: null,
  completed: false,
};
const empty = { data: [], count: 0, error: null };
const sessionPage = (session: object) => ({ data: [session], count: 1, error: null });

function missingFileThen(sessions: unknown) {
  return mocks.rpc.mockReset().mockResolvedValueOnce(missing).mockResolvedValueOnce(sessions);
}

describe('private Reader ordinary file deletion receipts', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.abort.mockResolvedValue({ ...uploading, state: 'deleted' });
    mocks.rpc.mockResolvedValueOnce({ data: { attemptId, sessionId: id, objectKey }, error: null });
    mocks.rpc.mockResolvedValue({ data: true, error: null });
    mocks.deleteObject.mockResolvedValue(undefined);
  });
  it('commits the owner-scoped journal before exact-key DELETE and waits for a durable receipt', async () => {
    mocks.deleteObject.mockImplementation(async () => {
      expect(mocks.rpc).toHaveBeenCalledExactlyOnceWith('learningbored_begin_reader_file_delete', {
        p_user_id: owner,
        p_file_key: `${owner}/book`,
      });
    });
    expect(await deletePrivateReaderFile(owner, `${owner}/book`)).toBe(true);
    expect(mocks.deleteObject).toHaveBeenCalledWith(objectKey);
    expect(mocks.rpc).toHaveBeenLastCalledWith('learningbored_record_reader_file_delete', {
      p_user_id: owner,
      p_attempt_id: attemptId,
      p_success: true,
    });
  });
  it('keeps a lost response pending and records only unknown for that attempt', async () => {
    mocks.deleteObject.mockRejectedValue(new Error('response lost'));
    expect(await deletePrivateReaderFile(owner, `${owner}/book`)).toBe(false);
    expect(mocks.rpc).toHaveBeenLastCalledWith('learningbored_record_reader_file_delete', {
      p_user_id: owner,
      p_attempt_id: attemptId,
      p_success: false,
    });
    expect(mocks.deleteObject).toHaveBeenCalledTimes(1);
  });
  it('does not claim success if the positive receipt is not durably recorded', async () => {
    mocks.rpc.mockResolvedValue({ data: null, error: { code: '08006' } });
    expect(await deletePrivateReaderFile(owner, `${owner}/book`)).toBe(false);
  });
  it('retains the legacy capability hold even after an exact-key positive delete', async () => {
    mocks.rpc.mockResolvedValue({ data: false, error: null });
    expect(await deletePrivateReaderFile(owner, `${owner}/book`)).toBe(false);
  });
  it('aborts an interrupted cover upload, checks for a new obligation and rechecks publication', async () => {
    missingFileThen(sessionPage(uploading))
      .mockResolvedValueOnce(empty)
      .mockResolvedValueOnce(missing);
    await expect(deletePrivateReaderFile(owner, cover)).resolves.toBe(true);
    expect(mocks.abort).toHaveBeenCalledExactlyOnceWith(owner, id);
    expect(mocks.rpc.mock.calls.map(([name]) => name)).toEqual([
      'learningbored_begin_reader_file_delete',
      'learningbored_reader_upload_cleanup_sessions',
      'learningbored_reader_upload_cleanup_sessions',
      'learningbored_begin_reader_file_delete',
    ]);
    expect(mocks.deleteObject).not.toHaveBeenCalled();
  });
  it.each([
    { pendingKind: 'part' },
    { state: 'unknown' },
    { state: 'cleanup_pending' },
    { completed: true },
    { providerUploadId: null },
    { objectKey: 'other/book' },
  ])('does not abort an unsafe upload %#', async (patch) => {
    missingFileThen(sessionPage({ ...uploading, ...patch }));
    await expect(deletePrivateReaderFile(owner, cover)).resolves.toBe(false);
    expect(mocks.abort).not.toHaveBeenCalled();
    expect(mocks.deleteObject).not.toHaveBeenCalled();
  });
  it('settles an undispatched reservation and deletes a file that published during reconciliation', async () => {
    const open = { ...uploading, state: 'open', providerUploadId: null };
    const replacement = { attemptId, sessionId: attemptId, objectKey: cover + '_replacement' };
    mocks.abort.mockResolvedValueOnce({ ...open, state: 'deleted' });
    missingFileThen(sessionPage(open))
      .mockResolvedValueOnce(empty)
      .mockResolvedValueOnce({ data: replacement, error: null })
      .mockResolvedValueOnce({ data: true, error: null });
    await expect(deletePrivateReaderFile(owner, cover)).resolves.toBe(true);
    expect(mocks.abort).toHaveBeenCalledExactlyOnceWith(owner, id);
    expect(mocks.deleteObject).toHaveBeenCalledExactlyOnceWith(replacement.objectKey);
  });
  it.each(['lost', 'unknown', 'mismatched', 'replaced'])(
    'keeps cleanup pending on a %s abort receipt or session',
    async (outcome) => {
      if (outcome === 'lost') mocks.abort.mockRejectedValueOnce(new Error('lost'));
      if (outcome === 'unknown')
        mocks.abort.mockResolvedValueOnce({ ...uploading, state: 'unknown' });
      if (outcome === 'mismatched')
        mocks.abort.mockResolvedValueOnce({ ...uploading, id: attemptId, state: 'deleted' });
      missingFileThen(sessionPage(uploading)).mockResolvedValueOnce(
        outcome === 'replaced' ? sessionPage({ ...uploading, id: attemptId }) : empty,
      );
      await expect(deletePrivateReaderFile(owner, cover)).resolves.toBe(false);
      expect(mocks.abort).toHaveBeenCalledExactlyOnceWith(owner, id);
      expect(mocks.deleteObject).not.toHaveBeenCalled();
    },
  );
  it('keeps an unpublished upload pending even when the file row is missing', async () => {
    missingFileThen({ data: [outstanding], count: 1, error: null });
    expect(await deletePrivateReaderFile(owner, fileKey)).toBe(false);
    expect(mocks.rpc).toHaveBeenLastCalledWith(
      'learningbored_reader_upload_cleanup_sessions',
      { p_user_id: owner },
      { count: 'exact' },
    );
    expect(mocks.deleteObject).not.toHaveBeenCalled();
  });
  it('confirms absence only after rechecking the file, allowing unrelated sessions', async () => {
    missingFileThen({
      data: [{ ...outstanding, fileKey: `${owner}/book2` }],
      count: 1,
      error: null,
    }).mockResolvedValueOnce(missing);
    await expect(deletePrivateReaderFile(owner, fileKey)).rejects.toMatchObject({
      status: 404,
      message: 'File not found.',
    });
    expect(mocks.rpc).toHaveBeenCalledTimes(3);
    expect(mocks.rpc).toHaveBeenLastCalledWith('learningbored_begin_reader_file_delete', {
      p_user_id: owner,
      p_file_key: fileKey,
    });
    expect(mocks.deleteObject).not.toHaveBeenCalled();
  });
  it('removes a file published between first admission and the outstanding session check', async () => {
    missingFileThen({ data: [], count: 0, error: null })
      .mockResolvedValueOnce({ data: { attemptId, sessionId: id, objectKey }, error: null })
      .mockResolvedValueOnce({ data: true, error: null });
    expect(await deletePrivateReaderFile(owner, fileKey)).toBe(true);
    expect(mocks.deleteObject).toHaveBeenCalledExactlyOnceWith(objectKey);
  });
  it.each([
    missing,
    { data: [], count: null, error: null },
    { data: [], count: 1, error: null },
    { data: [{ id }], count: 1, error: null },
    { data: [{ ...outstanding, userId: attemptId }], count: 1, error: null },
    { data: [{ ...outstanding, fileKey: `${attemptId}/book` }], count: 1, error: null },
  ])('refuses incomplete or invalid session evidence %#', async (sessions) => {
    missingFileThen(sessions);
    await expect(deletePrivateReaderFile(owner, fileKey)).rejects.toMatchObject({ status: 503 });
    expect(mocks.rpc).toHaveBeenCalledTimes(2);
    expect(mocks.deleteObject).not.toHaveBeenCalled();
  });
  it('never dispatches a provider key outside the owner prefix', async () => {
    mocks.rpc.mockReset().mockResolvedValue({
      data: { attemptId, sessionId: id, objectKey: 'other/book' },
      error: null,
    });
    await expect(deletePrivateReaderFile(owner, `${owner}/book`)).rejects.toThrow('identity');
    expect(mocks.deleteObject).not.toHaveBeenCalled();
  });
});
