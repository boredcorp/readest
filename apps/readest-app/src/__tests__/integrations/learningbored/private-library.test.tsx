import { act, cleanup, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Book } from '@/types/book';

type TestSession = { user: { id: string }; access_token: string; refresh_token: string };
let sessionChanged: (event: string, session: TestSession | null) => void;
vi.mock('@/utils/supabase', () => ({
  supabase: {
    auth: {
      onAuthStateChange: (listener: typeof sessionChanged) => {
        sessionChanged = listener;
        return { data: { subscription: { unsubscribe: vi.fn() } } };
      },
      refreshSession: async () => {},
    },
  },
}));
vi.mock('posthog-js', () => ({ default: { identify: vi.fn() } }));
vi.mock('@/utils/event', () => ({ eventDispatcher: { dispatch: vi.fn() } }));
vi.mock('@/hooks/useTranslation', () => ({ useTranslation: () => (key: string) => key }));
vi.mock('@/utils/ua', () => ({ isSafariBrowser: () => false }));
vi.mock('@/utils/access', () => ({ getAccessToken: async () => localStorage.getItem('token') }));
vi.mock('@/services/environment', () => ({ getAPIBaseUrl: () => '/api', isPWA: () => false }));
vi.mock('@/services/appService', () => ({ BaseAppService: class {} }));
vi.mock('@/utils/book', () => ({ getLibraryFilename: () => 'library.json' }));
vi.mock('@/utils/misc', () => ({ getOSPlatform: () => 'macos', isValidURL: () => false }));
vi.mock('@/utils/file', () => ({ RemoteFile: class {} }));
vi.mock('@/services/constants', () => ({ LOCAL_BOOKS_SUBDIR: 'Readest/Books' }));

const session = (id: string, token = id) => ({
  user: { id },
  access_token: 'fiction-' + token,
  refresh_token: 'fiction-refresh',
});
const send = vi.fn();
const open = vi.fn((_name: string, _version: number) => {
  throw new Error('test database intercepted');
});
const result = { books: [], configs: [], notes: [] };
const change = (next: TestSession | null) =>
  act(() => sessionChanged(next ? 'SIGNED_IN' : 'SIGNED_OUT', next));

async function page() {
  const { AuthProvider } = await import('@/context/AuthContext');
  const { SyncClient } = await import('@/libs/sync');
  const { WebAppService } = await import('@/services/webAppService');
  render(
    <AuthProvider>
      <div>Library ready</div>
    </AuthProvider>,
  );
  return { client: new SyncClient(), fs: new WebAppService().fs };
}

describe('private web library ownership', () => {
  beforeEach(() => {
    vi.resetModules();
    vi.stubEnv('NEXT_PUBLIC_LEARNINGBORED_DEPLOYMENT_PROFILE', 'private_beta');
    vi.stubEnv('NEXT_PUBLIC_APP_PLATFORM', 'web');
    vi.stubGlobal('indexedDB', { open });
    vi.stubGlobal(
      'fetch',
      send.mockImplementation(async () => Response.json(result)),
    );
  });
  afterEach(() => {
    cleanup();
    localStorage.clear();
    vi.unstubAllEnvs();
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
    vi.clearAllMocks();
  });

  it('waits for Supabase even with a cached user and never syncs a signed-out library', async () => {
    localStorage.setItem('user', JSON.stringify({ id: 'a' }));
    localStorage.setItem('token', 'fiction-a');
    const { client } = await page();
    expect(screen.queryByText('Library ready')).toBeNull();
    change(null);
    expect(screen.getByText('Library ready')).toBeTruthy();
    localStorage.setItem('token', 'fiction-b');
    await expect(client.pushChanges({ books: [{ title: 'Local' }] })).rejects.toThrow();
    expect(send).not.toHaveBeenCalled();
  });

  it('merges stale snapshots in a single transaction without losing a local import or reviving a removal', async () => {
    await page();
    change(session('a'));
    const { WebAppService } = await import('@/services/webAppService');
    const app = new WebAppService();
    const path = 'Readest/Books/library.json';
    const removed = { hash: 'removed', createdAt: 1, deletedAt: 4, updatedAt: 4 };
    const local = { hash: 'local', createdAt: 7, updatedAt: 7 };
    const values = new Map([[path, JSON.stringify([removed, local])]]);
    const request = <T,>(result: T) => {
      const req = { result, onsuccess: () => {} };
      queueMicrotask(() => req.onsuccess());
      return req;
    };
    const tx = {
      oncomplete: () => {},
      onabort: () => {},
      abort: () => tx.onabort(),
      objectStore: () => ({
        get: (key: string) => request(values.has(key) ? { content: values.get(key) } : undefined),
        put: (entry: { path: string; content: string }) => {
          values.set(entry.path, entry.content);
          if (entry.path === path) queueMicrotask(() => tx.oncomplete());
        },
      }),
    };
    const transaction = vi.fn(() => tx);
    vi.stubGlobal('indexedDB', { open: () => request({ transaction, close: vi.fn() }) });
    const stale = {
      hash: 'removed',
      createdAt: 1,
      updatedAt: 9,
      deletedAt: null,
      coverImageUrl: 'blob:temp',
    };
    await app.saveLibraryBooks([stale as Book]);
    expect(transaction).toHaveBeenCalledExactlyOnceWith('files', 'readwrite');
    expect(JSON.parse(values.get(path)!)).toEqual([removed, local]);
    expect(values.get(path + '.bak')).toBe(values.get(path));
    await app.saveLibraryBooks([{ ...stale, createdAt: 10, updatedAt: 10 } as Book]);
    expect(JSON.parse(values.get(path)!)[0]).toMatchObject({ createdAt: 10, deletedAt: null });
    expect(values.get(path)).not.toContain('blob:temp');
    values.set(path, 'corrupt');
    await app.saveLibraryBooks([removed as Book]);
    expect(JSON.parse(values.get(path)!)[0]).toMatchObject({ createdAt: 10, deletedAt: null });
    expect(JSON.parse(values.get(path)!)[1]).toEqual(local);
    const skewed = { ...removed, createdAt: 10, deletedAt: 9 };
    await app.saveLibraryBooks([skewed as Book]);
    expect(JSON.parse(values.get(path)!)[0]).toEqual(skewed);
    await app.saveLibraryBooks([{ ...stale, createdAt: 10, updatedAt: 15 } as Book]);
    expect(JSON.parse(values.get(path)!)[0]).toEqual(skewed);
    expect(values.get(path + '.bak')).toBe(values.get(path));
    values.set(path, 'corrupt');
    values.set(path + '.bak', 'corrupt');
    await expect(app.saveLibraryBooks([])).rejects.toThrow('Could not save');
    expect(values.get(path)).toBe('corrupt');
  });

  it('enumerates only file keys in the active book directory when checking for aliases', async () => {
    const { fs } = await page();
    change(session('a'));
    const prefix = 'Readest/Books/test-hash/';
    const range = { lower: prefix, upper: prefix + '\uffff' };
    const bound = vi.fn(() => range);
    vi.stubGlobal('IDBKeyRange', { bound });
    const getAllKeys = vi.fn(() => {
      const request = {
        result: [prefix + 'first.epub', prefix + 'second.epub'],
        onsuccess: () => {},
      };
      queueMicrotask(() => request.onsuccess());
      return request;
    });
    vi.stubGlobal('indexedDB', {
      open: () => {
        const request = {
          result: { transaction: () => ({ objectStore: () => ({ getAllKeys }) }) },
          onsuccess: () => {},
        };
        queueMicrotask(() => request.onsuccess());
        return request;
      },
    });
    await expect(fs.listFileNames!('test-hash', 'Books')).resolves.toEqual([
      'first.epub',
      'second.epub',
    ]);
    expect(bound).toHaveBeenCalledWith(prefix, prefix + '\uffff');
    expect(getAllKeys).toHaveBeenCalledWith(range);
  });

  it('keeps identical books, configurations and resolved download paths separate across page loads', async () => {
    const databases = [];
    for (const id of ['a', 'b', null, 'a']) {
      const { fs } = await page();
      change(id ? session(id) : null);
      open.mockClear();
      await expect(fs.exists('library.json', 'Books')).rejects.toThrow('intercepted');
      await expect(fs.exists('same/config.json', 'Books')).rejects.toThrow('intercepted');
      await expect(fs.exists('Readest/Books/same/cover.png', 'None')).rejects.toThrow(
        'intercepted',
      );
      await expect(fs.exists('settings.json', 'Settings')).rejects.toThrow('intercepted');
      const [library, config, cover, settings] = open.mock.calls.map(([name]) => name);
      expect([config, cover]).toEqual([library, library]);
      expect(settings).toBe('AppFileSystem');
      databases.push(library);
      cleanup();
      vi.resetModules();
    }
    expect(databases[2]).toBe('AppFileSystem');
    expect(new Set(databases).size).toBe(3);
    expect(databases[0]).toBe(databases[3]);
  });

  it('retires old work even when saving the next session fails part way through', async () => {
    const { client } = await page();
    change(session('a'));
    await client.pullChanges(0, 'books');
    const setItem = Storage.prototype.setItem;
    vi.spyOn(Storage.prototype, 'setItem').mockImplementation(function (this: Storage, key, value) {
      if (key === 'user') throw new Error('Storage unavailable');
      setItem.call(this, key, value);
    });
    change(session('b'));
    expect(screen.queryByText('Library ready')).toBeNull();
    expect(screen.getByRole('alert').textContent).toContain('browser storage');
    await expect(client.pushChanges({ books: [{ title: 'A' }] })).rejects.toThrow();
    expect(send).toHaveBeenCalledOnce();
  });

  it('rejects late book, note and progress pushes and a stale pull across an account switch', async () => {
    const { client } = await page();
    const navigation = vi
      .spyOn(await import('@/integrations/learningbored/library-account'), 'restartLibrary')
      .mockImplementation(() => {});
    change(session('a'));
    let finish!: () => void;
    send.mockImplementationOnce(
      () =>
        new Promise<Response>((resolve) => {
          finish = () => resolve(Response.json(result));
        }),
    );
    const pull = client.pullChanges(0, 'books');
    await vi.waitFor(() => expect(send).toHaveBeenCalledOnce());
    change(session('b'));
    expect(navigation).toHaveBeenCalledOnce();
    finish();
    await expect(pull).rejects.toThrow();
    expect(screen.queryByText('Library ready')).toBeNull();
    for (const data of [
      { books: [{ title: 'A' }] },
      { notes: [{ bookHash: 'same' }] },
      { configs: [{ bookHash: 'same' }] },
    ]) {
      await expect(client.pushChanges(data)).rejects.toThrow();
    }
    expect(send).toHaveBeenCalledOnce();
  });

  it('blocks a cross-tab token replacement but allows an authenticated same-owner refresh', async () => {
    const { client } = await page();
    change(session('a'));
    localStorage.setItem('token', 'fiction-b');
    await expect(client.pushChanges({ notes: [{ bookHash: 'same' }] })).rejects.toThrow();
    expect(send).not.toHaveBeenCalled();
    change(session('a', 'renewed'));
    await client.pushChanges({ notes: [{ bookHash: 'same' }] });
    expect(send.mock.calls[0]?.[1].headers.Authorization).toBe('Bearer fiction-renewed');
  });

  it('ignores a stale sign-in callback after a canonical session refresh', async () => {
    const { AuthProvider, useAuth } = await import('@/context/AuthContext');
    let finishSignIn!: ReturnType<typeof useAuth>['login'];
    function Probe() {
      const { user, login } = useAuth();
      finishSignIn = login;
      return <div>{user?.id}</div>;
    }
    render(
      <AuthProvider>
        <Probe />
      </AuthProvider>,
    );
    change(session('b', 'renewed'));
    act(() => finishSignIn('fiction-a', { id: 'a' } as Parameters<typeof finishSignIn>[1]));
    expect(screen.getByText('b')).toBeTruthy();
    expect(localStorage.getItem('token')).toBe('fiction-renewed');
  });

  it('keeps default Readest on the original token helper and shared library', async () => {
    vi.stubEnv('NEXT_PUBLIC_LEARNINGBORED_DEPLOYMENT_PROFILE', undefined);
    vi.stubEnv('NEXT_PUBLIC_LEARNINGBORED_ENABLED', undefined);
    const { client, fs } = await page();
    localStorage.setItem('token', 'fiction-default');
    await client.pullChanges(5, 'notes');
    expect(send.mock.calls[0]?.[1].headers.Authorization).toBe('Bearer fiction-default');
    await expect(fs.exists('library.json', 'Books')).rejects.toThrow('intercepted');
    expect(open).toHaveBeenCalledWith('AppFileSystem', 1);
  });
});
