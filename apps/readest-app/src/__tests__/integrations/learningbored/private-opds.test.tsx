import { cleanup, render, renderHook, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';

import ImportMenu from '@/app/library/components/ImportMenu';
import { CatalogDialog } from '@/app/library/components/OPDSDialog';
import BrowserPage from '@/app/opds/page';
import { useOPDSSubscriptions } from '@/hooks/useOPDSSubscriptions';
import { syncSubscribedCatalogs } from '@/services/opds';
import { eventDispatcher } from '@/utils/event';

const { settings, catalog } = vi.hoisted(() => {
  const saved = { settings: { opdsCatalogs: [{ id: 'old', autoDownload: true }] } };
  return {
    settings: vi.fn(() => saved),
    catalog: vi.fn(() => 'Restored catalog'),
  };
});

vi.mock('@/context/EnvContext', () => ({ useEnv: () => ({ appService: {} }) }));
vi.mock('@/context/AuthContext', () => ({ useAuth: () => ({ user: { id: 'second-account' } }) }));
vi.mock('@/hooks/useTranslation', () => {
  const translate = (label: string) => label;
  return { useTranslation: () => translate };
});
vi.mock('@/hooks/useLibrary', () => ({ useLibrary: () => ({ libraryLoaded: false }) }));
vi.mock('@/hooks/useTheme', () => ({ useTheme: vi.fn() }));
vi.mock('@/hooks/useTransferQueue', () => ({ useTransferQueue: vi.fn() }));
vi.mock('@/services/transferManager', () => ({ transferManager: {} }));
vi.mock('@/libs/storage', () => ({ downloadFile: vi.fn() }));
vi.mock('@/libs/document', () => ({ getFileExtFromMimeType: vi.fn() }));
vi.mock('@/store/libraryStore', () => ({
  useLibraryStore: Object.assign(() => ({ libraryLoaded: true }), {
    getState: () => ({ library: [] }),
  }),
}));
vi.mock('@/store/settingsStore', () => ({
  useSettingsStore: Object.assign(settings, { getState: settings }),
}));
vi.mock('@/services/opds', () => ({
  syncSubscribedCatalogs: vi.fn(async () => ({ newBooks: [], totalNewBooks: 0, errors: [] })),
}));
vi.mock('@/app/opds/components/CatalogManager', () => ({ CatalogManager: catalog }));
vi.mock('@/components/Dialog', () => ({
  default: ({ children }: React.PropsWithChildren) => children,
}));
vi.mock('next/navigation', () => ({
  useRouter: vi.fn(),
  useSearchParams: () =>
    new URLSearchParams({ id: 'old', url: 'https://catalog.example.test/feed' }),
}));

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
  vi.unstubAllEnvs();
  vi.useRealTimers();
});

describe('Private Reader OPDS access', () => {
  it('keeps file import but hides the catalog menu and ignores a restored dialog', () => {
    vi.stubEnv('NEXT_PUBLIC_LEARNINGBORED_DEPLOYMENT_PROFILE', 'private_beta');
    render(<ImportMenu onImportBooksFromFiles={vi.fn()} onOpenCatalogManager={vi.fn()} />);
    render(<CatalogDialog onClose={vi.fn()} />);
    expect(screen.getByText('From Local File')).toBeTruthy();
    expect(screen.queryByText('OPDS Catalogs')).toBeNull();
    expect(catalog).not.toHaveBeenCalled();
  });

  it('offers the library on a direct catalog URL without reading restored settings', () => {
    vi.stubEnv('NEXT_PUBLIC_LEARNINGBORED_DEPLOYMENT_PROFILE', 'private_beta');
    render(<BrowserPage />);
    expect(screen.getByRole('link', { name: 'Go to Library' }).getAttribute('href')).toBe(
      '/library',
    );
    expect(settings).not.toHaveBeenCalled();
  });

  it('ignores automatic, explicit and periodic checks after an account change', async () => {
    vi.useFakeTimers();
    vi.stubEnv('NEXT_PUBLIC_LEARNINGBORED_DEPLOYMENT_PROFILE', 'private_beta');
    const { result } = renderHook(useOPDSSubscriptions);
    await result.current.checkOPDSSubscriptions(true);
    eventDispatcher.dispatch('check-opds-subscriptions');
    await vi.advanceTimersByTimeAsync(60 * 60_000);
    expect(settings).not.toHaveBeenCalled();
    expect(syncSubscribedCatalogs).not.toHaveBeenCalled();
  });

  it('preserves ordinary Reader catalogs and background checks', () => {
    vi.stubEnv('NEXT_PUBLIC_LEARNINGBORED_DEPLOYMENT_PROFILE', undefined);
    vi.stubEnv('NEXT_PUBLIC_LEARNINGBORED_ENABLED', 'false');
    render(<ImportMenu onImportBooksFromFiles={vi.fn()} onOpenCatalogManager={vi.fn()} />);
    render(<CatalogDialog onClose={vi.fn()} />);
    renderHook(useOPDSSubscriptions);
    expect(screen.getByText('OPDS Catalogs')).toBeTruthy();
    expect(screen.getByText('Restored catalog')).toBeTruthy();
    expect(syncSubscribedCatalogs).toHaveBeenCalledOnce();
  });
});
