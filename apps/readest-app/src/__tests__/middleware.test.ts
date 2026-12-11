import { NextRequest } from 'next/server';
import { describe, expect, it } from 'vitest';
import { middleware } from '@/middleware';

const request = (path: string, method = 'GET') =>
  new NextRequest(`https://reader.storybored.ai${path}`, { method });

describe('optional Reader server routes', () => {
  it.each([
    '/api/opds/proxy',
    '/api/kosync',
    '/api/deepl/translate',
    '/api/hardcover/graphql',
    '/api/metadata/search',
    '/api/tts/edge',
    '/api/ai/chat',
    '/api/ai/embed',
    '/api/apple/iap-verify',
    '/api/google/iap-verify',
  ])('does not expose %s or its preflight', (path) => {
    for (const method of ['GET', 'POST', 'OPTIONS']) {
      const response = middleware(request(path, method));
      expect(response.status).toBe(404);
      expect(response.headers.get('cache-control')).toBe('no-store');
    }
  });

  it.each([
    '/api/sync',
    '/api/storage/upload',
    '/api/user/delete',
    '/health/live',
    '/auth/callback',
  ])('leaves %s available to its handler', (path) => {
    expect(middleware(request(path)).headers.get('x-middleware-next')).toBe('1');
  });
});
