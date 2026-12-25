import { NextRequest } from 'next/server';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { GET, POST } from '@/app/api/tts/edge/route';
import { getShortcutsForDisplay, loadShortcuts } from '@/helpers/shortcuts';
import {
  isLearningBoredAnnotationAllowed,
  LEARNINGBORED_PRIVATE_BETA_DISABLED_MESSAGE,
} from '@/integrations/learningbored/private-beta-policy';
import { EdgeSpeechTTS } from '@/libs/edgeTTS';
import { WebSpeechClient } from '@/services/tts/WebSpeechClient';
import { validateUserAndToken } from '@/utils/access';
import { fetchWithAuth } from '@/utils/fetch';

vi.mock('@/utils/access', () => ({ validateUserAndToken: vi.fn(async () => ({})) }));
vi.mock('@/utils/fetch', () => ({ fetchWithAuth: vi.fn(async () => new Response()) }));
vi.mock('@/services/environment', () => ({
  getAPIBaseUrl: () => 'https://reader.invalid/api',
  isTauriAppPlatform: () => false,
}));
vi.mock('isomorphic-ws', () => ({
  default: class {
    constructor() {
      throw new Error('Unexpected speech connection');
    }
  },
}));

const payload = {
  lang: 'en',
  voice: 'en-US-AriaNeural',
  text: 'A fictional line.',
  rate: 1,
  pitch: 1,
};

describe('LearningBored Read Aloud policy', () => {
  afterEach(() => {
    vi.unstubAllEnvs();
    vi.unstubAllGlobals();
    vi.clearAllMocks();
    localStorage.clear();
  });

  it('disables the saved Speak action, custom shortcuts and the shortcut guide', () => {
    vi.stubEnv('NEXT_PUBLIC_LEARNINGBORED_DEPLOYMENT_PROFILE', 'private_beta');
    localStorage.setItem('customShortcuts', JSON.stringify({ onReadAloudSelection: ['ctrl+a'] }));
    expect(isLearningBoredAnnotationAllowed('tts')).toBe(false);
    const shortcuts = loadShortcuts();
    expect(shortcuts.onReadAloudSelection.keys).toEqual([]);
    expect(shortcuts.onToggleTTS.keys).toEqual([]);
    expect(shortcuts.onTTSPlayPause.keys).toEqual([]);
    expect(shortcuts.onTTSGoNextSentence.keys).toEqual([]);
    const labels = getShortcutsForDisplay(false).flatMap(({ items }) =>
      items.map(({ description }) => description),
    );
    expect(labels).not.toContain('Toggle Text to Speech');
    expect(labels).not.toContain('Read Aloud Selection');
  });

  it.each(['wss', 'https'] as const)(
    'blocks Edge %s before synthesis or fallback',
    async (protocol) => {
      vi.stubEnv('NEXT_PUBLIC_LEARNINGBORED_DEPLOYMENT_PROFILE', 'private_beta');
      const fetcher = vi.fn();
      vi.stubGlobal('fetch', fetcher);
      await expect(new EdgeSpeechTTS(protocol).create(payload)).rejects.toThrow(
        LEARNINGBORED_PRIVATE_BETA_DISABLED_MESSAGE,
      );
      expect(fetcher).not.toHaveBeenCalled();
      expect(fetchWithAuth).not.toHaveBeenCalled();
    },
  );

  it('does not let the browser select a remote or default speech voice', async () => {
    vi.stubEnv('NEXT_PUBLIC_LEARNINGBORED_DEPLOYMENT_PROFILE', 'private_beta');
    const synth = { getVoices: vi.fn(() => [{ localService: false }]), speak: vi.fn() };
    vi.stubGlobal('speechSynthesis', synth);
    const client = new WebSpeechClient();
    expect(await client.init()).toBe(false);
    expect(synth.getVoices).not.toHaveBeenCalled();
    const speech = client.speak('<speak>A fictional line.</speak>', new AbortController().signal);
    expect((await speech.next()).done).toBe(true);
    expect(synth.speak).not.toHaveBeenCalled();
  });

  it.each([
    ['private_beta', 'false'],
    ['unknown', 'false'],
    [undefined, 'true'],
  ])(
    'blocks voice discovery and synthesis before auth or reading text (%s, %s)',
    async (profile, flag) => {
      vi.stubEnv('NEXT_PUBLIC_LEARNINGBORED_DEPLOYMENT_PROFILE', profile);
      vi.stubEnv('NEXT_PUBLIC_LEARNINGBORED_ENABLED', flag);
      for (const route of [GET, POST]) {
        const request = new NextRequest('https://reader.invalid/api/tts/edge', {
          method: route === GET ? 'GET' : 'POST',
          body: route === GET ? undefined : JSON.stringify({ input: payload.text }),
        });
        const response = await route(request);
        expect(response.status).toBe(403);
        expect(await response.json()).toEqual({
          error: LEARNINGBORED_PRIVATE_BETA_DISABLED_MESSAGE,
        });
        expect(request.bodyUsed).toBe(false);
      }
      expect(validateUserAndToken).not.toHaveBeenCalled();
    },
  );

  it('keeps ordinary Readest shortcuts, synthesis and route authentication', async () => {
    vi.stubEnv('NEXT_PUBLIC_LEARNINGBORED_DEPLOYMENT_PROFILE', undefined);
    vi.stubEnv('NEXT_PUBLIC_LEARNINGBORED_ENABLED', 'false');
    expect(isLearningBoredAnnotationAllowed('tts')).toBe(true);
    expect(loadShortcuts().onToggleTTS.keys).toContain('t');
    expect(loadShortcuts().onReadAloudSelection.keys).toContain('ctrl+r');
    await new EdgeSpeechTTS('https').create(payload);
    expect(fetchWithAuth).toHaveBeenCalledOnce();
    const response = await GET(new NextRequest('https://reader.invalid/api/tts/edge'));
    expect(validateUserAndToken).toHaveBeenCalledOnce();
    expect(await response.json()).toEqual({ error: 'Not authenticated' });
  });
});
