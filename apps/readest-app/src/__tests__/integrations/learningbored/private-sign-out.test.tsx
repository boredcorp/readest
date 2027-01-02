import { act, cleanup, fireEvent, render, renderHook, screen } from '@testing-library/react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';

const learner = (id: string) => ({
  user: { id },
  access_token: 'fiction-' + id,
  refresh_token: 'fiction-refresh',
});
type Session = ReturnType<typeof learner> | null;
let active: Session;
let changed: (event: string, session: Session) => void;
const signOut = vi.fn();
const navigate = vi.fn();
const setSession = vi.fn();
const importBook = vi.fn();
vi.mock('@/utils/supabase', () => ({
  supabase: {
    auth: {
      onAuthStateChange: (listener: typeof changed) => {
        changed = listener;
        return { data: { subscription: { unsubscribe: vi.fn() } } };
      },
      refreshSession: async () => {},
      getSession: async () => ({ data: { session: active }, error: null }),
      signOut,
    },
  },
}));
vi.mock('posthog-js', () => ({ default: { identify: vi.fn() } }));
vi.mock('@/services/transferManager', () => ({ transferManager: { setSession } }));
vi.mock('@/hooks/useTranslation', () => ({ useTranslation: () => (key: string) => key }));
vi.mock('next/navigation', () => ({ useRouter: () => ({}) }));
vi.mock('@/context/EnvContext', () => ({
  useEnv: () => ({ envConfig: { getAppService: async () => ({ importBook }) } }),
}));
vi.mock('@/utils/nav', () => ({ navigateToLibrary: navigate }));
vi.mock('@/helpers/settings', () => ({ saveSysSettings: vi.fn() }));
vi.mock('@/libs/user', () => ({}));
vi.mock('@/utils/event', () => ({}));
vi.mock('@/utils/misc', () => ({ getUserLang: () => 'en' }));
vi.mock('@/services/environment', () => ({ isWebAppPlatform: () => true }));

function notify(next: Session) {
  active = next;
  act(() => changed(next ? 'SIGNED_IN' : 'SIGNED_OUT', next));
}

async function mount(record?: (logout: () => void) => void) {
  const { AuthProvider } = await import('@/context/AuthContext');
  const { useUserActions } = await import('@/hooks/useUserActions');
  const lib = await import('@/integrations/learningbored/library-account');
  const restart = vi.spyOn(lib, 'restartLibrary').mockImplementation(() => {});
  function Library() {
    const { handleLogout } = useUserActions();
    record?.(handleLogout);
    lib.libraryDatabaseName('fixture');
    return (
      <button type='button' onClick={handleLogout}>
        Private library
      </button>
    );
  }
  render(
    <AuthProvider>
      <Library />
    </AuthProvider>,
  );
  notify(learner('a'));
  return restart;
}

beforeEach(() => {
  vi.resetModules();
  vi.stubEnv('NEXT_PUBLIC_LEARNINGBORED_DEPLOYMENT_PROFILE', 'private_beta');
  vi.stubEnv('NEXT_PUBLIC_LEARNINGBORED_ENABLED', undefined);
});
afterEach(() => {
  cleanup();
  localStorage.clear();
  sessionStorage.clear();
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
  vi.resetAllMocks();
});

it('blocks the outgoing library immediately and across refresh and reload until a successful retry', async () => {
  const restart = await mount();
  let resolve!: (result: { error: Error }) => void;
  signOut.mockReturnValueOnce(
    new Promise((done) => {
      resolve = done;
    }),
  );
  fireEvent.click(screen.getByText('Private library'));
  expect(screen.queryByText('Private library')).toBeNull();
  expect(setSession).toHaveBeenLastCalledWith(null);
  expect(localStorage.getItem('token')).toBeNull();
  expect(localStorage.getItem('refresh_token')).toBeNull();
  expect(localStorage.getItem('user')).toBeNull();
  expect(navigate).not.toHaveBeenCalled();
  await act(async () => resolve({ error: new Error('fictional detail') }));
  expect(screen.getByRole('alert').textContent).not.toContain('fictional detail');
  notify(learner('a'));
  expect(screen.queryByText('Private library')).toBeNull();
  expect(restart).not.toHaveBeenCalled();

  cleanup();
  vi.resetModules();
  const afterReload = await mount();
  expect(screen.queryByText('Private library')).toBeNull();
  signOut.mockImplementationOnce(async () => {
    changed('SIGNED_OUT', null);
    return { error: null };
  });
  await act(async () => {
    fireEvent.click(screen.getByText('Retry sign-out'));
  });
  expect(signOut).toHaveBeenCalledTimes(2);
  expect(afterReload).toHaveBeenCalledTimes(1);
  expect(screen.queryByText('Private library')).toBeNull();
});

it('does not sign out a different account when retrying', async () => {
  const restart = await mount();
  signOut.mockResolvedValueOnce({ error: new Error('offline') });
  await act(async () => {
    fireEvent.click(screen.getByText('Private library'));
  });
  active = learner('b');
  localStorage.setItem('user', JSON.stringify(active.user));
  localStorage.setItem('token', active.access_token);
  await act(async () => {
    fireEvent.click(screen.getByText('Retry sign-out'));
  });
  expect(signOut).toHaveBeenCalledTimes(1);
  expect(localStorage.getItem('token')).toBe('fiction-b');
  expect(restart).toHaveBeenCalledTimes(1);
  expect(screen.queryByText('Private library')).toBeNull();
});

it('ignores a stale sign-out callback after a new account is selected', async () => {
  let stale!: () => void;
  await mount((logout) => {
    stale = logout;
  });
  notify(learner('b'));
  await act(async () => {
    stale();
  });
  expect(signOut).not.toHaveBeenCalled();
  expect(localStorage.getItem('token')).toBe('fiction-b');
});

it('stays locked on reload when only tab storage can save the pending sign-out', async () => {
  await mount();
  const setItem = Storage.prototype.setItem;
  const limited = vi.spyOn(Storage.prototype, 'setItem').mockImplementation(function (
    this: Storage,
    key,
    value,
  ) {
    if (this === localStorage) throw new Error('full');
    setItem.call(this, key, value);
  });
  signOut.mockRejectedValueOnce(new Error('offline'));
  await act(async () => {
    fireEvent.click(screen.getByText('Private library'));
  });
  limited.mockRestore();
  cleanup();
  vi.resetModules();
  await mount();
  expect(screen.queryByText('Private library')).toBeNull();
  expect(screen.getByText('Retry sign-out')).toBeTruthy();
});

it('catches a rejected sign-out, drops only outgoing captures and retires on a later account change', async () => {
  const restart = await mount();
  const study = 'learningbored.private-study.v1:';
  const grade = study + 'a:learningbored.review-grade-outbox.v1';
  localStorage.setItem(study + 'a:capture', 'fictional selection');
  localStorage.setItem(study + 'b:capture', 'other selection');
  localStorage.setItem(grade, 'pending');
  signOut.mockRejectedValueOnce(new Error('fictional detail'));
  await act(async () => {
    fireEvent.click(screen.getByText('Private library'));
  });
  expect(screen.getByRole('alert').textContent).not.toContain('fictional detail');
  expect(localStorage.getItem(study + 'a:capture')).toBeNull();
  expect(localStorage.getItem(study + 'b:capture')).toBe('other selection');
  expect(localStorage.getItem(grade)).toBe('pending');
  expect(restart).not.toHaveBeenCalled();
  notify(learner('b'));
  expect(restart).toHaveBeenCalledTimes(1);
  expect(screen.queryByText('Private library')).toBeNull();
});

it('protects another open tab until its sign-out notification arrives', async () => {
  const restart = await mount();
  const key = 'learningbored.pending-sign-out.v1';
  localStorage.setItem(key, 'a');
  act(() => {
    window.dispatchEvent(new StorageEvent('storage', { key, newValue: 'a' }));
  });
  expect(screen.queryByText('Private library')).toBeNull();
  expect(setSession).toHaveBeenLastCalledWith(null);
  notify(null);
  expect(restart).toHaveBeenCalledTimes(1);
  expect(signOut).not.toHaveBeenCalled();
});

it('leaves ordinary Readest logout behavior intact', async () => {
  vi.stubEnv('NEXT_PUBLIC_LEARNINGBORED_DEPLOYMENT_PROFILE', undefined);
  const restart = await mount();
  signOut.mockResolvedValueOnce({ error: null });
  await act(async () => {
    fireEvent.click(screen.getByText('Private library'));
  });
  expect(navigate).toHaveBeenCalledTimes(1);
  expect(signOut).toHaveBeenCalledTimes(1);
  expect(restart).not.toHaveBeenCalled();
});

it.each([true, false])(
  'only imports remote demos for ordinary Readest (private = %s)',
  async (restricted) => {
    if (!restricted) vi.stubEnv('NEXT_PUBLIC_LEARNINGBORED_DEPLOYMENT_PROFILE', undefined);
    const { useDemoBooks } = await import('@/app/library/hooks/useDemoBooks');
    await act(async () => {
      renderHook(() => useDemoBooks());
    });
    expect(importBook.mock.calls.length > 0).toBe(!restricted);
    expect(localStorage.getItem('demoBooksFetched')).toBe(restricted ? null : 'true');
  },
);
