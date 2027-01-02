// @vitest-environment node
import { NextRequest } from 'next/server';
import { inspect } from 'node:util';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import handler, { GET, POST } from '@/pages/api/sync';
import { SyncClient } from '@/libs/sync';

const from = vi.fn();
vi.mock('@/utils/access', () => ({
  validateUserAndToken: async () => ({ user: { id: 'private-owner' }, token: 'fixture' }),
  getAccessToken: async () => 'fixture',
}));
vi.mock('@/utils/supabase', () => ({ createSupabaseClient: () => ({ from }) }));
vi.mock('@/utils/cors', () => ({ runMiddleware: vi.fn(), corsAllMethods: vi.fn() }));
vi.mock('@/integrations/learningbored/library-account', () => ({
  librarySyncOwner: () => undefined,
}));
vi.mock('@/services/environment', () => ({ getAPIBaseUrl: () => '/api' }));

const error = { message: 'private-details', details: 'private-column' };
const url = 'https://reader.invalid/api/sync?since=1&type=notes';
const logs: unknown[][] = [];

describe('sync failures keep library contents private', () => {
  beforeEach(() => {
    logs.length = 0;
    for (const method of ['log', 'error', 'warn'] as const) {
      vi.spyOn(console, method).mockImplementation((...args) => {
        logs.push(args);
      });
    }
  });

  afterEach(() => {
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
    from.mockReset();
  });

  async function expectRedacted(response: Response) {
    expect(response.status).toBe(500);
    expect(inspect(logs, { depth: null })).not.toContain('private-');
    expect(await response.json()).toEqual({ error: 'Reader sync failed.' });
  }

  it.each(['insert', 'upsert', 'lookup'])(
    'redacts a failed %s with private notes and book titles',
    async (operation) => {
      const failWrite = () => ({ select: async () => ({ error }) });
      const insert = vi.fn(failWrite);
      const upsert = vi.fn(failWrite);
      from.mockImplementation(() => ({
        select: () => ({
          or: async () =>
            operation === 'lookup'
              ? { error }
              : {
                  data:
                    operation === 'upsert' ? [{ id: 'private-id', book_hash: 'private-hash' }] : [],
                },
        }),
        insert,
        upsert,
      }));
      const body = JSON.stringify({
        notes: [
          {
            id: 'private-id',
            bookHash: 'private-hash',
            text: 'private-text',
            note: 'private-note',
          },
        ],
        books: [{ hash: 'private-hash', title: 'private-title', sourceTitle: 'private-source' }],
      });
      const response = await POST(new NextRequest(url, { method: 'POST', body }));
      expect(insert).toHaveBeenCalledTimes(operation === 'insert' ? 2 : 0);
      expect(upsert).toHaveBeenCalledTimes(operation === 'upsert' ? 2 : 0);
      await expectRedacted(response);
    },
  );

  it('redacts query diagnostics when pulling notes', async () => {
    const query = {
      eq: () => query,
      range: () => query,
      or: () => query,
      order: async () => ({ error }),
    };
    from.mockReturnValue({ select: () => query });
    await expectRedacted(await GET(new NextRequest(url)));
  });

  it('redacts thrown errors during batch processing', async () => {
    from.mockImplementation(() => {
      throw new Error('private-error');
    });
    const body = JSON.stringify({ notes: [{ bookHash: 'private-hash' }] });
    await expectRedacted(await POST(new NextRequest(url, { method: 'POST', body })));
  });

  it('redacts request conversion failures before database access', async () => {
    const body = {
      toJSON() {
        throw new Error('private-body');
      },
    };
    const request = { method: 'POST', headers: {}, url, body };
    const response = { status: vi.fn().mockReturnThis(), json: vi.fn() };
    await handler(
      request as unknown as Parameters<typeof handler>[0],
      response as unknown as Parameters<typeof handler>[1],
    );
    expect(response.status).toHaveBeenCalledWith(500);
    expect(response.json).toHaveBeenCalledWith({ error: 'Reader sync failed.' });
    expect(inspect(logs, { depth: null })).not.toContain('private-');
  });

  it('preserves the sign-in signal without reading an error body', async () => {
    vi.stubGlobal('fetch', async () => new Response('private-server', { status: 403 }));
    await expect(new SyncClient().pullChanges(0)).rejects.toThrow('Not authenticated');
  });

  it('does not expose an older server error to the browser on pull or push', async () => {
    vi.stubGlobal('fetch', async () => Response.json({ error: 'private-server' }, { status: 500 }));
    const client = new SyncClient();
    await expect(client.pullChanges(0)).rejects.toThrow('Reader sync failed.');
    await expect(client.pushChanges({})).rejects.toThrow('Reader sync failed.');
    expect(inspect(logs, { depth: null })).not.toContain('private-');
  });
});
