// @vitest-environment node
import { NextRequest } from 'next/server';
import type { NextApiRequest, NextApiResponse } from 'next';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { buildReaderPermanentStorageKey } from '@/integrations/learningbored/permanent-storage-key';
import purge from '@/pages/api/storage/purge';
import { GET, POST } from '@/pages/api/sync';
import { transformBookFromDB } from '@/utils/transform';

const owner = '11111111-1111-4111-8111-111111111111';
const hash = 'a'.repeat(32);
const file = (name: string) => ({
  book_hash: hash,
  file_key: buildReaderPermanentStorageKey(owner, `Readest/Books/${hash}/${name}`),
});
const book = file('Worksheet.pdf');
const cover = file('cover.png');
const uploaded = '2026-12-01T12:00:00.000Z';
const row = { user_id: owner, book_hash: hash, title: 'Worksheet', uploaded_at: uploaded };
let existing: Omit<typeof row, 'uploaded_at'> & {
  uploaded_at: string | null;
  created_at?: string;
  deleted_at?: string | null;
  updated_at?: string;
};
const push = (createdAt?: number) =>
  POST(
    new NextRequest(url, {
      method: 'POST',
      body: JSON.stringify({
        books: [{ hash, title: 'Worksheet', createdAt, updatedAt: 999, deletedAt: null }],
      }),
    }),
  );
const rpc = vi.fn();
const update = vi.fn();
const upsert = vi.fn();
const files = vi.fn();
const filters = vi.fn();
const from = vi.fn();
vi.mock('@/utils/access', () => ({
  validateUserAndToken: async () => ({ user: { id: owner }, token: 'fixture' }),
}));
vi.mock('@/utils/supabase', () => ({
  createSupabaseAdminClient: () => ({ rpc }),
  createSupabaseClient: () => ({ from }),
}));
vi.mock('@/utils/cors', () => ({ corsAllMethods: {}, runMiddleware: vi.fn() }));
vi.mock('@/utils/object', () => ({ deleteObject: vi.fn() }));
vi.mock('@/integrations/learningbored/upload-session-server', () => ({
  deletePrivateReaderObject: vi.fn(),
  ReaderUploadError: class extends Error {
    constructor(
      readonly status: number,
      message: string,
    ) {
      super(message);
    }
  },
}));

async function remove(...fileKeys: string[]) {
  const json = vi.fn();
  await purge(
    { method: 'DELETE', headers: {}, body: { fileKeys } } as NextApiRequest,
    { status: () => ({ json }) } as unknown as NextApiResponse,
  );
  return json.mock.calls[0]![0];
}
const url = 'https://reader.invalid/api/sync?since=0&type=books';
const pull = () => GET(new NextRequest(url));

describe('private Reader backup reconciliation', () => {
  beforeEach(() => {
    vi.resetAllMocks();
    existing = { ...row };
    vi.stubEnv('NEXT_PUBLIC_LEARNINGBORED_DEPLOYMENT_PROFILE', 'private_beta');
    rpc
      .mockResolvedValueOnce({
        data: { attemptId: owner, sessionId: null, objectKey: book.file_key },
      })
      .mockResolvedValue({ data: true });
    files.mockResolvedValue({ data: [cover], count: 1 });
    update.mockReturnValue({ error: null });
    upsert.mockImplementation((records) => ({ select: async () => ({ data: records }) }));
    from.mockImplementation((table: string) => {
      const query = {
        select: () => query,
        range: () => query,
        or: () => query,
        order: () => query,
        eq: (field: string, value: string) => {
          filters(table, field, value);
          return query;
        },
        is: (field: string, value: unknown) => {
          filters(table, field, value);
          return query;
        },
        in: files,
        not: () => update.mock.results.at(-1)?.value,
        upsert,
        update: (patch: unknown) => {
          const result = update(patch);
          query.data = result.data ?? [{ ...existing, ...(patch as Partial<typeof row>) }];
          return query;
        },
        data: [{ ...existing }],
      };
      return query;
    });
  });
  afterEach(() => vi.unstubAllEnvs());

  it('reports the surviving backup without a local library, including an exact retry', async () => {
    const alias = file('Other.pdf');
    files.mockResolvedValue({ data: [alias, cover], count: 2 });
    const first = await remove(book.file_key);
    expect(first).toMatchObject({ success: [book.file_key], remainingBookHashes: [hash] });
    expect(rpc.mock.calls[0]?.[1]).toMatchObject({ p_user_id: owner, p_file_key: book.file_key });
    const missing = { error: { code: 'LB005' } };
    rpc
      .mockResolvedValueOnce(missing)
      .mockResolvedValueOnce({ data: [], count: 0 })
      .mockResolvedValueOnce(missing);
    expect(await remove(book.file_key)).toMatchObject(first);
    expect(update).not.toHaveBeenCalled();
    expect((await (await pull()).json()).books[0].uploaded_at).toBe(uploaded);
  });

  it('reports only the final backup state when both names are removed together', async () => {
    const alias = file('Other.pdf');
    files.mockResolvedValueOnce({ data: [alias, cover], count: 2 });
    rpc.mockResolvedValueOnce({ data: true }).mockResolvedValueOnce({
      data: { attemptId: owner, sessionId: null, objectKey: alias.file_key },
    });
    expect(await remove(book.file_key, alias.file_key)).toMatchObject({
      success: [book.file_key, alias.file_key],
      remainingBookHashes: [],
    });
    expect(update).toHaveBeenCalledExactlyOnceWith({
      uploaded_at: null,
      updated_at: expect.any(String),
    });
  });

  it('clears remote backup metadata without a local book and rejects a stale replica on pull', async () => {
    expect((await remove(book.file_key)).success).toEqual([book.file_key]);
    expect(update).toHaveBeenCalledWith({ uploaded_at: null, updated_at: expect.any(String) });
    expect(filters).toHaveBeenCalledWith('books', 'user_id', owner);
    expect(filters).toHaveBeenCalledWith('books', 'book_hash', hash);
    const next = await (await pull()).json();
    const synced = transformBookFromDB(next.books[0]);
    expect(synced.uploadedAt).toBeNull();
    expect(synced.title).toBe('Worksheet');
    expect(filters).toHaveBeenCalledWith('files', 'user_id', owner);
    expect(filters).toHaveBeenCalledWith('files', 'deleted_at', null);
    expect(files).toHaveBeenCalledWith('book_hash', [hash]);
  });

  it('keeps an active upload when a later metadata edit arrives from an offline device', async () => {
    existing.created_at = new Date(1).toISOString();
    existing.updated_at = new Date(2).toISOString();
    files.mockResolvedValue({ data: [{ ...book, updated_at: uploaded }], count: 1 });
    const result = await push(1);
    expect(result.status).toBe(200);
    expect(update).toHaveBeenCalledWith(expect.objectContaining({ uploaded_at: uploaded }));
    expect((await result.json()).books[0].uploaded_at).toBe(uploaded);
  });

  it('recovers a missing marker from a surviving file on pull, never from a cover', async () => {
    existing.uploaded_at = null;
    files.mockResolvedValueOnce({
      data: [
        { ...book, created_at: uploaded },
        { ...cover, created_at: uploaded },
      ],
      count: 2,
    });
    expect((await (await pull()).json()).books[0].uploaded_at).toBe(uploaded);
    expect((await (await pull()).json()).books[0].uploaded_at).toBeNull();
    expect(update).not.toHaveBeenCalled();
  });

  it('keeps the existing receipt if a surviving file has no recorded dates', async () => {
    existing.created_at = new Date(1).toISOString();
    existing.updated_at = new Date(2).toISOString();
    files.mockResolvedValue({ data: [{ ...book, created_at: null, updated_at: null }], count: 1 });
    const result = await push(1);
    expect(result.status).toBe(200);
    expect((await result.json()).books[0].uploaded_at).toBe(uploaded);
  });

  it('cannot reassert a deleted backup via a newer metadata push', async () => {
    const body = JSON.stringify({
      books: [{ hash, title: 'Renamed', uploadedAt: 123, updatedAt: 999 }],
    });
    const result = await POST(new NextRequest(url, { method: 'POST', body }));
    expect(result.status).toBe(200);
    expect(update).toHaveBeenCalledWith(
      expect.objectContaining({ title: 'Renamed', uploaded_at: null }),
    );
    expect((await result.json()).books[0].uploaded_at).toBeNull();
  });

  it.each([undefined, 1, 5])(
    'returns the deletion to a stale progress push (created %s)',
    async (createdAt) => {
      existing.deleted_at = new Date(5).toISOString();
      existing.updated_at = existing.deleted_at;
      const result = await push(createdAt);
      expect(result.status).toBe(200);
      expect((await result.json()).books[0].deleted_at).toBe(existing.deleted_at);
      expect(upsert).not.toHaveBeenCalled();
      expect(update).not.toHaveBeenCalled();
    },
  );

  it('deletes the same import from a slower clock and rejects later sync of its old copy', async () => {
    existing.created_at = new Date(10).toISOString();
    existing.updated_at = new Date(14).toISOString();
    const body = JSON.stringify({ books: [{ hash, createdAt: 10, updatedAt: 8, deletedAt: 9 }] });
    const result = await POST(new NextRequest(url, { method: 'POST', body }));
    expect(result.status).toBe(200);
    existing = (await result.json()).books[0];
    expect(existing.deleted_at).toBe(new Date(9).toISOString());
    expect(Date.parse(existing.updated_at!)).toBeGreaterThan(14);
    expect((await (await push(10)).json()).books[0].deleted_at).toBe(existing.deleted_at);
    expect(update).toHaveBeenCalledOnce();
    expect((await (await push(11)).json()).books[0].deleted_at).toBeNull();
  });

  it('allows an explicit later import guarded by the exact removal it supersedes', async () => {
    existing.deleted_at = new Date(5).toISOString();
    existing.updated_at = new Date(7).toISOString();
    expect((await push(6)).status).toBe(200);
    expect(update).toHaveBeenCalledWith(expect.objectContaining({ deleted_at: null }));
    expect(filters).toHaveBeenCalledWith('books', 'user_id', owner);
    expect(filters).toHaveBeenCalledWith('books', 'book_hash', hash);
    expect(filters).toHaveBeenCalledWith('books', 'deleted_at', existing.deleted_at);
    expect(filters).toHaveBeenCalledWith('books', 'updated_at', existing.updated_at);
  });

  it('rejects a stale write if a deletion commits between reading and updating', async () => {
    update.mockReturnValueOnce({ data: [] });
    expect((await push(1)).status).toBe(500);
    expect(filters).toHaveBeenCalledWith('books', 'deleted_at', null);
    expect(upsert).not.toHaveBeenCalled();
  });

  it('accepts a removal over later progress but preserves a subsequent deliberate import', async () => {
    const body = JSON.stringify({ books: [{ hash, createdAt: 1, updatedAt: 4, deletedAt: 5 }] });
    const removeBook = () => POST(new NextRequest(url, { method: 'POST', body }));
    existing = { ...row, updated_at: new Date(9).toISOString() };
    const deleted = (await (await removeBook()).json()).books[0];
    expect(deleted.deleted_at).toBe(new Date(5).toISOString());
    expect(Date.parse(deleted.updated_at)).toBeGreaterThan(9);
    existing = { ...existing, created_at: new Date(6).toISOString(), deleted_at: null };
    expect((await (await removeBook()).json()).books[0].deleted_at).toBeNull();
    expect(update).toHaveBeenCalledOnce();
  });

  it('preserves a surviving book when deleting its cover or a previous filename', async () => {
    files.mockResolvedValue({ data: [book], count: 1 });
    await remove(cover.file_key);
    await remove(file('Other.pdf').file_key);
    expect(update).not.toHaveBeenCalled();
    expect((await (await pull()).json()).books[0].uploaded_at).toBe(uploaded);
  });

  it('does not settle incomplete evidence and repairs a confirmed absence on retry', async () => {
    files.mockResolvedValueOnce({ data: [cover], count: 2 });
    expect((await remove(book.file_key)).success).toEqual([]);
    expect(update).not.toHaveBeenCalled();
    const missing = { error: { code: 'LB005' } };
    rpc
      .mockResolvedValueOnce(missing)
      .mockResolvedValueOnce({ data: [], count: 0 })
      .mockResolvedValueOnce(missing);
    expect((await remove(book.file_key)).success).toEqual([book.file_key]);
    expect(update).toHaveBeenCalledOnce();
  });

  it('leaves normal Readest sync independent of private storage', async () => {
    vi.stubEnv('NEXT_PUBLIC_LEARNINGBORED_DEPLOYMENT_PROFILE', undefined);
    vi.stubEnv('NEXT_PUBLIC_LEARNINGBORED_ENABLED', 'false');
    expect((await (await pull()).json()).books[0].uploaded_at).toBe(uploaded);
    expect(files).not.toHaveBeenCalled();
  });

  it('keeps cleanup pending on a failed metadata write after a durable provider receipt', async () => {
    update.mockReturnValueOnce({ error: { code: '08006' } });
    expect((await remove(book.file_key)).pending).toEqual([book.file_key]);
    expect(rpc).toHaveBeenCalledTimes(2);
  });

  it('keeps the original marker when the provider receipt is pending', async () => {
    rpc.mockResolvedValue({ data: false });
    expect((await remove(book.file_key)).pending).toEqual([book.file_key]);
    expect(update).not.toHaveBeenCalled();
  });
});
