import { act, cleanup, renderHook } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';

import { useSync } from '@/hooks/useSync';

const pullChanges = vi.fn();
vi.mock('next/navigation', () => ({ useRouter: () => ({}) }));
vi.mock('@/context/EnvContext', () => ({ useEnv: () => ({}) }));
vi.mock('@/context/SyncContext', () => ({
  useSyncContext: () => ({ syncClient: { pullChanges } }),
}));
vi.mock('@/store/settingsStore', () => {
  const state = { settings: { version: 1 }, setSettings: vi.fn(), saveSettings: vi.fn() };
  return { useSettingsStore: Object.assign(() => state, { getState: () => state }) };
});
vi.mock('@/store/readerStore', () => ({ useReaderStore: () => ({}) }));
vi.mock('@/store/bookDataStore', () => ({ useBookDataStore: () => ({}) }));
vi.mock('@/utils/nav', () => ({ navigateToLogin: vi.fn() }));
vi.mock('@/utils/transform', () => ({
  transformBookFromDB: (book: { deleted_at: string | null }) => ({ deletedAt: book.deleted_at }),
  transformBookConfigFromDB: vi.fn(),
  transformBookNoteFromDB: vi.fn(),
}));

afterEach(() => {
  cleanup();
  vi.unstubAllEnvs();
  pullChanges.mockReset();
});

it('does not rewind the private cursor when only an older deletion is replayed', async () => {
  vi.stubEnv('NEXT_PUBLIC_LEARNINGBORED_DEPLOYMENT_PROFILE', 'private_beta');
  const cursor = Date.parse('2026-01-15T12:05:00Z');
  const deleted = new Date(cursor - 300_000).toISOString();
  pullChanges
    .mockResolvedValueOnce({ books: [{ updated_at: new Date(cursor).toISOString() }] })
    .mockResolvedValueOnce({ books: [{ updated_at: deleted, deleted_at: deleted }] });
  const { result } = renderHook(() => useSync());
  const pull = () => act(async () => void (await result.current.syncBooks([], 'pull')));
  await pull();
  await pull();
  expect(result.current.syncedBooks).toEqual([{ deletedAt: deleted }]);
  expect(result.current.lastSyncedAtBooks).toBe(cursor);
});

it('pulls a removal published exactly one millisecond after the previous book revision', async () => {
  vi.stubEnv('NEXT_PUBLIC_LEARNINGBORED_DEPLOYMENT_PROFILE', 'private_beta');
  const cursor = Date.parse('2026-01-15T12:00:00Z');
  const deleted = new Date(cursor - 1000).toISOString();
  let revision = cursor;
  // The sync endpoint returns only changes strictly newer than the requested cursor.
  pullChanges.mockImplementation(async (since: number) => ({
    books:
      revision > since
        ? [
            {
              updated_at: new Date(revision).toISOString(),
              deleted_at: revision === cursor ? null : deleted,
            },
          ]
        : [],
  }));
  const { result } = renderHook(() => useSync());
  const pull = () =>
    act(async () => {
      await result.current.syncBooks([], 'pull');
    });
  await pull();
  expect(result.current.lastSyncedAtBooks).toBe(cursor);
  revision++;
  await pull();
  expect(result.current.syncedBooks).toEqual([{ deletedAt: deleted }]);
  expect(result.current.lastSyncedAtBooks).toBe(revision);
  await pull();
  expect(result.current.syncedBooks).toEqual([]);
});
