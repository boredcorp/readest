import { afterEach, describe, expect, it, vi } from 'vitest';
import { createDemoSceneClient } from '@/integrations/storybored/demo/scene-client';
import type { StoryBoredPassage } from '@/integrations/storybored/types';

vi.mock('@/integrations/storybored/client', () => {
  throw new Error('The local demo must not load the Reader SDK.');
});

const passage = {
  bookId: 'demo-book',
  selectedText: 'A silver bridge crossed the sky.',
  surroundingContext: 'Private context',
  stylePreset: 'cinematic-literary',
} satisfies StoryBoredPassage;

afterEach(() => {
  vi.unstubAllGlobals();
});

describe('StoryBored demo scene client', () => {
  it.each([
    ['cinematic-literary', 'night-atlas'],
    ['watercolor-illustration', 'style-watercolor'],
    ['realistic-concept-art', 'style-realistic'],
    ['soft-storybook', 'style-soft-storybook'],
    ['dark-fantasy', 'style-dark-fantasy'],
    ['monochrome-sketch', 'style-monochrome'],
  ] as const)(
    'completes %s with local artwork on the first panel poll',
    async (stylePreset, file) => {
      const client = createDemoSceneClient();
      const pending = await client.createSceneGeneration({ ...passage, stylePreset });
      expect(pending.status).toBe('generating');
      expect(pending.image).toBeUndefined();
      expect(await client.listBookSceneGenerations(passage.bookId)).toEqual([pending]);

      const completed = await client.getSceneGeneration(pending.id);
      expect(completed).toMatchObject({
        status: 'completed',
        stylePreset,
        selectedTextPreview: passage.selectedText,
        image: { generationId: pending.id, contentType: 'image/webp' },
      });
      expect(completed.image?.url).toMatch(/^\/(?!\/)/);
      expect(completed.image?.url).toContain(file + '.webp');
      expect(await client.getSceneGeneration(pending.id)).toEqual(completed);
      expect(pending.status).toBe('generating');
    },
  );

  it('scopes newest-first history to each book and demo instance and keeps only a short preview', async () => {
    const client = createDemoSceneClient();
    const first = await client.createSceneGeneration(passage);
    const completed = await client.getSceneGeneration(first.id);
    await client.createSceneGeneration({ ...passage, bookId: 'another-book' });
    const recent = await client.createSceneGeneration({
      ...passage,
      selectedText: '   One\n  star ' + 'x'.repeat(300) + 'private ending',
    });
    expect(recent.selectedTextPreview).toHaveLength(240);
    expect(recent.selectedTextPreview).toMatch(/^One star x+\.\.\.$/);
    const history = await client.listBookSceneGenerations(passage.bookId);
    expect(history).toEqual([recent, completed]);
    expect(JSON.stringify(history)).not.toContain('private ending');
    expect(JSON.stringify(history)).not.toContain(passage.surroundingContext);
    const fresh = createDemoSceneClient();
    expect(await fresh.listBookSceneGenerations(passage.bookId)).toEqual([]);
    await expect(fresh.getSceneGeneration(first.id)).rejects.toThrow();
  });

  it('keeps cancelled scenes cancelled across stale polls and retries the same scene', async () => {
    const client = createDemoSceneClient();
    const { id } = await client.createSceneGeneration(passage);
    const cancelled = await client.cancelSceneGeneration(id);
    expect(cancelled.status).toBe('cancelled');
    expect(await client.getSceneGeneration(id)).toEqual(cancelled);
    expect(await client.retrySceneGeneration(id)).toMatchObject({ id, status: 'generating' });
    const finished = await client.getSceneGeneration(id);
    expect(finished.status).toBe('completed');
    expect(await client.listBookSceneGenerations(passage.bookId)).toEqual([finished]);
    await expect(client.retrySceneGeneration(id)).rejects.toThrow();
  });

  it('acknowledges local feedback and rejects entitled packs without requests or storage', async () => {
    const fetch = vi.fn();
    const storage = { getItem: vi.fn(), setItem: vi.fn(), removeItem: vi.fn() };
    vi.stubGlobal('fetch', fetch);
    vi.stubGlobal('sessionStorage', storage);
    vi.stubGlobal('localStorage', storage);
    const client = createDemoSceneClient();
    const { id } = await client.createSceneGeneration(passage);
    const feedback = { matchedScene: true, comment: 'Private note' };
    await expect(client.submitFeedback(id, feedback)).rejects.toThrow();
    await client.getSceneGeneration(id);
    expect(await client.submitFeedback(id, feedback)).toMatchObject({
      generationId: id,
      ...feedback,
    });
    const history = await client.listBookSceneGenerations(passage.bookId);
    expect(JSON.stringify(history)).not.toContain(feedback.comment);
    await expect(client.getOwnedLibraryScenePack('owned-book')).rejects.toThrow();
    for (const spy of [fetch, ...Object.values(storage)]) expect(spy).not.toHaveBeenCalled();
  });
});
