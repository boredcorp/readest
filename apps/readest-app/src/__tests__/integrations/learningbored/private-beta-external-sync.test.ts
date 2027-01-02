import type { NextApiRequest, NextApiResponse } from 'next';
import { NextRequest } from 'next/server';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { POST } from '@/app/api/hardcover/graphql/route';
import kosync from '@/pages/api/kosync';
import { HardcoverClient } from '@/services/hardcover/HardcoverClient';
import type { HardcoverSyncMapStore } from '@/services/hardcover/HardcoverSyncMapStore';
import { ReadwiseClient } from '@/services/readwise/ReadwiseClient';
import { KOSyncClient } from '@/services/sync/KOSyncClient';
import type { Book, BookNote } from '@/types/book';
import { runMiddleware } from '@/utils/cors';

vi.mock('@/utils/cors', () => ({ corsAllMethods: {}, runMiddleware: vi.fn() }));
vi.mock('@/services/environment', () => ({
  getAPIBaseUrl: () => 'https://reader.invalid/api',
  isTauriAppPlatform: () => false,
}));
vi.mock('@/services/constants', () => ({ READWISE_API_BASE_URL: 'https://notes.invalid' }));
vi.mock('@/utils/misc', () => ({ getContentMd5: vi.fn() }));

function restoredClients() {
  const credentials = { enabled: true, accessToken: 'fictional', lastSyncedAt: 0 };
  return {
    highlights: new ReadwiseClient(credentials),
    notes: new HardcoverClient(credentials, {} as HardcoverSyncMapStore),
    progress: new KOSyncClient({
      enabled: true,
      username: 'fictional',
      userkey: 'unused',
      serverUrl: 'https://progress.invalid',
      deviceId: 'desk',
      deviceName: 'desk',
      checksumMethod: 'binary',
      strategy: 'silent',
    }),
  };
}

describe('Reader external sync', () => {
  afterEach(() => {
    vi.unstubAllEnvs();
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
    vi.clearAllMocks();
  });

  it.each(['private_beta', 'unknown'])(
    'blocks restored %s services before dispatch',
    async (profile) => {
      vi.stubEnv('NEXT_PUBLIC_LEARNINGBORED_DEPLOYMENT_PROFILE', profile);
      vi.stubGlobal(
        'fetch',
        vi.fn(async () => new Response('{}')),
      );
      vi.spyOn(console, 'error').mockImplementation(() => {});
      const { highlights, notes, progress } = restoredClients();
      const note = { type: 'excerpt', text: 'Fictional lesson', createdAt: 1 } as BookNote;
      expect((await highlights.pushHighlights([note], {} as Book)).success).toBe(false);
      expect((await notes.validateToken()).valid).toBe(false);
      expect((await progress.connect('fictional', 'unused')).success).toBe(false);
      expect(fetch).not.toHaveBeenCalled();
    },
  );

  it('refuses proxy calls before reading input, middleware or forwarding', async () => {
    vi.stubEnv('NEXT_PUBLIC_LEARNINGBORED_DEPLOYMENT_PROFILE', undefined);
    vi.stubEnv('NEXT_PUBLIC_LEARNINGBORED_ENABLED', 'true');
    vi.stubGlobal('fetch', vi.fn());
    const request = new NextRequest('https://reader.invalid/api/hardcover/graphql', {
      method: 'POST',
    });
    expect((await POST(request)).status).toBe(403);
    const response = { status: vi.fn().mockReturnThis(), json: vi.fn() };
    await kosync(
      { method: 'POST', body: {} } as NextApiRequest,
      response as unknown as NextApiResponse,
    );
    expect(response.status).toHaveBeenCalledWith(403);
    expect(runMiddleware).not.toHaveBeenCalled();
    expect(fetch).not.toHaveBeenCalled();
  });

  it('keeps ordinary Reader clients available', async () => {
    vi.stubEnv('NEXT_PUBLIC_LEARNINGBORED_DEPLOYMENT_PROFILE', undefined);
    vi.stubEnv('NEXT_PUBLIC_LEARNINGBORED_ENABLED', 'false');
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => new Response('{}')),
    );
    const { highlights, notes, progress } = restoredClients();
    await highlights.validateToken();
    await notes.validateToken();
    await progress.connect('fictional', 'unused');
    expect(fetch).toHaveBeenCalledTimes(3);
  });
});
