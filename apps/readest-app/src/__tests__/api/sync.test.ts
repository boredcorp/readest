import { NextRequest } from 'next/server';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { GET, POST } from '@/pages/api/sync';
import { createSupabaseClient } from '@/utils/supabase';

vi.mock('@/utils/access', () => ({
  validateUserAndToken: async () => ({ user: { id: 'test-user' }, token: 'test-token' }),
}));

vi.mock('@/utils/supabase', () => ({ createSupabaseClient: vi.fn() }));

vi.mock('@/utils/transform', () => ({
  transformBookToDB: (book: object) => ({ ...book, book_hash: 'test-book' }),
  transformBookConfigToDB: vi.fn(),
  transformBookNoteToDB: vi.fn(),
}));

const requestUrl = 'https://reader.storybored.ai/api/sync';
const syntheticMarker = 'synthetic-private-sync-content';
const providerError = { message: syntheticMarker, details: syntheticMarker };

function installDatabase(query: object) {
  vi.mocked(createSupabaseClient).mockReturnValue({
    from: () => query,
  } as unknown as ReturnType<typeof createSupabaseClient>);
}

afterEach(() => {
  vi.restoreAllMocks();
});

describe('Reader sync error handling', () => {
  it('returns a generic query failure and logs only table names', async () => {
    const log = vi.spyOn(console, 'error').mockImplementation(() => {});
    const query = {
      select() {
        return this;
      },
      eq() {
        return this;
      },
      range() {
        return this;
      },
      or() {
        return this;
      },
      order: async () => ({ error: providerError }),
    };
    installDatabase(query);

    const response = await GET(new NextRequest(`${requestUrl}?type=books&since=1000`));

    expect(response.status).toBe(500);
    expect(await response.json()).toEqual({ error: 'Reader sync read failed' });
    expect(log).toHaveBeenCalledExactlyOnceWith('Reader sync read failed', { tables: ['books'] });
  });

  it.each(['insert', 'upsert'] as const)(
    'omits submitted rows and provider details on %s failure',
    async (operation) => {
      const info = vi.spyOn(console, 'log').mockImplementation(() => {});
      const log = vi.spyOn(console, 'error').mockImplementation(() => {});
      const failure = { select: async () => ({ error: providerError }) };
      const mutate = vi.fn(() => failure);
      const query = {
        select() {
          return this;
        },
        or: async () => ({
          data:
            operation === 'insert' ? [] : [{ book_hash: 'test-book', updated_at: '2020-01-01' }],
        }),
        [operation]: mutate,
      };
      installDatabase(query);

      const response = await POST(
        new NextRequest(requestUrl, {
          method: 'POST',
          body: JSON.stringify({
            books: [{ title: syntheticMarker, updated_at: '2020-01-02' }],
          }),
        }),
      );

      expect(mutate).toHaveBeenCalledOnce();
      expect(response.status).toBe(500);
      expect(await response.json()).toEqual({ error: 'Reader sync write failed' });
      expect(info).not.toHaveBeenCalled();
      expect(log).toHaveBeenCalledExactlyOnceWith('Reader sync write failed', {
        table: 'books',
        operation,
      });
    },
  );
});
