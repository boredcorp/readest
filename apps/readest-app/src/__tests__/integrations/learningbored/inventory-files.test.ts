import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { listFiles, type FileRecord } from '@/libs/storage';
import { updateTransferSession } from '@/integrations/learningbored/transfer-account';
import { buildReaderPermanentStorageKey } from '@/integrations/learningbored/permanent-storage-key';
import { CloudCleanupPending } from '@/integrations/learningbored/cloud-deletion';
import { removeInventoryFiles } from '@/integrations/learningbored/inventory-removal';

vi.mock('@/utils/access', () => ({ getAccessToken: async () => 'fictional' }));
vi.mock('@/services/environment', () => ({ getAPIBaseUrl: () => '/api' }));
vi.mock('@/utils/transfer', () => ({}));
vi.mock('@/integrations/learningbored/upload-session-client', () => ({}));

const owner = '11111111-1111-4111-8111-111111111111';
const other = '22222222-2222-4222-8222-222222222222';
const send = vi.fn<typeof fetch>();
const file = (name: string, hash: string): FileRecord => ({
  file_key: buildReaderPermanentStorageKey(owner, 'Readest/Books/' + hash + '/' + name),
  book_hash: hash,
  file_size: 30,
  created_at: '2026-01-01',
  updated_at: null,
});
const book = file('Café.epub', 'f'.repeat(32));
const cover = file('cover.png', book.book_hash!);
const novel = file('Zebra.pdf', 'a'.repeat(32));
const bookKey = book.file_key;
const coverKey = cover.file_key;

function signIn(id: string) {
  const session = { user: { id }, access_token: 'fictional-' + id };
  localStorage.setItem('user', JSON.stringify(session.user));
  localStorage.setItem('token', session.access_token);
  updateTransferSession(session);
}

beforeEach(() => {
  vi.stubEnv('NEXT_PUBLIC_LEARNINGBORED_DEPLOYMENT_PROFILE', 'private_beta');
  vi.stubGlobal('fetch', send.mockReset());
  signIn(owner);
});

afterEach(() => {
  updateTransferSession(null);
  localStorage.clear();
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
});

describe('private inventory search and sort', () => {
  function pages() {
    // The list endpoint expands each match with related files, including repeated covers.
    send
      .mockResolvedValueOnce(Response.json({ files: [novel, cover], totalPages: 2, total: 3 }))
      .mockResolvedValueOnce(Response.json({ files: [book, cover], totalPages: 2, total: 3 }));
  }

  it.each(['CAFÉ', '.epub', 'Cafe\u0301'])(
    'searches names across pages without sending %s',
    async (search) => {
      pages();
      const result = await listFiles({ search }, owner);
      expect(result.files.map((f) => f.file_key).sort()).toEqual([bookKey, coverKey].sort());
      expect(result.totalPages).toBe(1);
      expect(send).toHaveBeenCalledTimes(2);
      for (const [url] of send.mock.calls) expect(String(url)).not.toContain('search=');
    },
  );

  it.each(['asc', 'desc'] as const)(
    'paginates by displayed book name in %s order',
    async (sortOrder) => {
      pages();
      const result = await listFiles(
        { page: 1, pageSize: 1, sortBy: 'file_key', sortOrder },
        owner,
      );
      expect(result.totalPages).toBe(2);
      expect(result.files.map((f) => f.file_key).sort()).toEqual(
        sortOrder === 'asc' ? [bookKey, coverKey].sort() : [novel.file_key],
      );
    },
  );

  it('rejects a stale page before fetching any more of the inventory', async () => {
    send.mockImplementationOnce(async () => {
      signIn(other);
      return Response.json({ files: [novel], totalPages: 2, total: 3 });
    });
    await expect(listFiles({ search: 'Novel' }, owner)).rejects.toThrow();
    expect(send).toHaveBeenCalledOnce();
  });

  it('does not send private searches if an initiating account was omitted', async () => {
    send.mockResolvedValueOnce(Response.json({ files: [] }));
    await expect(listFiles({ search: 'Zebra' })).rejects.toThrow();
    expect(send).not.toHaveBeenCalled();
  });

  it('retains the ordinary Readest server query', async () => {
    vi.stubEnv('NEXT_PUBLIC_LEARNINGBORED_DEPLOYMENT_PROFILE', undefined);
    vi.stubEnv('NEXT_PUBLIC_LEARNINGBORED_ENABLED', undefined);
    send.mockResolvedValueOnce(Response.json({ files: [novel] }));
    expect((await listFiles({ search: 'Zebra' })).files).toEqual([novel]);
    expect(String(send.mock.calls[0]?.[0])).toContain('search=Zebra');
  });
});

describe('exact private inventory removals', () => {
  const confirmed = vi.fn();
  const receipt = (success: string[], pending: string[] = [], failed: string[] = []) =>
    Response.json(
      {
        success,
        pending,
        failed: failed.map((fileKey) => ({ fileKey, error: 'Unavailable' })),
        deletedCount: success.length,
        pendingCount: pending.length,
        failedCount: failed.length,
      },
      { status: pending.length ? 202 : failed.length ? 207 : 200 },
    );

  beforeEach(() => {
    confirmed.mockClear();
  });

  it('retains pending keys and records only confirmed removals', async () => {
    send.mockResolvedValueOnce(receipt([coverKey], [bookKey]));
    await expect(removeInventoryFiles(owner, [coverKey, bookKey], confirmed)).rejects.toThrow(
      CloudCleanupPending,
    );
    expect(confirmed).toHaveBeenCalledExactlyOnceWith(coverKey, false);
    expect(JSON.parse(String(send.mock.calls[0]?.[1]?.body))).toEqual({
      fileKeys: [coverKey, bookKey],
    });
    send.mockResolvedValueOnce(receipt([bookKey]));
    await removeInventoryFiles(owner, [bookKey], confirmed);
    expect(confirmed).toHaveBeenLastCalledWith(bookKey, false);
    expect(JSON.parse(String(send.mock.calls[1]?.[1]?.body))).toEqual({ fileKeys: [bookKey] });
  });

  it('retains failures independently of confirmed removals', async () => {
    send.mockResolvedValueOnce(receipt([coverKey], [], [bookKey]));
    await expect(removeInventoryFiles(owner, [coverKey, bookKey], confirmed)).rejects.toThrow(
      'File deletion failed',
    );
    expect(confirmed).toHaveBeenCalledExactlyOnceWith(coverKey, false);
  });

  it('blocks foreign keys before dispatch and late responses after an account switch', async () => {
    await expect(
      removeInventoryFiles(owner, [bookKey.replace(owner, other)], confirmed),
    ).rejects.toThrow();
    expect(send).not.toHaveBeenCalled();
    send.mockImplementationOnce(async () => {
      signIn(other);
      return receipt([bookKey]);
    });
    await expect(removeInventoryFiles(owner, [bookKey], confirmed)).rejects.toThrow();
    expect(confirmed).not.toHaveBeenCalled();
  });

  it('rejects missing, contradictory, substituted and mismatched receipts', async () => {
    for (const response of [
      receipt([]),
      receipt([bookKey], [bookKey]),
      receipt([coverKey]),
      Response.json({
        success: [bookKey],
        remainingBookHashes: ['unrelated'],
        failed: [],
        failedCount: 0,
        deletedCount: 1,
      }),
      Response.json({ success: [bookKey], failed: [], failedCount: 0, deletedCount: 2 }),
      Response.json(
        { success: [bookKey], failed: [], failedCount: 0, deletedCount: 1 },
        { status: 202 },
      ),
    ]) {
      send.mockResolvedValueOnce(response);
      await expect(removeInventoryFiles(owner, [bookKey], confirmed)).rejects.toThrow();
    }
    expect(confirmed).not.toHaveBeenCalled();
  });
});
