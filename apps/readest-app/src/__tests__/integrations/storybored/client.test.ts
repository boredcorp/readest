import type { Book } from '@/types/book';
import { afterEach, describe, expect, it, vi } from 'vitest';

const AUTH_REQUIRED_MESSAGE = 'StoryBored authentication is required.';

describe('StoryBored reader client authentication', () => {
  afterEach(() => {
    vi.unstubAllEnvs();
    vi.resetModules();
  });

  it('includes Access cookies without replacing the application Bearer token', async () => {
    vi.stubEnv('NEXT_PUBLIC_STORYBORED_API_BASE_URL', 'https://api.storybored.test');
    const { createStoryBoredReaderClient } = await import('@/integrations/storybored/client');
    const fetchMock = vi.fn(
      async () =>
        new Response('{"libraryItems":[]}', {
          status: 200,
          headers: { 'Content-Type': 'application/json' },
        }),
    );
    const client = createStoryBoredReaderClient({
      accessToken: 'reader-access-token',
      fetchImpl: fetchMock,
    });
    await client.listOwnedLibrary();
    expect(fetchMock).toHaveBeenCalledWith(
      'https://api.storybored.test/v1/me/library',
      expect.objectContaining({
        headers: expect.objectContaining({ Authorization: 'Bearer reader-access-token' }),
        credentials: 'include',
        redirect: 'error',
      }),
    );
  });

  it('sends only earlier prose after restoring personal and curated scenes', async () => {
    vi.stubEnv('NEXT_PUBLIC_STORYBORED_API_BASE_URL', 'https://api.storybored.test');
    const { createStoryBoredReaderClient } = await import('@/integrations/storybored/client');
    const { createStoryBoredPassage } = await import('@/integrations/storybored/passage');
    const { readStoryBoredSceneSession, writeStoryBoredSceneSession, clearStoryBoredSceneSession } =
      await import('@/integrations/storybored/session');
    const posted: string[] = [];
    const client = createStoryBoredReaderClient({
      accessToken: 'test',
      fetchImpl: async (_url, init) => {
        const body = String(init?.body);
        posted.push(body);
        return Response.json({
          id: 'scene',
          status: 'queued',
          bookId: JSON.parse(body).bookId,
          prompt: 'fixture',
          createdAt: new Date().toISOString(),
        });
      },
    });
    try {
      for (const book of [
        { hash: 'personal' },
        { hash: 'local', marketplace: { sourceKey: 'curated' } },
      ]) {
        for (const text of ['FIRST1. PICK2. LATER3.', 'PICK2. LATER3.', 'FIRST1. PICK2.']) {
          const node = document.createTextNode(text);
          document.body.replaceChildren(node);
          const range = document.createRange();
          const start = text.indexOf('PICK2.');
          range.setStart(node, start);
          range.setEnd(node, start + 6);
          const passage = createStoryBoredPassage({
            bookKey: 'book',
            book: book as Book,
            selection: { key: 's', index: 0, range, text: range.toString(), page: 1 },
          });
          const owner = { ownerUserId: 'reader', bookId: passage.bookId };
          for (const generationStatus of ['queued', 'completed'] as const) {
            writeStoryBoredSceneSession({
              ...owner,
              generationId: 'scene',
              generationStatus,
              updatedAt: Date.now(),
              passage,
            });
            expect(localStorage.getItem('storybored.scene-panel-session.v3')).not.toContain(
              'LATER3.',
            );
            expect(readStoryBoredSceneSession({ ...owner, ownerUserId: 'other' })).toBeNull();
            const restored = readStoryBoredSceneSession(owner);
            expect(restored?.generationStatus).toBe(generationStatus);
            await client.createSceneGeneration(restored!.passage);
            const payload = JSON.parse(posted.at(-1)!);
            expect(payload.selectedText).toBe('PICK2.');
            expect(payload.surroundingContext).toBe(start ? 'FIRST1.' : undefined);
            expect(payload.contextPolicy).toBe(start ? 'preceding-only-v1' : undefined);
          }
        }
      }
      expect(posted).toHaveLength(12);
      expect(posted.join('')).not.toContain('LATER3.');
    } finally {
      clearStoryBoredSceneSession();
      document.body.replaceChildren();
    }
  });

  it('rejects every protected operation before networking when no access token exists', async () => {
    vi.stubEnv('NEXT_PUBLIC_STORYBORED_ENABLED', 'true');
    vi.stubEnv('NEXT_PUBLIC_STORYBORED_API_BASE_URL', 'https://api.storybored.test');
    const { createStoryBoredReaderClient } = await import('@/integrations/storybored/client');
    const fetchMock = vi.fn(async () => new Response('{}', { status: 200 }));
    const client = createStoryBoredReaderClient({
      fetchImpl: fetchMock as unknown as typeof fetch,
    });
    const protectedOperations: Array<{ name: string; request: () => Promise<unknown> }> = [
      {
        name: 'create scene generation',
        request: () =>
          client.createSceneGeneration({
            bookId: 'book-1',
            selectedText: 'The lantern revealed a hidden path beneath the silver leaves.',
            stylePreset: 'cinematic-literary',
          }),
      },
      { name: 'get scene generation', request: () => client.getSceneGeneration('generation-1') },
      {
        name: 'list book scene generations',
        request: () => client.listBookSceneGenerations('book-1'),
      },
      {
        name: 'cancel scene generation',
        request: () => client.cancelSceneGeneration('generation-1'),
      },
      {
        name: 'retry scene generation',
        request: () => client.retrySceneGeneration('generation-1'),
      },
      {
        name: 'submit scene feedback',
        request: () => client.submitFeedback('generation-1', { rating: 5 }),
      },
      { name: 'list owned library', request: () => client.listOwnedLibrary() },
      {
        name: 'get owned content',
        request: () => client.getOwnedLibraryContent('library-item-1'),
      },
      {
        name: 'get owned scene pack',
        request: () => client.getOwnedLibraryScenePack('library-item-1'),
      },
    ];

    for (const operation of protectedOperations) {
      await expect(operation.request(), operation.name).rejects.toThrow(AUTH_REQUIRED_MESSAGE);
    }
    expect(fetchMock).not.toHaveBeenCalled();
  });
});
