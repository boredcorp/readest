import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import LibraryHeader from '@/app/library/components/LibraryHeader';

const push = vi.hoisted(() => vi.fn());
vi.mock('next/navigation', () => ({
  useRouter: () => ({ push }),
  useSearchParams: () => new URLSearchParams('q=old&group=sky'),
}));
vi.mock('@/context/EnvContext', () => ({ useEnv: () => ({ appService: {} }) }));
vi.mock('@/store/themeStore', () => ({ useThemeStore: () => ({ safeAreaInsets: {} }) }));
vi.mock('@/store/libraryStore', () => ({ useLibraryStore: () => ({ currentBookshelf: [] }) }));
vi.mock('@/hooks/useTranslation', () => ({ useTranslation: () => (key: string) => key }));
vi.mock('@/hooks/useTrafficLight', () => ({ useTrafficLight: () => ({}) }));
vi.mock('@/hooks/useResponsiveSize', () => ({ useResponsiveSize: () => 18 }));
vi.mock('@/hooks/useShortcuts', () => ({ default: vi.fn() }));
vi.mock('@/components/Dropdown', () => ({ default: () => null }));
vi.mock('@/components/WindowButtons', () => ({ default: () => null }));
vi.mock('@/app/library/components/SettingsMenu', () => ({ default: () => null }));
vi.mock('@/app/library/components/ImportMenu', () => ({ default: () => null }));
vi.mock('@/app/library/components/ViewMenu', () => ({ default: () => null }));

function header() {
  const search = vi.fn();
  render(
    <LibraryHeader
      isSelectMode={false}
      isSelectAll={false}
      onPrivateSearch={search}
      onPullLibrary={vi.fn()}
      onImportBooksFromFiles={vi.fn()}
      onOpenCatalogManager={vi.fn()}
      onToggleSelectMode={vi.fn()}
      onSelectAll={vi.fn()}
      onDeselectAll={vi.fn()}
    />,
  );
  return { search, input: screen.getByLabelText<HTMLInputElement>('Search library') };
}

describe('library search routing', () => {
  afterEach(() => {
    cleanup();
    vi.useRealTimers();
    vi.unstubAllEnvs();
    vi.clearAllMocks();
  });

  it('ignores a previous query and filters privately without navigating on type or clear', () => {
    vi.useFakeTimers();
    vi.stubEnv('NEXT_PUBLIC_LEARNINGBORED_DEPLOYMENT_PROFILE', 'private_beta');
    const { input, search } = header();
    expect(input.value).toBe('');
    fireEvent.change(input, { target: { value: 'blue moons' } });
    act(() => vi.advanceTimersByTime(600));
    expect(search).toHaveBeenLastCalledWith('blue moons');
    fireEvent.click(screen.getByLabelText('Clear Search'));
    act(() => vi.advanceTimersByTime(600));
    expect(search).toHaveBeenLastCalledWith('');
    expect(push).not.toHaveBeenCalled();
  });

  it('leaves ordinary Readest URL filtering intact', () => {
    vi.useFakeTimers();
    vi.stubEnv('NEXT_PUBLIC_LEARNINGBORED_DEPLOYMENT_PROFILE', undefined);
    vi.stubEnv('NEXT_PUBLIC_LEARNINGBORED_ENABLED', undefined);
    const { input, search } = header();
    expect(input.value).toBe('old');
    fireEvent.change(input, { target: { value: 'blue moons' } });
    act(() => vi.advanceTimersByTime(600));
    expect(push).toHaveBeenCalledWith('?q=blue+moons&group=sky');
    expect(search).not.toHaveBeenCalled();
  });
});
