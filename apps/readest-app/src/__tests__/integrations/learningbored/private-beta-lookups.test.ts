import { cleanup, renderHook } from '@testing-library/react';
import type { NextApiRequest, NextApiResponse } from 'next';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { useTextTranslation } from '@/app/reader/hooks/useTextTranslation';
import { getShortcutsForDisplay, loadShortcuts } from '@/helpers/shortcuts';
import { useTranslator } from '@/hooks/useTranslator';
import { LEARNINGBORED_PRIVATE_BETA_DISABLED_MESSAGE } from '@/integrations/learningbored/private-beta-policy';
import translate from '@/pages/api/deepl/translate';
import { getTranslator, getTranslators } from '@/services/translators';
import { runMiddleware } from '@/utils/cors';

vi.mock('@/utils/cors', () => ({ corsAllMethods: {}, runMiddleware: vi.fn() }));
vi.mock('@/services/translators/cache', () => ({ getFromCache: vi.fn(), storeInCache: vi.fn() }));
vi.mock('@/store/readerStore', () => ({
  useReaderStore: () => ({
    getViewSettings: () => ({ translationEnabled: true, translationProvider: 'google' }),
    getProgress: () => null,
    setIsLoading: vi.fn(),
  }),
}));
vi.mock('@/utils/access', () => ({ validateUserAndToken: vi.fn() }));
vi.mock('@/utils/usage', () => ({ UsageStatsManager: {} }));
vi.mock('@opennextjs/cloudflare', () => ({ getCloudflareContext: vi.fn() }));
vi.mock('@/context/AuthContext', () => ({ useAuth: () => ({ token: 'fictional' }) }));
vi.mock('@/hooks/useTranslation', () => ({ useTranslation: () => (key: string) => key }));

describe('LearningBored external lookups', () => {
  afterEach(() => {
    cleanup();
    vi.unstubAllEnvs();
    vi.unstubAllGlobals();
    vi.clearAllMocks();
    localStorage.clear();
  });

  it('ignores a saved full-book translation preference before observing book or contents text', () => {
    vi.stubEnv('NEXT_PUBLIC_LEARNINGBORED_DEPLOYMENT_PROFILE', 'private_beta');
    const observer = vi.fn();
    vi.stubGlobal('IntersectionObserver', observer);
    const view = document.createElement('div');
    view.textContent = 'A fictional lesson.';
    renderHook(() => useTextTranslation('book', view));
    expect(observer).not.toHaveBeenCalled();
  });

  it('keeps local tools while excluding external tools from the two selection menus', async () => {
    vi.stubEnv('NEXT_PUBLIC_LEARNINGBORED_DEPLOYMENT_PROFILE', 'private_beta');
    const { annotationToolButtons, annotationToolQuickActions } =
      await import('@/app/reader/components/annotator/AnnotationTools');
    for (const buttons of [annotationToolButtons, annotationToolQuickActions]) {
      const tools = buttons.map(({ type }) => type);
      expect(tools).toContain('copy');
      expect(tools).toContain('search');
      expect(tools).not.toContain('translate');
      expect(tools).not.toContain('dictionary');
      expect(tools).not.toContain('wikipedia');
      expect(tools).not.toContain('tts');
    }
  });

  it.each([
    ['private_beta', 'false'],
    ['unknown', 'false'],
    [undefined, 'true'],
  ])(
    'blocks providers and the translation proxy for profile %s and flag %s',
    async (profile, flag) => {
      vi.stubEnv('NEXT_PUBLIC_LEARNINGBORED_DEPLOYMENT_PROFILE', profile);
      vi.stubEnv('NEXT_PUBLIC_LEARNINGBORED_ENABLED', flag);
      const fetcher = vi.fn();
      vi.stubGlobal('fetch', fetcher);
      const res = { status: vi.fn().mockReturnThis(), json: vi.fn() };
      await translate({ method: 'POST' } as NextApiRequest, res as unknown as NextApiResponse);
      expect(res.status).toHaveBeenCalledWith(403);
      expect(res.json).toHaveBeenCalledWith({ error: LEARNINGBORED_PRIVATE_BETA_DISABLED_MESSAGE });
      expect(runMiddleware).not.toHaveBeenCalled();
      expect(getTranslators()).toEqual([]);
      expect(getTranslator('google')).toBeUndefined();
      const { result } = renderHook(() => useTranslator({ provider: 'google' }));
      await expect(result.current.translate(['A fictional line'])).rejects.toThrow(
        LEARNINGBORED_PRIVATE_BETA_DISABLED_MESSAGE,
      );
      expect(fetcher).not.toHaveBeenCalled();
    },
  );

  it('disables custom lookup shortcuts and removes them from the help screen', () => {
    vi.stubEnv('NEXT_PUBLIC_LEARNINGBORED_DEPLOYMENT_PROFILE', 'private_beta');
    localStorage.setItem('customShortcuts', JSON.stringify({ onDictionarySelection: ['ctrl+a'] }));
    const shortcuts = loadShortcuts();
    expect(shortcuts.onTranslateSelection.keys).toEqual([]);
    expect(shortcuts.onWikipediaSelection.keys).toEqual([]);
    expect(shortcuts.onDictionarySelection.keys).toEqual([]);
    expect(shortcuts.onSearchSelection.keys).toContain('ctrl+f');
    const descriptions = getShortcutsForDisplay(false).flatMap(({ items }) =>
      items.map(({ description }) => description),
    );
    expect(descriptions).toContain('Search Selection');
    expect(descriptions).not.toContain('Translate Selection');
    expect(descriptions).not.toContain('Dictionary Lookup');
    expect(descriptions).not.toContain('Wikipedia Lookup');
  });

  it('keeps upstream providers, shortcuts and request handling available outside LearningBored', async () => {
    vi.stubEnv('NEXT_PUBLIC_LEARNINGBORED_DEPLOYMENT_PROFILE', undefined);
    vi.stubEnv('NEXT_PUBLIC_LEARNINGBORED_ENABLED', 'false');
    expect(getTranslator('google')?.name).toBe('google');
    expect(loadShortcuts().onTranslateSelection.keys).toContain('ctrl+t');
    const res = { status: vi.fn().mockReturnThis(), json: vi.fn() };
    await translate({ method: 'GET' } as NextApiRequest, res as unknown as NextApiResponse);
    expect(res.status).toHaveBeenCalledWith(405);
    expect(runMiddleware).toHaveBeenCalledOnce();
  });
});
