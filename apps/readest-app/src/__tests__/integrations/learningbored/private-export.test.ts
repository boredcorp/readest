import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import type { AppService } from '@/types/system';

const bytes = vi.fn(async () => new ArrayBuffer(16));
vi.mock('@/utils/zip', () => ({ configureZip: vi.fn() }));
vi.mock('@zip.js/zip.js', () => ({
  BlobWriter: class {
    getData() {
      return { arrayBuffer: bytes };
    }
  },
  ZipWriter: class {
    add() {}
    close() {}
  },
  Uint8ArrayReader: class {},
}));

beforeEach(() => {
  vi.resetModules();
  vi.stubEnv('NEXT_PUBLIC_APP_PLATFORM', 'web');
  vi.stubEnv('NEXT_PUBLIC_LEARNINGBORED_DEPLOYMENT_PROFILE', 'private_beta');
});
afterEach(() => {
  localStorage.clear();
  vi.unstubAllEnvs();
  vi.clearAllMocks();
});

async function fixture(owner: string | null = 'first') {
  const { updateTransferSession } = await import('@/integrations/learningbored/transfer-account');
  const { selectLibraryAccount } = await import('@/integrations/learningbored/library-account');
  const { saveBackupFile } = await import('@/services/backupService');
  function signIn(id: string, token = 'fixture') {
    localStorage.setItem('token', token);
    localStorage.setItem('user', JSON.stringify({ id }));
    updateTransferSession({ user: { id }, access_token: token });
  }
  selectLibraryAccount(owner);
  if (owner) signIn(owner);
  const service = {
    loadLibraryBooks: vi.fn(async () => []),
    resolveFilePath: vi.fn(),
    readDirectory: vi.fn(async () => []),
    saveFile: vi.fn(async () => true),
  };
  return {
    service,
    save: () => saveBackupFile(service as unknown as AppService, 'library.zip'),
    signIn,
    lock: () => updateTransferSession(null),
  };
}

it.each(['locked', 'same account reopened', 'account switched', 'other tab signed out'])(
  'never starts the download when the private session changed during ZIP finalization (%s)',
  async (change) => {
    const { save, service, lock, signIn } = await fixture();
    bytes.mockImplementationOnce(async () => {
      if (change === 'other tab signed out') localStorage.clear();
      else lock();
      if (change === 'same account reopened') signIn('first');
      if (change === 'account switched') signIn('second');
      return new ArrayBuffer(16);
    });
    await expect(save()).rejects.toThrow('library account');
    expect(service.saveFile).not.toHaveBeenCalled();
  },
);

it('cannot start a private export from a detached dialog after lock', async () => {
  const { save, service, lock } = await fixture();
  lock();
  await expect(save()).rejects.toThrow('library account');
  expect(service.loadLibraryBooks).not.toHaveBeenCalled();
  expect(service.saveFile).not.toHaveBeenCalled();
});

it('stops collecting files if the library locks during an IndexedDB read', async () => {
  const { save, service, lock } = await fixture();
  service.loadLibraryBooks.mockImplementationOnce(async () => {
    lock();
    return [];
  });
  await expect(save()).rejects.toThrow('library account');
  expect(service.readDirectory).not.toHaveBeenCalled();
  expect(service.saveFile).not.toHaveBeenCalled();
});

it.each(['token refresh', 'unowned library', 'ordinary Readest'])(
  'allows export with an unchanged library (%s)',
  async (kind) => {
    if (kind === 'ordinary Readest') {
      vi.stubEnv('NEXT_PUBLIC_LEARNINGBORED_DEPLOYMENT_PROFILE', undefined);
      vi.stubEnv('NEXT_PUBLIC_LEARNINGBORED_ENABLED', 'false');
    }
    const { save, service, signIn } = await fixture(kind === 'token refresh' ? 'first' : null);
    bytes.mockImplementationOnce(async () => {
      if (kind === 'token refresh') signIn('first', 'refreshed');
      return new ArrayBuffer(16);
    });
    await expect(save()).resolves.toBe(true);
    expect(service.saveFile).toHaveBeenCalledOnce();
  },
);
