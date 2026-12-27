import { beforeEach, describe, expect, it, vi } from 'vitest';
import { deletePrivateReaderBookFiles } from '@/integrations/learningbored/file-deletion';
import { buildReaderPermanentStorageKey } from '@/integrations/learningbored/permanent-storage-key';

const mocks = vi.hoisted(() => ({
  rpc: vi.fn(),
  inventory: vi.fn(),
  remove: vi.fn(),
  abort: vi.fn(),
  clearBackup: vi.fn(),
}));
vi.mock('@/utils/supabase', () => ({
  createSupabaseAdminClient: () => ({
    rpc: mocks.rpc,
    from: (table: string) => ({
      select: (fields: string, options: unknown) => ({
        eq: (field: string, user: string) => ({
          like: (key: string, pattern: string) =>
            mocks.inventory(table, fields, options, field, user, key, pattern),
        }),
      }),
    }),
  }),
}));
vi.mock('@/integrations/learningbored/backup-state', () => ({
  clearRemovedBackup: mocks.clearBackup,
}));
vi.mock('@/integrations/learningbored/upload-session-server', () => ({
  createReaderUploadService: () => ({ abort: mocks.abort }),
  deletePrivateReaderObject: mocks.remove,
  ReaderUploadError: class extends Error {
    constructor(
      readonly status: number,
      message: string,
    ) {
      super(message);
    }
  },
}));

const owner = '11111111-1111-4111-8111-111111111111';
const other = '22222222-2222-4222-8222-222222222222';
const hash = 'a'.repeat(32);
const key = (name: string, user = owner, id = hash) =>
  buildReaderPermanentStorageKey(user, `Readest/Books/${id}/${name}`);
const first = key('First.pdf');
const second = key('Second.pdf');
const cover = key('cover.png');
const unrelated = key('Third.pdf', owner, 'b'.repeat(32));
const remove = (fileKey = first) => deletePrivateReaderBookFiles(owner, fileKey, 'fixture');
const files = new Set<string>();
const outstanding = new Set<string>();
const attempts = new Map<string, string>();

describe('whole-book private cloud removal', () => {
  beforeEach(() => {
    vi.resetAllMocks();
    files.clear();
    attempts.clear();
    outstanding.clear();
    for (const file of [first, second, unrelated, cover]) files.add(file);
    mocks.clearBackup.mockResolvedValue(true);
    mocks.inventory.mockImplementation((table, fields, options, field, user, column, pattern) => {
      expect([table, fields, options, field, user, column]).toEqual([
        'files',
        'file_key',
        { count: 'exact' },
        'user_id',
        owner,
        'file_key',
      ]);
      expect(pattern.endsWith('%')).toBe(true);
      const data = [...files]
        .filter((k) => k.startsWith(pattern.slice(0, -1)))
        .map((file_key) => ({ file_key }));
      return { data, count: data.length, error: null };
    });
    mocks.rpc.mockImplementation((name: string, args: Record<string, string>) => {
      expect(args['p_user_id']).toBe(owner);
      if (name === 'learningbored_reader_upload_cleanup_sessions') {
        const data = [...outstanding].map((fileKey) => ({ userId: owner, fileKey }));
        return { data, count: data.length, error: null };
      }
      if (name === 'learningbored_begin_reader_file_delete') {
        const fileKey = args['p_file_key']!;
        if (!files.has(fileKey)) return { error: { code: 'LB005' } };
        const attemptId = crypto.randomUUID();
        attempts.set(attemptId, fileKey);
        return { data: { attemptId, sessionId: other, objectKey: fileKey + '_storage' } };
      }
      expect(name).toBe('learningbored_record_reader_file_delete');
      if (args['p_success']) files.delete(attempts.get(args['p_attempt_id']!)!);
      return { data: args['p_success'] };
    });
  });

  it('settles both names using exact receipts, leaving the cover and other books alone', async () => {
    await expect(remove()).resolves.toBe(true);
    expect([...files]).toEqual([unrelated, cover]);
    expect(mocks.remove.mock.calls.flat()).toEqual([first + '_storage', second + '_storage']);
    expect(mocks.clearBackup).toHaveBeenCalledWith(owner, first, 'fixture');
    await expect(remove()).resolves.toBe(true);
    expect(mocks.remove).toHaveBeenCalledTimes(2);
  });

  it('keeps only the lost receipt pending and resumes after the originally named file is gone', async () => {
    mocks.remove.mockResolvedValueOnce(undefined).mockRejectedValueOnce(new Error('interrupted'));
    await expect(remove()).resolves.toBe(false);
    expect([...files]).toEqual([second, unrelated, cover]);
    await expect(remove()).resolves.toBe(true);
    expect(mocks.remove.mock.calls.flat()).toEqual([
      first + '_storage',
      second + '_storage',
      second + '_storage',
    ]);
  });

  it('includes Unicode names and keeps the backup marker update retryable without another delete', async () => {
    const renamed = key('Σχήμα 参考.pdf');
    files.clear();
    files.add(renamed);
    mocks.clearBackup.mockResolvedValueOnce(false);
    await expect(remove()).resolves.toBe(false);
    await expect(remove()).resolves.toBe(true);
    expect(mocks.remove).toHaveBeenCalledExactlyOnceWith(renamed + '_storage');
  });

  it('settles an interrupted alias after a part without touching another book or the cover', async () => {
    files.clear();
    const sessions = [second, unrelated, cover].map((fileKey) => {
      const id = crypto.randomUUID();
      return {
        userId: owner,
        fileKey,
        id,
        objectKey: fileKey + '_' + id.replaceAll('-', ''),
        state: 'uploading',
        pendingKind: null,
        completed: false,
        nextChunkIndex: 1,
        providerUploadId: 'private-id',
      };
    });
    mocks.rpc
      .mockResolvedValueOnce({ data: sessions, count: sessions.length, error: null })
      .mockResolvedValueOnce({ data: sessions.slice(1), count: 2, error: null });
    mocks.abort.mockResolvedValueOnce({ ...sessions[0], state: 'deleted' });
    await expect(remove()).resolves.toBe(true);
    expect(mocks.abort).toHaveBeenCalledExactlyOnceWith(owner, sessions[0]!.id);
    expect(mocks.remove).not.toHaveBeenCalled();
    expect(mocks.inventory).toHaveBeenCalledTimes(2);
    expect(mocks.clearBackup).toHaveBeenCalledExactlyOnceWith(owner, first, 'fixture');
  });
  it('checks unfinished aliases and a fresh inventory even when no original row remains', async () => {
    files.clear();
    outstanding.add(second);
    await expect(remove()).resolves.toBe(false);
    outstanding.clear();
    outstanding.add(unrelated);
    mocks.inventory.mockImplementationOnce(() => {
      files.add(second);
      return { data: [], count: 0, error: null };
    });
    await expect(remove()).resolves.toBe(false);
    await expect(remove()).resolves.toBe(true);
    expect(mocks.remove).toHaveBeenCalledExactlyOnceWith(second + '_storage');
  });

  it('fails closed on truncated inventory and invalid targets', async () => {
    for (const target of [cover, key('Second.pdf', other), owner + '/invalid']) {
      await expect(remove(target)).rejects.toMatchObject({ status: 400 });
    }
    mocks.inventory.mockResolvedValueOnce({ data: [], count: 1, error: null });
    await expect(remove()).rejects.toMatchObject({ status: 503 });
    mocks.inventory.mockResolvedValueOnce({
      data: [{ file_key: first }, { file_key: key('Other.pdf', other) }],
      count: 2,
      error: null,
    });
    await expect(remove()).rejects.toMatchObject({ status: 503 });
    expect(mocks.remove).not.toHaveBeenCalled();
  });
});
