import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import type { ReactNode } from 'react';
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';

const posthogMocks = vi.hoisted(() => ({
  init: vi.fn(),
  registerForSession: vi.fn(),
  identify: vi.fn(),
  reset: vi.fn(),
  optIn: vi.fn(),
  optOut: vi.fn(),
  shutdown: vi.fn().mockResolvedValue(undefined),
}));

vi.mock('posthog-js', () => {
  const methods = {
    init: posthogMocks.init,
    register_for_session: posthogMocks.registerForSession,
    identify: posthogMocks.identify,
    reset: posthogMocks.reset,
    opt_in_capturing: posthogMocks.optIn,
    opt_out_capturing: posthogMocks.optOut,
    shutdown: posthogMocks.shutdown,
  };
  return {
    default: methods,
    PostHog: class {
      constructor() {
        Object.assign(this, methods);
      }
    },
  };
});

vi.mock('posthog-js/react', () => ({
  PostHogProvider: ({ children }: { children: ReactNode }) => <>{children}</>,
}));

vi.mock('@/utils/version', () => ({
  getAppVersion: () => 'test-version',
}));
vi.mock('@/hooks/useTranslation', () => ({ useTranslation: () => (value: string) => value }));
vi.mock('@/context/AuthContext', () => ({ useAuth: () => ({ user: { id: 'account-a' } }) }));

describe('PostHog context configuration', () => {
  beforeEach(() => {
    vi.resetModules();
    vi.stubEnv('NODE_ENV', 'production');
    vi.stubEnv('NEXT_PUBLIC_POSTHOG_HOST', '');
    vi.stubEnv('NEXT_PUBLIC_POSTHOG_KEY', '');
    vi.stubEnv('NEXT_PUBLIC_DEFAULT_POSTHOG_URL_BASE64', '');
    vi.stubEnv('NEXT_PUBLIC_DEFAULT_POSTHOG_KEY_BASE64', '');
    window.localStorage.clear();
    vi.clearAllMocks();
  });

  afterEach(() => {
    cleanup();
    vi.restoreAllMocks();
    vi.unstubAllEnvs();
  });

  test('renders without initializing or registering when configuration is absent', async () => {
    const { CSPostHogProvider } = await import('@/context/PHContext');

    render(
      <CSPostHogProvider>
        <span>reader</span>
      </CSPostHogProvider>,
    );

    expect(screen.getByText('reader')).toBeTruthy();
    expect(posthogMocks.init).not.toHaveBeenCalled();
    expect(posthogMocks.registerForSession).not.toHaveBeenCalled();
  });

  test('renders without initializing or registering when fallbacks are malformed', async () => {
    vi.stubEnv('NEXT_PUBLIC_DEFAULT_POSTHOG_URL_BASE64', 'not valid base64!');
    vi.stubEnv('NEXT_PUBLIC_DEFAULT_POSTHOG_KEY_BASE64', '%%%');

    const { CSPostHogProvider } = await import('@/context/PHContext');

    render(
      <CSPostHogProvider>
        <span>reader</span>
      </CSPostHogProvider>,
    );

    expect(screen.getByText('reader')).toBeTruthy();
    expect(posthogMocks.init).not.toHaveBeenCalled();
    expect(posthogMocks.registerForSession).not.toHaveBeenCalled();
  });

  test.each([null, 'false', 'true', 'invalid'])(
    'does not initialize on import or mount with legacy choice %s',
    async (legacy) => {
      vi.stubEnv('NEXT_PUBLIC_POSTHOG_HOST', 'https://telemetry.example.com');
      vi.stubEnv('NEXT_PUBLIC_POSTHOG_KEY', 'phc_test_project');
      if (legacy !== null) localStorage.setItem('readest-telemetry-opt-out', legacy);
      const { CSPostHogProvider } = await import('@/context/PHContext');
      render(<CSPostHogProvider>reader</CSPostHogProvider>);
      expect(posthogMocks.init).not.toHaveBeenCalled();
      expect(posthogMocks.registerForSession).not.toHaveBeenCalled();
      expect(posthogMocks.identify).not.toHaveBeenCalled();
    },
  );

  test('initializes and registers only after the current reader explicitly agrees', async () => {
    vi.stubEnv('NEXT_PUBLIC_POSTHOG_HOST', 'https://telemetry.example.com');
    vi.stubEnv('NEXT_PUBLIC_POSTHOG_KEY', 'phc_test_project');

    const { CSPostHogProvider } = await import('@/context/PHContext');

    render(
      <CSPostHogProvider>
        <span>reader</span>
      </CSPostHogProvider>,
    );

    const telemetry = await import('@/utils/telemetry');
    telemetry.setTelemetryUser('account-a');
    expect(posthogMocks.init).not.toHaveBeenCalled();
    expect(telemetry.optInTelemetry()).toBe(true);
    expect(posthogMocks.init).toHaveBeenCalledWith(
      'phc_test_project',
      expect.objectContaining({ api_host: 'https://telemetry.example.com' }),
    );
    expect(posthogMocks.registerForSession).toHaveBeenCalledWith({
      $app_version: 'test-version',
    });
    expect(posthogMocks.identify).toHaveBeenCalledWith('account-a');
    telemetry.setTelemetryUser('account-a');
    expect(posthogMocks.identify).toHaveBeenCalledTimes(1);
    expect(posthogMocks.reset).not.toHaveBeenCalled();
    telemetry.setTelemetryUser('account-b');
    expect(posthogMocks.reset).toHaveBeenCalledWith(true);
    expect(posthogMocks.reset.mock.invocationCallOrder[0]).toBeLessThan(
      posthogMocks.optOut.mock.invocationCallOrder[0]!,
    );
    expect(telemetry.hasTelemetryConsent()).toBe(false);
    expect(posthogMocks.identify).toHaveBeenCalledTimes(1);
    expect(telemetry.optInTelemetry()).toBe(true);
    expect(posthogMocks.init).toHaveBeenCalledTimes(2);
    expect(posthogMocks.identify).toHaveBeenLastCalledWith('account-b');
    telemetry.setTelemetryUser(null);
    telemetry.setTelemetryUser(null);
    expect(posthogMocks.reset).toHaveBeenCalledTimes(2);
    expect(posthogMocks.optOut).toHaveBeenCalledTimes(2);
  });

  test('a valid fallback still waits for consent and responds to removal in another tab', async () => {
    vi.stubEnv('NEXT_PUBLIC_DEFAULT_POSTHOG_URL_BASE64', btoa('https://telemetry.example.com'));
    vi.stubEnv('NEXT_PUBLIC_DEFAULT_POSTHOG_KEY_BASE64', btoa('phc_test_project'));
    const { CSPostHogProvider } = await import('@/context/PHContext');
    const telemetry = await import('@/utils/telemetry');
    render(<CSPostHogProvider>reader</CSPostHogProvider>);
    telemetry.setTelemetryUser('account-a');
    expect(posthogMocks.init).not.toHaveBeenCalled();
    expect(telemetry.optInTelemetry()).toBe(true);
    expect(posthogMocks.init).toHaveBeenCalledTimes(1);
    localStorage.clear();
    window.dispatchEvent(new StorageEvent('storage', { key: null }));
    expect(telemetry.hasTelemetryConsent()).toBe(false);
    expect(posthogMocks.reset).toHaveBeenCalledWith(true);
    expect(posthogMocks.optOut).toHaveBeenCalledTimes(1);
  });

  test('allows a deliberate choice from Settings without remounting the reader', async () => {
    vi.stubEnv('NEXT_PUBLIC_POSTHOG_HOST', 'https://telemetry.example.com');
    vi.stubEnv('NEXT_PUBLIC_POSTHOG_KEY', 'phc_test_project');
    const telemetry = await import('@/utils/telemetry');
    const { CSPostHogProvider } = await import('@/context/PHContext');
    const { default: TelemetrySetting } = await import('@/components/settings/TelemetrySetting');
    telemetry.setTelemetryUser('account-a');
    render(
      <CSPostHogProvider>
        <TelemetrySetting />
      </CSPostHogProvider>,
    );
    const box = screen.getByRole<HTMLInputElement>('checkbox', {
      name: 'Share Reader analytics and errors',
    });
    expect(box.checked).toBe(false);
    box.focus();
    fireEvent.click(box);
    expect(box.checked).toBe(true);
    expect(document.activeElement).toBe(box);
    fireEvent.click(box);
    expect(box.checked).toBe(false);
    expect(posthogMocks.reset).toHaveBeenCalledWith(true);
    expect(posthogMocks.optOut).toHaveBeenCalledOnce();
    expect(document.activeElement).toBe(box);
  });

  test('rejects blocked preference writes before enabling analytics', async () => {
    vi.stubEnv('NEXT_PUBLIC_POSTHOG_HOST', 'https://telemetry.example.com');
    vi.stubEnv('NEXT_PUBLIC_POSTHOG_KEY', 'phc_test_project');
    const telemetry = await import('@/utils/telemetry');
    telemetry.setTelemetryUser('account-a');
    vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => {
      throw new Error('Blocked');
    });
    expect(telemetry.optInTelemetry()).toBe(false);
    expect(posthogMocks.init).not.toHaveBeenCalled();
    expect(telemetry.hasTelemetryConsent()).toBe(false);
  });

  test.each([null, 'account-b'])(
    'forgets a previous grant when startup resolves to %s',
    async (first) => {
      vi.stubEnv('NEXT_PUBLIC_POSTHOG_HOST', 'https://telemetry.example.com');
      vi.stubEnv('NEXT_PUBLIC_POSTHOG_KEY', 'phc_test_project');
      localStorage.setItem('readest-telemetry-consent.v1', 'account-a');
      const telemetry = await import('@/utils/telemetry');
      telemetry.setTelemetryUser(first);
      telemetry.setTelemetryUser('account-a');
      expect(telemetry.hasTelemetryConsent()).toBe(false);
      expect(posthogMocks.init).not.toHaveBeenCalled();
    },
  );

  test('clears only this project’s old identity without loading analytics', async () => {
    vi.stubEnv('NEXT_PUBLIC_POSTHOG_HOST', 'https://telemetry.example.com');
    vi.stubEnv('NEXT_PUBLIC_POSTHOG_KEY', 'phc_test_project');
    const key = 'ph_phc_test_project_posthog';
    localStorage.setItem(key, 'old');
    localStorage.setItem('ph_other_posthog', 'preserve');
    sessionStorage.setItem('ph_phc_test_project_window_id', 'old');
    document.cookie = key + '=previous; path=/';
    const { CSPostHogProvider } = await import('@/context/PHContext');
    render(<CSPostHogProvider>reader</CSPostHogProvider>);
    expect(localStorage.getItem(key)).toBeNull();
    expect(document.cookie).not.toContain(key);
    expect(sessionStorage.getItem('ph_phc_test_project_window_id')).toBeNull();
    expect(localStorage.getItem('ph_other_posthog')).toBe('preserve');
    expect(posthogMocks.init).not.toHaveBeenCalled();
  });

  test.each(['reset', 'optOut', 'init'] as const)(
    'does not reuse the client after failed %s',
    async (operation) => {
      vi.stubEnv('NEXT_PUBLIC_POSTHOG_HOST', 'https://telemetry.example.com');
      vi.stubEnv('NEXT_PUBLIC_POSTHOG_KEY', 'phc_test_project');
      const telemetry = await import('@/utils/telemetry');
      posthogMocks[operation].mockImplementationOnce(() => {
        throw new Error('SDK unavailable');
      });
      telemetry.setTelemetryUser('account-a');
      expect(telemetry.optInTelemetry()).toBe(operation !== 'init');
      telemetry.setTelemetryUser('account-b');
      expect(telemetry.optInTelemetry()).toBe(false);
      expect(posthogMocks.identify).not.toHaveBeenCalledWith('account-b');
      expect(posthogMocks.optOut).toHaveBeenCalled();
    },
  );

  test('revocation cancels the previous transport before shutdown and re-consent cannot revive it', async () => {
    vi.stubEnv('NEXT_PUBLIC_POSTHOG_HOST', 'https://telemetry.example.com');
    vi.stubEnv('NEXT_PUBLIC_POSTHOG_KEY', 'phc_test_project');
    const telemetry = await import('@/utils/telemetry');
    telemetry.setTelemetryUser('account-a');
    expect(telemetry.optInTelemetry()).toBe(true);
    const config = posthogMocks.init.mock.calls[0]?.[1];
    expect(config.disable_beacon).toBe(true);
    expect(config.request_batching).toBe(false);
    const first = config.fetch_options.signal as AbortSignal;
    expect(first.aborted).toBe(false);
    const cancelled: boolean[] = [];
    posthogMocks.shutdown.mockImplementationOnce(async () => {
      cancelled.push(first.aborted);
    });
    telemetry.optOutTelemetry();
    expect(cancelled).toEqual([true]);
    expect(telemetry.optInTelemetry()).toBe(true);
    expect(first.aborted).toBe(true);
    expect(config.before_send({ event: 'old', properties: {} })).toBeNull();
    expect(posthogMocks.init.mock.calls[1]?.[1].fetch_options.signal.aborted).toBe(false);
  });

  test('a failed grant removal still saves the deny preference where possible', async () => {
    vi.stubEnv('NEXT_PUBLIC_POSTHOG_HOST', 'https://telemetry.example.com');
    vi.stubEnv('NEXT_PUBLIC_POSTHOG_KEY', 'phc_test_project');
    const telemetry = await import('@/utils/telemetry');
    telemetry.setTelemetryUser('account-a');
    expect(telemetry.optInTelemetry()).toBe(true);
    vi.spyOn(Storage.prototype, 'removeItem').mockImplementation(() => {
      throw new Error('blocked');
    });
    telemetry.optOutTelemetry();
    expect(telemetry.hasTelemetryConsent()).toBe(false);
    expect(localStorage.getItem(telemetry.TELEMETRY_OPT_OUT_KEY)).toBe('true');
  });

  test('a failed withdrawal write still disables the current tab', async () => {
    vi.stubEnv('NEXT_PUBLIC_POSTHOG_HOST', 'https://telemetry.example.com');
    vi.stubEnv('NEXT_PUBLIC_POSTHOG_KEY', 'phc_test_project');
    const telemetry = await import('@/utils/telemetry');
    telemetry.setTelemetryUser('account-a');
    expect(telemetry.optInTelemetry()).toBe(true);
    vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => {
      throw new Error('blocked');
    });
    expect(telemetry.optOutTelemetry()).toBe(false);
    expect(telemetry.hasTelemetryConsent()).toBe(false);
    expect(posthogMocks.optOut).toHaveBeenCalledOnce();
  });
});
