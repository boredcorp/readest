import type { StoryBoredReaderClient } from '../client';
import type { StoryBoredSceneGeneration, StoryBoredStylePreset } from '../types';
import atlas from './night-atlas.webp';
import watercolor from './style-watercolor.webp';
import realistic from './style-realistic.webp';
import storybook from './style-soft-storybook.webp';
import fantasy from './style-dark-fantasy.webp';
import monochrome from './style-monochrome.webp';

type DemoSceneClient = Pick<
  StoryBoredReaderClient,
  | 'createSceneGeneration'
  | 'getSceneGeneration'
  | 'listBookSceneGenerations'
  | 'cancelSceneGeneration'
  | 'retrySceneGeneration'
  | 'submitFeedback'
  | 'getOwnedLibraryScenePack'
>;
type DemoScene = StoryBoredSceneGeneration & { stylePreset: StoryBoredStylePreset };

function imageUrl(image: string | { src: string }) {
  return typeof image === 'string' ? image : image.src;
}

const artwork = {
  'cinematic-literary': imageUrl(atlas),
  'watercolor-illustration': imageUrl(watercolor),
  'realistic-concept-art': imageUrl(realistic),
  'soft-storybook': imageUrl(storybook),
  'dark-fantasy': imageUrl(fantasy),
  'monochrome-sketch': imageUrl(monochrome),
} satisfies Record<StoryBoredStylePreset, string>;

function preview(text: string) {
  const compact = text.replace(/\s+/g, ' ').trim();
  return compact.length > 240 ? compact.slice(0, 237) + '...' : compact;
}

export function createDemoSceneClient(): DemoSceneClient {
  const scenes = new Map<string, DemoScene>();

  function find(id: string) {
    const scene = scenes.get(id);
    if (!scene) throw new Error('Demo scene not found.');
    return scene;
  }

  function save(scene: DemoScene) {
    scenes.set(scene.id, scene);
    return structuredClone(scene);
  }

  return {
    async createSceneGeneration({ bookId, selectedText, stylePreset }) {
      return save({
        id: 'demo-scene-' + (scenes.size + 1),
        bookId,
        stylePreset,
        selectedTextPreview: preview(selectedText),
        prompt: '',
        status: 'generating',
        createdAt: new Date().toISOString(),
      });
    },

    async getSceneGeneration(id) {
      const scene = find(id);
      if (scene.status !== 'generating') return structuredClone(scene);

      // The panel's first poll completes the preview. No background job or timer is needed.
      const completedAt = new Date().toISOString();
      const url = artwork[scene.stylePreset];
      return save({
        ...scene,
        status: 'completed',
        completedAt,
        image: {
          id: 'art-' + id,
          generationId: id,
          url,
          thumbnailUrl: url,
          urlExpiresAt: '9999-12-31T23:59:59.999Z',
          contentType: 'image/webp',
          createdAt: completedAt,
        },
      });
    },

    async listBookSceneGenerations(bookId) {
      return structuredClone(
        [...scenes.values()].filter((scene) => scene.bookId === bookId).reverse(),
      );
    },

    async cancelSceneGeneration(id) {
      const scene = find(id);
      if (scene.status !== 'generating') return structuredClone(scene);
      return save({ ...scene, status: 'cancelled' });
    },

    async retrySceneGeneration(id) {
      const scene = find(id);
      if (scene.status !== 'cancelled' && scene.status !== 'failed') {
        throw new Error('This demo scene cannot be retried.');
      }
      return save({ ...scene, status: 'generating' });
    },

    async submitFeedback(id, feedback) {
      if (find(id).status !== 'completed') throw new Error('Finish the demo preview first.');
      return {
        ...feedback,
        id: 'feedback-' + id,
        generationId: id,
        createdAt: new Date().toISOString(),
      };
    },

    async getOwnedLibraryScenePack() {
      throw new Error('Owned scene packs are unavailable in the demo.');
    },
  } satisfies DemoSceneClient;
}
