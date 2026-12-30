import { cleanup, renderHook, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { useDemoBooks } from '@/app/library/hooks/useDemoBooks';
import libraryEn from '@/data/demo/library.en.json';
import libraryZh from '@/data/demo/library.zh.json';

const { getAppService, importBook, isWeb, isStoryBored, language } = vi.hoisted(() => {
  const importBook = vi.fn(async (url: string) => ({ url }));
  return {
    getAppService: vi.fn(async () => ({ importBook })),
    importBook,
    isWeb: vi.fn(() => true),
    isStoryBored: vi.fn(() => true),
    language: vi.fn(() => 'en'),
  };
});

vi.mock('@/context/EnvContext', () => ({ useEnv: () => ({ envConfig: { getAppService } }) }));
vi.mock('@/services/environment', () => ({ isWebAppPlatform: isWeb }));
vi.mock('@/integrations/storybored/client', () => ({ isStoryBoredReaderEnabled: isStoryBored }));
vi.mock('@/utils/misc', () => ({ getUserLang: language }));

const flag = 'demoBooksFetched';

describe('useDemoBooks', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    isWeb.mockReturnValue(true);
    isStoryBored.mockReturnValue(true);
  });

  afterEach(() => {
    cleanup();
    vi.restoreAllMocks();
    localStorage.removeItem(flag);
  });

  it.each([null, 'true'])(
    'skips StoryBored web samples without touching the marker (%s)',
    (value) => {
      if (value) localStorage.setItem(flag, value);
      const read = vi.spyOn(Storage.prototype, 'getItem');
      const write = vi.spyOn(Storage.prototype, 'setItem');

      const { result } = renderHook(useDemoBooks);

      expect(result.current).toEqual([]);
      expect(getAppService).not.toHaveBeenCalled();
      expect(read).not.toHaveBeenCalledWith(flag);
      expect(write).not.toHaveBeenCalledWith(flag, expect.anything());
      expect(localStorage.getItem(flag)).toBe(value);
    },
  );

  it.each([
    ['en', libraryEn.library],
    ['zh', libraryZh.library],
    ['ja', libraryEn.library],
  ] as const)(
    'keeps the normal one-time web import for %s outside StoryBored',
    async (lang, urls) => {
      isStoryBored.mockReturnValue(false);
      language.mockReturnValue(lang);
      const { result, unmount } = renderHook(useDemoBooks);
      await waitFor(() => expect(result.current).toEqual(urls.map((url) => ({ url }))));
      expect(importBook).toHaveBeenCalledTimes(urls.length);
      expect(localStorage.getItem(flag)).toBe('true');
      unmount();

      renderHook(useDemoBooks);
      expect(getAppService).toHaveBeenCalledTimes(1);
    },
  );

  it('keeps sample imports off outside web', () => {
    isWeb.mockReturnValue(false);
    isStoryBored.mockReturnValue(false);
    renderHook(useDemoBooks);
    expect(getAppService).not.toHaveBeenCalled();
    expect(localStorage.getItem(flag)).toBeNull();
  });
});
