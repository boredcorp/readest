import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { canPreviewScenes } from '@/integrations/storybored/scene-demo';
import { ScenePanelContent } from '@/integrations/storybored/StoryBoredScenePanel';

const spies = vi.hoisted(() => ({ sdk: vi.fn(), write: vi.fn(), clear: vi.fn() }));
vi.mock('@/context/AuthContext', () => ({
  useAuth: () => {
    throw Error('Demo used account context');
  },
}));
vi.mock('@/hooks/useTranslation', () => ({ useTranslation: () => (text: string) => text }));
vi.mock('@/integrations/storybored/client', () => ({
  createStoryBoredReaderClient: spies.sdk,
  isStoryBoredReaderEnabled: () => true,
}));
vi.mock('@/integrations/storybored/session', () => ({
  isStoryBoredSceneActive: (status: string) => status === 'generating',
  writeStoryBoredSceneSession: spies.write,
  clearStoryBoredSceneSession: spies.clear,
}));

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe('Local scene demo', () => {
  const local = {
    mode: 'development',
    platform: 'web',
    origin: 'http://reader.storybored.localhost:3214',
    api: 'http://127.0.0.1:3201',
    auth: 'http://127.0.0.1:3201',
    enabled: true,
  };
  it('only offers a demo in the local fixture Reader', () => {
    expect(canPreviewScenes(local)).toBe(true);
    for (const override of [
      { mode: 'production' },
      { platform: 'tauri' },
      { origin: 'https://reader.storybored.ai' },
      { api: 'https://api.storybored.ai' },
      { auth: 'https://auth.storybored.ai' },
      { enabled: false },
    ])
      expect(canPreviewScenes({ ...local, ...override })).toBe(false);
  });

  it('uses the real composer with no account, Ink cost, SDK calls or account session writes', async () => {
    const fetch = vi.fn();
    vi.stubGlobal('fetch', fetch);
    const passage = {
      bookId: 'book-a',
      selectedText: 'A silver bridge.',
      stylePreset: 'cinematic-literary' as const,
    };
    const createdAt = new Date().toISOString();
    const scene = {
      id: 'sample',
      bookId: passage.bookId,
      prompt: '',
      status: 'completed' as const,
      createdAt,
      image: {
        id: 'art',
        generationId: 'sample',
        url: '/demo.webp',
        urlExpiresAt: '2099-01-01T00:00:00Z',
        createdAt,
      },
    };
    const client = {
      listBookSceneGenerations: vi.fn().mockResolvedValue([]),
      createSceneGeneration: vi.fn().mockResolvedValue(scene),
      getSceneGeneration: vi.fn().mockResolvedValue(scene),
      retrySceneGeneration: vi.fn(),
      cancelSceneGeneration: vi.fn(),
      submitFeedback: vi.fn(),
      getOwnedLibraryScenePack: vi.fn(),
    };
    const close = vi.fn();
    const props = {
      isOpen: true,
      passage,
      onClose: close,
      connection: { mode: 'demo' as const, client },
    };
    const view = render(<ScenePanelContent {...props} />);
    expect(screen.getByText('A silver bridge.')).toBeTruthy();
    expect(screen.queryByText('1 Ink')).toBeNull();
    expect(screen.getByText(/stays in this tab/i)).toBeTruthy();
    fireEvent.change(screen.getByRole('combobox'), { target: { value: 'monochrome-sketch' } });
    fireEvent.click(screen.getByRole('button', { name: 'Preview scene' }));
    await waitFor(() => expect(screen.getByAltText('Sample illustration')).toBeTruthy());
    expect(client.createSceneGeneration).toHaveBeenCalledWith({
      ...passage,
      stylePreset: 'monochrome-sketch',
    });
    view.rerender(<ScenePanelContent {...props} generationId={scene.id} />);
    fireEvent.click(screen.getByRole('button', { name: 'Back to book' }));
    expect(close).toHaveBeenCalledOnce();
    view.unmount();
    expect(client.getOwnedLibraryScenePack).not.toHaveBeenCalled();
    for (const spy of [fetch, spies.sdk, spies.clear, spies.write])
      expect(spy).not.toHaveBeenCalled();
  });
});
