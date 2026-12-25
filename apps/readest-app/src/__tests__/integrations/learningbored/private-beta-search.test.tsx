import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import SearchBar from '@/app/reader/components/sidebar/SearchBar';
import { useSidebarStore } from '@/store/sidebarStore';

const historyKey = 'search-history-epub';
const legacyMatches = [{ excerpt: 'Earlier account excerpt' }];
const freshMatch = { excerpt: 'A new passage' };
const config = { searchConfig: { scope: 'book' } };
const progress = {};
const cache = {
  exists: vi.fn(async () => true),
  readFile: vi.fn(async () => JSON.stringify(legacyMatches)),
  createDir: vi.fn(),
  writeFile: vi.fn(),
  deleteDir: vi.fn(),
};
const view = { clearSearch: vi.fn(), search: vi.fn(() => [freshMatch, 'done']) };

vi.mock('@/context/EnvContext', () => ({ useEnv: () => ({ appService: cache }) }));
vi.mock('@/hooks/useTranslation', () => ({ useTranslation: () => (text: string) => text }));
vi.mock('@/hooks/useResponsiveSize', () => ({ useResponsiveSize: (size: number) => size }));
vi.mock('@/components/Dropdown', () => ({ default: () => null }));
vi.mock('@/app/reader/components/sidebar/SearchOptions', () => ({ default: () => null }));
vi.mock('@/store/settingsStore', () => ({ useSettingsStore: () => ({}) }));
vi.mock('@/store/bookDataStore', () => ({
  useBookDataStore: () => ({
    getBookData: () => ({}),
    getConfig: () => config,
  }),
}));
vi.mock('@/store/readerStore', () => ({
  useReaderStore: () => ({
    getView: () => view,
    getProgress: () => progress,
    getViewSettings: () => ({}),
  }),
}));

function openBook(account: string) {
  localStorage.setItem('user', JSON.stringify({ id: account }));
  return render(<SearchBar bookKey={`epub-${account}`} isVisible onHideSearchBar={vi.fn()} />);
}

async function search(term: string) {
  fireEvent.change(screen.getByRole('textbox'), { target: { value: term } });
  await act(async () => {
    await vi.runAllTimersAsync();
  });
}

describe('sidebar search privacy', () => {
  beforeEach(() => {
    vi.useFakeTimers();
    vi.spyOn(console, 'log').mockImplementation(() => {});
    vi.stubEnv('NEXT_PUBLIC_LEARNINGBORED_ENABLED', undefined);
    vi.stubEnv('NEXT_PUBLIC_LEARNINGBORED_DEPLOYMENT_PROFILE', undefined);
    localStorage.setItem(historyKey, JSON.stringify(['Earlier account query']));
  });

  afterEach(() => {
    cleanup();
    useSidebarStore.setState({ searchNavStates: {}, searchStatuses: {} });
    localStorage.clear();
    vi.useRealTimers();
    vi.unstubAllEnvs();
    vi.restoreAllMocks();
    vi.clearAllMocks();
  });

  it('ignores legacy history for either account opening the same EPUB in private beta', () => {
    vi.stubEnv('NEXT_PUBLIC_LEARNINGBORED_DEPLOYMENT_PROFILE', 'private_beta');
    const read = vi.spyOn(Storage.prototype, 'getItem');
    openBook('one').unmount();
    openBook('two');
    expect(screen.getByRole('textbox').getAttribute('autocomplete')).toBe('off');
    expect(screen.queryByText('Earlier account query')).toBeNull();
    expect(read).not.toHaveBeenCalledWith(historyKey);
  });

  it('keeps new searches in memory and never loads cached excerpts or logs a passage', async () => {
    vi.stubEnv('NEXT_PUBLIC_LEARNINGBORED_DEPLOYMENT_PROFILE', 'private_beta');
    const first = openBook('one');
    await search('Selected passage');
    expect(useSidebarStore.getState().getSearchNavState('epub-one').searchResults).toEqual([
      freshMatch,
    ]);
    first.unmount();
    openBook('two');
    expect(screen.queryByText('Selected passage')).toBeNull();
    await search('Selected passage');
    expect(view.search).toHaveBeenCalledTimes(2);
    expect(view.search).toHaveBeenCalledWith(
      expect.objectContaining({ query: 'Selected passage', results: null }),
    );
    expect(localStorage.getItem(historyKey)).toBe(JSON.stringify(['Earlier account query']));
    for (const operation of Object.values(cache)) expect(operation).not.toHaveBeenCalled();
    expect(vi.mocked(console.log).mock.calls.flat().join(' ')).not.toContain('Selected passage');
  });

  it('preserves ordinary Reader history, result caching and clearing', async () => {
    openBook('one');
    expect(screen.getByRole('textbox').getAttribute('autocomplete')).toBeNull();
    expect(screen.getByText('Earlier account query')).toBeTruthy();
    await search('New query');
    expect(view.search).toHaveBeenCalledWith(expect.objectContaining({ results: legacyMatches }));
    expect(cache.writeFile).toHaveBeenCalledWith(
      expect.stringMatching(/^search\/epub\/.+\.json$/),
      'Cache',
      JSON.stringify([freshMatch]),
    );
    expect(JSON.parse(localStorage.getItem(historyKey)!)).toEqual([
      'New query',
      'Earlier account query',
    ]);
    fireEvent.click(screen.getByLabelText('Clear search'));
    fireEvent.click(screen.getByLabelText('Clear search history'));
    await act(async () => {
      await vi.runAllTimersAsync();
    });
    expect(localStorage.getItem(historyKey)).toBeNull();
    expect(cache.deleteDir).toHaveBeenCalledWith('search/epub', 'Cache', true);
  });
});
