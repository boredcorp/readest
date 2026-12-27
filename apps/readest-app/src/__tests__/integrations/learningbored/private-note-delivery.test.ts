import { act, cleanup, renderHook } from '@testing-library/react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { useNotesSync } from '@/app/reader/hooks/useNotesSync';
import { useSync } from '@/hooks/useSync';
import type { BookConfig, BookNote } from '@/types/book';
import { eventDispatcher } from '@/utils/event';
import { transformBookNoteToDB } from '@/utils/transform';
import { noteEditTime } from '@/integrations/learningbored/private-note-sync';

const key = 'book-view';
const book = { hash: 'book', format: 'PDF', createdAt: 1 };
const owner = { id: 'owner' };
const note: BookNote = {
  id: 'local',
  type: 'annotation',
  cfi: 'epubcfi(/6/4)',
  xpointer0: 'position',
  createdAt: 1,
  updatedAt: 2_000,
  note: 'Fictional note',
};
let config: BookConfig;
const pushChanges = vi.fn();
const pullChanges = vi.fn();
const readFile = vi.fn();
const deviceRemoved = vi.fn();

vi.mock('next/navigation', () => ({ useRouter: () => ({}) }));
vi.mock('@/context/EnvContext', () => ({
  useEnv: () => ({ envConfig: { getAppService: async () => ({ readFile }) } }),
}));
vi.mock('@/integrations/learningbored/library-account', () => ({
  librarySyncOwner: () => owner.id,
}));
vi.mock('@/integrations/learningbored/download-removal', () => ({
  deviceRemoved: (...args: unknown[]) => deviceRemoved(...args),
}));
vi.mock('@/context/AuthContext', () => ({ useAuth: () => ({ user: owner }) }));
vi.mock('@/context/SyncContext', () => ({
  useSyncContext: () => ({ syncClient: { pullChanges, pushChanges } }),
}));
vi.mock('@/store/settingsStore', () => {
  const state = { settings: { version: 1 }, setSettings: vi.fn(), saveSettings: vi.fn() };
  return { useSettingsStore: Object.assign(() => state, { getState: () => state }) };
});
vi.mock('@/store/readerStore', () => ({
  useReaderStore: () => ({ getView: vi.fn(), setIsSyncing: vi.fn() }),
}));
vi.mock('@/store/bookDataStore', () => ({
  useBookDataStore: () => ({
    getBookData: () => ({ book }),
    getConfig: () => config,
    setConfig: (_key: string, patch: Partial<BookConfig>) => {
      config = { ...config, ...patch };
    },
  }),
}));
vi.mock('@/utils/nav', () => ({ navigateToLogin: vi.fn() }));
vi.mock('@/utils/cfi', () => ({ getIndexFromCfi: () => 0 }));
vi.mock('@/utils/xcfi', () => ({}));
vi.mock('@/hooks/useTranslation', () => ({ useTranslation: () => (key: string) => key }));

function acknowledge({ notes }: { notes: BookNote[] }) {
  return { notes: notes.map((row) => transformBookNoteToDB(row, owner.id)) };
}
const advance = (ms: number) => act(async () => void (await vi.advanceTimersByTimeAsync(ms)));

beforeEach(() => {
  vi.useFakeTimers();
  vi.stubEnv('NEXT_PUBLIC_LEARNINGBORED_DEPLOYMENT_PROFILE', 'private_beta');
  config = { location: note.cfi, updatedAt: 1, booknotes: [] };
  readFile.mockResolvedValue(JSON.stringify([book]));
  pushChanges.mockImplementation(acknowledge);
  pullChanges.mockResolvedValue({ notes: [] });
});
afterEach(() => {
  cleanup();
  vi.useRealTimers();
  vi.unstubAllEnvs();
  vi.resetAllMocks();
});

it.each([
  { reason: 'replacement', rows: [{ ...book, createdAt: 3 }] },
  { reason: 'library removal', rows: [{ ...book, deletedAt: 4 }] },
  { reason: 'missing entry', rows: [] },
  { reason: 'device removal', rows: [book] },
])('checks queued and manual note edits against a later $reason', async ({ reason, rows }) => {
  config.booknotes = [{ ...note, deletedAt: 3_000 }];
  renderHook(() => useNotesSync(key));
  readFile.mockResolvedValue(JSON.stringify(rows));
  deviceRemoved.mockReturnValue(reason === 'device removal');
  await advance(10_000);
  await act(async () => eventDispatcher.dispatch('sync-book-progress', { bookKey: key }));
  expect(pushChanges).not.toHaveBeenCalled();
  expect(config.lastPushedAtNotes).toBeUndefined();
  expect(config.booknotes[0]!.deletedAt).toBe(3_000);
});

it('blocks stale progress and unreadable library state, then accepts the unchanged lifetime', async () => {
  const { result } = renderHook(() => useSync(key));
  const progress = { bookHash: book.hash, location: 'page-1', updatedAt: 22 };
  const send = () =>
    act(async () => {
      await result.current.syncConfigs([progress], book.hash, undefined, 'push');
    });
  pushChanges.mockResolvedValue({ configs: [] });
  readFile.mockResolvedValueOnce(JSON.stringify([{ ...book, createdAt: 8 }]));
  await send();
  readFile.mockRejectedValueOnce(new Error('unreadable'));
  await send();
  expect(pushChanges).not.toHaveBeenCalled();
  expect(config.lastPushedAtConfig).toBeUndefined();
  readFile.mockResolvedValueOnce(JSON.stringify([{ ...book, updatedAt: 15 }]));
  await send();
  expect(pushChanges).toHaveBeenCalledExactlyOnceWith({ configs: [progress] });
  expect(config.lastPushedAtConfig).toBe(Date.now());
});

it('retains the upload error after a successful pull, including an incomplete acknowledgement', async () => {
  const { result } = renderHook(() => useSync(key));
  const removed = { ...note, bookHash: book.hash, deletedAt: 3_000 };
  const send = () => act(async () => void (await result.current.syncNotes([removed], book.hash)));
  pushChanges.mockRejectedValueOnce(new Error('offline'));
  await send();
  expect(result.current.syncError).toBe('Error pushing changes');
  expect(config.lastPushedAtNotes).toBeUndefined();
  pushChanges.mockResolvedValueOnce({ notes: [] });
  await send();
  expect(result.current.syncError).toBe('Error pushing changes');
  expect(config.lastPushedAtNotes).toBeUndefined();
  pushChanges.mockResolvedValueOnce(acknowledge({ notes: [{ ...removed, deletedAt: null }] }));
  await send();
  expect(result.current.syncError).toBe('Error pushing changes');
  pushChanges.mockResolvedValueOnce(acknowledge({ notes: [{ ...removed, bookHash: 'other' }] }));
  await send();
  expect(result.current.syncError).toBe('Error pushing changes');
  await send();
  expect(result.current.syncError).toBeNull();
  expect(config.lastPushedAtNotes).toBe(Date.now());
});

it.each([1_000, 2_000, 3_000])(
  'does not acknowledge conflicting note text with server time %i',
  async (updatedAt) => {
    config.booknotes = [note];
    const conflict = acknowledge({
      notes: [{ ...note, bookHash: book.hash, note: 'Another version', updatedAt }],
    });
    pushChanges.mockResolvedValueOnce(conflict);
    pullChanges.mockResolvedValueOnce(conflict);
    renderHook(() => useNotesSync(key));
    await advance(10_000);
    expect(config.booknotes).toEqual([note]);
    expect(config.privateNoteReceipts?.[note.id]).toBeUndefined();
    expect(config.lastPushedAtNotes).toBeUndefined();
    await act(async () => eventDispatcher.dispatch('sync-book-progress', { bookKey: key }));
    expect(pushChanges).toHaveBeenCalledTimes(2);
    expect(config.privateNoteReceipts?.[note.id]).toBe('2000:0');
  },
);

it('retries only conflicting edits after a partially accepted batch', async () => {
  const removed = { ...note, id: 'removed', deletedAt: 3_000 };
  config.booknotes = [note, removed];
  pushChanges.mockResolvedValueOnce(
    acknowledge({
      notes: [
        { ...note, bookHash: book.hash, note: 'Another version', updatedAt: 4_000 },
        { ...removed, bookHash: book.hash },
      ],
    }),
  );
  renderHook(() => useNotesSync(key));
  await advance(10_000);
  expect(config.privateNoteReceipts).toEqual({ removed: '2000:3000' });
  expect(pushChanges).toHaveBeenCalledOnce();
  await act(async () => eventDispatcher.dispatch('sync-book-progress', { bookKey: key }));
  expect(pushChanges).toHaveBeenLastCalledWith({
    notes: [expect.objectContaining({ id: note.id })],
  });
});

it('honours retired IDs returned by POST even when a batched incremental pull has no rows', async () => {
  config.booknotes = [note];
  pushChanges.mockResolvedValueOnce(
    acknowledge({
      notes: [{ ...note, bookHash: book.hash, deletedAt: 1_000 }],
    }),
  );
  renderHook(() => useNotesSync(key));
  await advance(10_000);
  expect(config.booknotes[0]!.deletedAt).toBe(1_000);
  expect(pushChanges).toHaveBeenCalledOnce();
  expect(config.privateNoteReceipts?.[note.id]).toBe('2000:1000');
});

it.each([{ deletedAt: 3_000 }, { updatedAt: 3_000, note: 'Edited locally' }])(
  'retries the unacknowledged revision %o after pulling an unrelated future note, even on reopen',
  async (change) => {
    const pending = { ...note, ...change };
    config.booknotes = [pending];
    const remote = {
      ...note,
      id: 'other',
      bookHash: book.hash,
      updatedAt: Date.now() + 200_000_000,
    };
    pullChanges.mockResolvedValueOnce(acknowledge({ notes: [remote] }));
    pushChanges.mockRejectedValue(new Error('offline'));
    const first = renderHook(() => useNotesSync(key));
    await advance(30_000);
    expect(config.lastSyncedAtNotes).toBe(remote.updatedAt);
    expect(config.booknotes).toHaveLength(2);
    expect(pushChanges).toHaveBeenCalledOnce();
    first.unmount();
    config = JSON.parse(JSON.stringify(config));
    pushChanges.mockImplementation(acknowledge);
    const reopened = renderHook(() => useNotesSync(key));
    await advance(30_000);
    expect(pushChanges).toHaveBeenCalledTimes(2);
    expect(pushChanges).toHaveBeenLastCalledWith({
      notes: [expect.objectContaining({ id: note.id, ...change })],
    });
    reopened.unmount();
    renderHook(() => useNotesSync(key));
    await advance(30_000);
    expect(pushChanges).toHaveBeenCalledTimes(2);
  },
);

it('flushes the last rapid deletion while idle, then stops syncing', async () => {
  const { rerender } = renderHook(() => useNotesSync(key));
  await advance(500);
  config.booknotes = [{ ...note, updatedAt: Date.now() }];
  rerender();
  await advance(500);
  config.booknotes = [{ ...note, deletedAt: Date.now() }];
  rerender();
  await advance(4_000);
  expect(pushChanges).toHaveBeenCalledExactlyOnceWith({
    notes: [expect.objectContaining({ id: note.id, deletedAt: config.booknotes[0]!.deletedAt })],
  });
  const pulls = pullChanges.mock.calls.length;
  await advance(60_000);
  expect(pushChanges).toHaveBeenCalledOnce();
  expect(pullChanges).toHaveBeenCalledTimes(pulls);
});

it('tells the owner when a removal is still pending and never retries on unrelated pulls alone', async () => {
  const toast = vi.fn();
  eventDispatcher.on('toast', toast);
  try {
    config.booknotes = [{ ...note, deletedAt: Date.now() }];
    pushChanges.mockRejectedValue(new Error('offline'));
    pullChanges.mockResolvedValue(
      acknowledge({
        notes: [{ ...note, bookHash: book.hash, updatedAt: Date.now() + 10_000 }],
      }),
    );
    renderHook(() => useNotesSync(key));
    await advance(60_000);
    expect(config.booknotes[0]!.deletedAt).toBeTruthy();
    expect(pushChanges).toHaveBeenCalledOnce();
    expect(toast).toHaveBeenCalledExactlyOnceWith(
      expect.objectContaining({
        detail: expect.objectContaining({ type: 'error', message: expect.stringMatching(/sync/i) }),
      }),
    );
  } finally {
    eventDispatcher.off('toast', toast);
  }
});

it.each([0, 8_000])(
  'keeps deletion pending during a request delayed by %i ms and retries on manual sync or reconnect',
  async (delay) => {
    config.booknotes = [{ ...note }];
    let release!: () => void;
    pushChanges.mockImplementationOnce(
      ({ notes }: { notes: BookNote[] }) =>
        new Promise((resolve) => {
          release = () => resolve(acknowledge({ notes }));
        }),
    );
    const { rerender, unmount } = renderHook(() => useNotesSync(key));
    await advance(1_000);
    config.booknotes![0]!.deletedAt = Date.now();
    config.booknotes = [...config.booknotes!];
    rerender();
    pushChanges.mockRejectedValue(new Error('offline'));
    await advance(delay);
    expect(pushChanges).toHaveBeenCalledOnce();
    await act(async () => release());
    await advance(5_000);
    expect(pushChanges).toHaveBeenCalledTimes(2);
    expect(pushChanges).toHaveBeenLastCalledWith({
      notes: [expect.objectContaining({ deletedAt: expect.any(Number) })],
    });
    await act(async () => eventDispatcher.dispatch('sync-book-progress', { bookKey: key }));
    expect(pushChanges).toHaveBeenCalledTimes(3);
    pushChanges.mockImplementation(acknowledge);
    await act(async () => void window.dispatchEvent(new Event('online')));
    expect(pushChanges).toHaveBeenCalledTimes(4);
    unmount();
    await advance(30_000);
    expect(pushChanges).toHaveBeenCalledTimes(4);
  },
);

it.each([
  { updatedAt: 3_000, conflict: false },
  { updatedAt: 3_000, conflict: true },
  { updatedAt: 2_000, conflict: false },
  { updatedAt: 4_000, conflict: false },
])(
  'delivers an edit before the first insert receipt and preserves competing edits (%o)',
  async ({ updatedAt, conflict }) => {
    config.booknotes = [{ ...note }];
    const inserted = { ...note, bookHash: book.hash, updatedAt: 4_000 };
    const winner = conflict ? { ...inserted, note: 'Other device', updatedAt: 4_001 } : inserted;
    let release!: () => void;
    pushChanges
      .mockImplementationOnce(
        () =>
          new Promise((resolve) => {
            release = () => resolve(acknowledge({ notes: [inserted] }));
          }),
      )
      .mockImplementation(({ notes }: { notes: BookNote[] }) =>
        acknowledge({ notes: notes[0]!.updatedAt > winner.updatedAt ? notes : [winner] }),
      );
    pullChanges.mockResolvedValueOnce(acknowledge({ notes: [winner] }));
    const { rerender } = renderHook(() => useNotesSync(key));
    await advance(500);
    expect(pushChanges).toHaveBeenCalledOnce();
    // Changing the highlight style also updates createdAt while retaining the ID.
    config.booknotes = [
      {
        ...note,
        createdAt: updatedAt === 4_000 ? updatedAt : note.createdAt,
        updatedAt,
        style: 'underline',
        note: 'Edited while uploading',
      },
    ];
    rerender();
    await act(async () => release());
    await advance(10_000);
    expect(pushChanges).toHaveBeenCalledTimes(2);
    expect(pushChanges).toHaveBeenLastCalledWith({
      notes: [expect.objectContaining({ note: 'Edited while uploading', updatedAt: 4_001 })],
    });
    expect(config.booknotes[0]!.note).toBe('Edited while uploading');
    expect(config.privateNoteReceipts?.[note.id]).toBe(conflict ? '2000:0' : '4001:0');
    await advance(60_000);
    expect(pushChanges).toHaveBeenCalledTimes(2);
  },
);

it('retains the insert timestamp for the next deliberate edit when the incremental pull is empty', async () => {
  const future = Date.now() + 60_000;
  config.booknotes = [{ ...note }];
  const row = { ...note, bookHash: book.hash, updatedAt: future };
  pushChanges.mockResolvedValueOnce(acknowledge({ notes: [row] }));
  const { rerender } = renderHook(() => useNotesSync(key));
  await advance(10_000);
  expect(pushChanges).toHaveBeenCalledOnce();
  const saved = config.booknotes[0]!;
  expect(saved.updatedAt).toBe(future);
  expect(config.privateNoteReceipts?.[note.id]).toBe(`${future}:0`);
  config.booknotes = [{ ...saved, note: 'Changed later', updatedAt: noteEditTime(saved) }];
  rerender();
  await advance(10_000);
  expect(pushChanges).toHaveBeenCalledTimes(2);
  expect(pushChanges).toHaveBeenLastCalledWith({
    notes: [expect.objectContaining({ note: 'Changed later', updatedAt: future + 1 })],
  });
});

it('cancels the pending private timer on unmount', async () => {
  const { rerender, unmount } = renderHook(() => useNotesSync(key));
  await advance(1_000);
  config.booknotes = [{ ...note, deletedAt: Date.now() }];
  rerender();
  unmount();
  await advance(10_000);
  expect(pushChanges).not.toHaveBeenCalled();
});
