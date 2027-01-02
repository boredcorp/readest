import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { NextRequest } from 'next/server';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { POST } from '@/app/api/metadata/search/route';
import BookDetailEdit from '@/components/metadata/BookDetailEdit';
import { LEARNINGBORED_PRIVATE_BETA_DISABLED_MESSAGE } from '@/integrations/learningbored/private-beta-policy';
import { searchMetadata } from '@/libs/metadata';
import { validateUserAndToken } from '@/utils/access';
import { fetchWithAuth } from '@/utils/fetch';

const search = vi.hoisted(() => vi.fn(async () => []));
vi.mock('@/services/metadata/service', () => ({
  MetadataService: class {
    search = search;
  },
}));
vi.mock('@/services/environment', () => ({ getAPIBaseUrl: () => 'https://reader.invalid/api' }));
vi.mock('@/utils/access', () => ({
  validateUserAndToken: vi.fn(async () => ({ user: {}, token: 'fictional' })),
}));
vi.mock('@/utils/fetch', () => ({
  fetchWithAuth: vi.fn(async () => Response.json({ success: true, data: [] })),
}));
vi.mock('@/context/EnvContext', () => ({ useEnv: () => ({}) }));
vi.mock('@/hooks/useFileSelector', () => ({ useFileSelector: () => ({}) }));
vi.mock('@/hooks/useTranslation', () => ({ useTranslation: () => (key: string) => key }));
vi.mock('@/components/BookCover', () => ({ default: () => null }));
vi.mock('@/utils/book', () => ({
  flattenContributors: () => '',
  formatAuthors: String,
  formatPublisher: String,
  formatTitle: String,
}));

const metadata = { title: 'The Moon Garden', author: 'A. Sprout', language: 'en' };
function editor() {
  const change = vi.fn();
  const retrieve = vi.fn();
  render(
    <BookDetailEdit
      book={{ ...metadata, hash: 'moon', format: 'EPUB', createdAt: 1, updatedAt: 1 }}
      metadata={metadata}
      lockedFields={{}}
      fieldErrors={{}}
      fieldSources={{}}
      searchLoading={false}
      onFieldChange={change}
      onAutoRetrieve={retrieve}
      onToggleFieldLock={vi.fn()}
      onCancel={vi.fn()}
      onLockAll={vi.fn()}
      onUnlockAll={vi.fn()}
      onReset={vi.fn()}
      onSave={vi.fn()}
    />,
  );
  return { change, retrieve };
}

function request() {
  return new NextRequest('https://reader.invalid/api/metadata/search', {
    method: 'POST',
    body: JSON.stringify(metadata),
  });
}

describe('book metadata privacy', () => {
  afterEach(() => {
    cleanup();
    vi.unstubAllEnvs();
    vi.clearAllMocks();
  });

  it('keeps manual editing and local covers without an online lookup button', () => {
    vi.stubEnv('NEXT_PUBLIC_LEARNINGBORED_DEPLOYMENT_PROFILE', 'private_beta');
    const { change } = editor();
    fireEvent.change(screen.getByDisplayValue(metadata.title), { target: { value: 'New title' } });
    expect(change).toHaveBeenCalledWith('title', 'New title');
    expect(screen.getByTitle('Change cover image')).toBeTruthy();
    expect(screen.queryByTitle('Auto-Retrieve Metadata')).toBeNull();
  });

  it('blocks direct client calls before transmitting title or author', async () => {
    vi.stubEnv('NEXT_PUBLIC_LEARNINGBORED_ENABLED', 'true');
    await expect(searchMetadata(metadata)).rejects.toThrow(
      LEARNINGBORED_PRIVATE_BETA_DISABLED_MESSAGE,
    );
    expect(fetchWithAuth).not.toHaveBeenCalled();
  });

  it.each(['private_beta', 'misspelled'])(
    'rejects %s requests before parsing or provider access',
    async (profile) => {
      vi.stubEnv('NEXT_PUBLIC_LEARNINGBORED_DEPLOYMENT_PROFILE', profile);
      const req = request();
      const response = await POST(req);
      expect(response.status).toBe(403);
      expect(req.bodyUsed).toBe(false);
      expect(validateUserAndToken).not.toHaveBeenCalled();
      expect(search).not.toHaveBeenCalled();
    },
  );

  it('keeps ordinary Readest lookup available', async () => {
    vi.stubEnv('NEXT_PUBLIC_LEARNINGBORED_DEPLOYMENT_PROFILE', undefined);
    vi.stubEnv('NEXT_PUBLIC_LEARNINGBORED_ENABLED', undefined);
    const { retrieve } = editor();
    fireEvent.click(screen.getByTitle('Auto-Retrieve Metadata'));
    expect(retrieve).toHaveBeenCalledOnce();
    await expect(searchMetadata(metadata)).resolves.toEqual([]);
    expect(fetchWithAuth).toHaveBeenCalledOnce();
    expect((await POST(request())).status).toBe(200);
    expect(search).toHaveBeenCalledWith(metadata);
  });
});
