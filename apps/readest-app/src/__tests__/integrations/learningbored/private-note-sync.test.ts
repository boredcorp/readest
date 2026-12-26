// @vitest-environment node
import { NextRequest } from 'next/server';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { POST } from '@/pages/api/sync';

const owner = 'fictional-owner';
const bookHash = 'a'.repeat(32);
const stamp = (ms: number) => new Date(ms).toISOString();
const note = { id: 'one', bookHash, type: 'annotation', createdAt: 1, updatedAt: 10 };
const server = {
  user_id: owner,
  book_hash: bookHash,
  id: note.id,
  created_at: stamp(1),
  updated_at: stamp(10),
  deleted_at: null as string | null,
};
const from = vi.fn();
const filters = vi.fn();
const update = vi.fn();
const upsert = vi.fn();
vi.mock('@/utils/access', () => ({
  validateUserAndToken: async () => ({ user: { id: owner }, token: 'fixture' }),
}));
vi.mock('@/utils/supabase', () => ({ createSupabaseClient: () => ({ from }) }));
vi.mock('@/utils/cors', () => ({ corsAllMethods: {}, runMiddleware: vi.fn() }));

function push(changes: Partial<typeof note> & { deletedAt?: number; xpointer0?: string }) {
  return POST(
    new NextRequest('https://reader.invalid/api/sync', {
      method: 'POST',
      body: JSON.stringify({ notes: [{ ...note, ...changes }] }),
    }),
  );
}

beforeEach(() => {
  vi.resetAllMocks();
  vi.stubEnv('NEXT_PUBLIC_LEARNINGBORED_DEPLOYMENT_PROFILE', 'private_beta');
  server.deleted_at = null;
  server.updated_at = stamp(10);
  upsert.mockImplementation((data) => ({ select: () => ({ data }) }));
  from.mockImplementation(() => {
    const filter = (key: string, value: unknown) => {
      filters(key, value);
      return query;
    };
    const query = {
      eq: filter,
      is: filter,
      select: () => query,
      or: () => ({ data: [server] }),
      upsert,
      update: (patch: unknown) => {
        query.data = update(patch) ?? [patch];
        return query;
      },
      data: [] as unknown[],
    };
    return query;
  });
});
afterEach(() => vi.unstubAllEnvs());

it.each(['annotation', 'bookmark'])(
  'keeps a removed %s deleted on a later stale push',
  async (type) => {
    server.deleted_at = stamp(20);
    const result = await push({ type, updatedAt: 30, xpointer0: 'position' });
    expect(result.status).toBe(200);
    expect((await result.json()).notes).toEqual([server]);
    expect(update).not.toHaveBeenCalled();
    expect(upsert).not.toHaveBeenCalled();
  },
);

it('propagates a removal over a later edit and advances the incremental cursor', async () => {
  server.updated_at = stamp(30);
  const result = await push({ deletedAt: 20 });
  expect(result.status).toBe(200);
  const [removed] = (await result.json()).notes;
  expect(removed.deleted_at).toBe(stamp(20));
  expect(Date.parse(removed.updated_at)).toBeGreaterThan(30);
  expect(filters).toHaveBeenCalledWith('user_id', owner);
  expect(filters).toHaveBeenCalledWith('book_hash', bookHash);
  expect(filters).toHaveBeenCalledWith('id', note.id);
  expect(filters).toHaveBeenCalledWith('deleted_at', null);
  expect(filters).toHaveBeenCalledWith('updated_at', server.updated_at);
});

it('cannot overwrite a concurrent deletion between lookup and update', async () => {
  update.mockReturnValueOnce([]);
  expect((await push({ updatedAt: 11 })).status).toBe(500);
  expect(filters).toHaveBeenCalledWith('deleted_at', null);
  expect(upsert).not.toHaveBeenCalled();
});
