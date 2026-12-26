import { createGateway, embed, embedMany, streamText } from 'ai';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { POST as chat } from '@/app/api/ai/chat/route';
import { POST as embedTexts } from '@/app/api/ai/embed/route';
import { LEARNINGBORED_PRIVATE_BETA_DISABLED_MESSAGE as disabled } from '@/integrations/learningbored/private-beta-policy';
import { DEFAULT_AI_SETTINGS } from '@/services/ai/constants';
import { getAIProvider } from '@/services/ai/providers';
import { indexBook } from '@/services/ai/ragService';
import { aiStore } from '@/services/ai/storage/aiStore';
import { loadSettings, saveSettings } from '@/services/settingsService';
import { validateUserAndToken } from '@/utils/access';
import type { FileSystem } from '@/types/system';

const saved = vi.hoisted(() => ({
  aiSettings: { enabled: true, aiGatewayApiKey: 'fictional' },
  globalViewSettings: { proofreadRules: [{ scope: 'library', pattern: 'A private selection' }] },
  kosync: { deviceId: 'fixture' },
  autoUpload: false,
}));
const write = vi.hoisted(() => vi.fn());
vi.mock('@/services/persistence', () => ({
  safeLoadJSON: vi.fn(async () => structuredClone(saved)),
  safeSaveJSON: write,
}));
vi.mock('@/utils/access', () => ({
  validateUserAndToken: vi.fn(async () => ({ user: {}, token: 'fixture' })),
}));
vi.mock('ai-sdk-ollama', () => ({ createOllama: vi.fn() }));
vi.mock('ai', () => ({
  createGateway: vi.fn(() => Object.assign(vi.fn(), { embeddingModel: vi.fn() })),
  streamText: vi.fn(() => ({ toTextStreamResponse: () => new Response() })),
  embed: vi.fn(async () => ({ embedding: [1] })),
  embedMany: vi.fn(async () => ({ embeddings: [[1]] })),
}));

const context = {
  fs: { getPrefix: async () => 'Books' } as unknown as FileSystem,
  isAppDataSandbox: false,
  isMobile: false,
  isEink: false,
};
const routes = [
  { route: chat, payload: { messages: [{ role: 'user', content: 'Fictional note' }] } },
  { route: embedTexts, payload: { texts: ['Fictional note'], single: true } },
  { route: embedTexts, payload: { texts: ['Fictional note'], single: false } },
];

function request(payload: object) {
  return new Request('https://reader.invalid/', {
    method: 'POST',
    body: JSON.stringify({ ...payload, apiKey: 'fixture' }),
  });
}

describe('shared Reader settings and inherited assistant', () => {
  afterEach(() => {
    vi.unstubAllEnvs();
    vi.unstubAllGlobals();
    vi.clearAllMocks();
  });

  it.each(['private_beta', 'misspelled'])(
    'rejects %s requests before parsing or dispatch',
    async (profile) => {
      vi.stubEnv('NEXT_PUBLIC_LEARNINGBORED_DEPLOYMENT_PROFILE', profile);
      for (const { route, payload } of routes) {
        const req = request(payload);
        expect((await route(req)).status).toBe(403);
        expect(req.bodyUsed).toBe(false);
      }
      expect(validateUserAndToken).not.toHaveBeenCalled();
      expect(createGateway).not.toHaveBeenCalled();
    },
  );

  it('ignores stored provider details and unowned corrections on load and save', async () => {
    vi.stubEnv('NEXT_PUBLIC_LEARNINGBORED_DEPLOYMENT_PROFILE', 'private_beta');
    const settings = await loadSettings(context);
    expect(settings.aiSettings).toEqual(DEFAULT_AI_SETTINGS);
    expect(settings.globalViewSettings.proofreadRules ?? []).toEqual([]);
    expect(settings.autoUpload).toBe(false);
    await saveSettings(context.fs, {
      ...settings,
      globalViewSettings: {
        ...settings.globalViewSettings,
        proofreadRules: [
          {
            id: 'legacy',
            scope: 'library',
            pattern: 'A private selection',
            replacement: 'corrected',
            enabled: true,
            isRegex: false,
            order: 1,
          },
        ],
      },
      aiSettings: { ...settings.aiSettings, ...saved.aiSettings },
    });
    const written = write.mock.calls.at(-1)?.[3];
    expect(written.aiSettings).toEqual(DEFAULT_AI_SETTINGS);
    expect(written.autoUpload).toBe(false);
    expect(JSON.stringify(written)).not.toContain('A private selection');
  });

  it('blocks both providers, indexing and shared history even with saved settings enabled', async () => {
    vi.stubEnv('NEXT_PUBLIC_LEARNINGBORED_ENABLED', 'true');
    const open = vi.fn(() => {
      throw new Error('Opened shared history');
    });
    vi.stubGlobal('indexedDB', { open });
    const prefs = { ...DEFAULT_AI_SETTINGS, ...saved.aiSettings };
    expect(() => getAIProvider(prefs)).toThrow(disabled);
    expect(() => getAIProvider({ ...prefs, provider: 'ai-gateway' })).toThrow(disabled);
    await expect(indexBook({}, 'same-book', prefs)).rejects.toThrow(disabled);
    await expect(aiStore.getConversations('same-book')).rejects.toThrow(disabled);
    await expect(aiStore.getMessages('same-thread')).rejects.toThrow(disabled);
    expect(open).not.toHaveBeenCalled();
    expect(createGateway).not.toHaveBeenCalled();
  });

  it('keeps ordinary Readest settings and authenticated providers available', async () => {
    vi.stubEnv('NEXT_PUBLIC_LEARNINGBORED_DEPLOYMENT_PROFILE', undefined);
    vi.stubEnv('NEXT_PUBLIC_LEARNINGBORED_ENABLED', undefined);
    const settings = await loadSettings(context);
    expect(settings.aiSettings).toMatchObject(saved.aiSettings);
    expect(settings.globalViewSettings.proofreadRules).toEqual(
      saved.globalViewSettings.proofreadRules,
    );
    for (const { route, payload } of routes)
      expect((await route(request(payload))).status).toBe(200);
    expect(validateUserAndToken).toHaveBeenCalledTimes(3);
    expect(streamText).toHaveBeenCalledOnce();
    expect(embed).toHaveBeenCalledOnce();
    expect(embedMany).toHaveBeenCalledOnce();
  });
});
