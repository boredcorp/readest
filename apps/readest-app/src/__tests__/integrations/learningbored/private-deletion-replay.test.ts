// @vitest-environment node
import { NextRequest } from 'next/server';
import { afterEach, expect, it, vi } from 'vitest';
import { GET } from '@/pages/api/sync';

const owner = 'fictional-owner';
const book = 'a'.repeat(32);
const from = vi.fn();
vi.mock('@/utils/access', () => ({
  validateUserAndToken: async () => ({ user: { id: owner }, token: 'fixture' }),
}));
vi.mock('@/utils/supabase', () => ({ createSupabaseClient: () => ({ from }) }));
vi.mock('@/utils/cors', () => ({ corsAllMethods: {}, runMiddleware: vi.fn() }));
vi.mock('@/integrations/learningbored/backup-state', () => ({ reconcileBookBackups: vi.fn() }));
afterEach(() => {
  vi.unstubAllEnvs();
  from.mockReset();
});

it.each([
  ['books', true],
  ['notes', true],
  ['configs', true],
  ['books', false],
  ['notes', false],
] as const)('reconciles older removals for %s (private %s)', async (type, privateReader) => {
  vi.stubEnv(
    'NEXT_PUBLIC_LEARNINGBORED_DEPLOYMENT_PROFILE',
    privateReader ? 'private_beta' : undefined,
  );
  vi.stubEnv('NEXT_PUBLIC_LEARNINGBORED_ENABLED', 'false');
  const cursor = Date.parse('2026-01-15T12:05:00Z');
  const stamp = (offset: number) => new Date(cursor + offset).toISOString();
  const retired = {
    user_id: owner,
    book_hash: book,
    id: 'removed',
    updated_at: stamp(-240_000),
    deleted_at: stamp(-300_000),
  };
  const unrelated = {
    ...retired,
    book_hash: type === 'books' ? 'b'.repeat(32) : book,
    id: 'fast-device',
    updated_at: stamp(0),
    deleted_at: null,
  };
  const fresh = {
    ...unrelated,
    id: 'fresh',
    book_hash: type === 'books' ? 'c'.repeat(32) : book,
    updated_at: stamp(1),
  };
  const eq = vi.fn();
  const query = {
    eq: (field: string, value: string) => {
      eq(field, value);
      return query;
    },
    select: () => query,
    range: () => query,
    or: (filter: string) => {
      query.data = query.data.filter((row) =>
        filter.split(',').some((term) => {
          if (term === 'deleted_at.not.is.null') return row.deleted_at !== null;
          if (term.startsWith('updated_at.gt.'))
            return row.updated_at > term.slice('updated_at.gt.'.length);
          if (term.startsWith('deleted_at.gt.'))
            return row.deleted_at && row.deleted_at > term.slice('deleted_at.gt.'.length);
          throw new Error('Unexpected condition');
        }),
      );
      return query;
    },
    order: () => query,
    data: [retired, unrelated, fresh],
  };
  from.mockReturnValue(query);
  const scope = type === 'books' ? '' : '&book=' + book;
  const url = `https://reader.invalid/api/sync?since=${cursor}&type=${type}${scope}`;
  const result = await GET(new NextRequest(url));
  expect(result.status).toBe(200);
  expect(eq).toHaveBeenCalledWith('user_id', owner);
  if (scope) expect(eq).toHaveBeenCalledWith('book_hash', book);
  expect((await result.json())[type]).toEqual(
    privateReader && type !== 'configs' ? [retired, fresh] : [fresh],
  );
});
