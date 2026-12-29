import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';

import SearchResults from '@/app/reader/components/sidebar/SearchResults';
import TabNavigation from '@/app/reader/components/sidebar/TabNavigation';
import NotebookTabNavigation from '@/app/reader/components/notebook/NotebookTabNavigation';

vi.mock('@/context/EnvContext', () => ({ useEnv: () => ({ appService: null }) }));
vi.mock('@/hooks/useTranslation', () => ({ useTranslation: () => (key: string) => key }));
vi.mock('@/store/settingsStore', () => ({
  useSettingsStore: () => ({ settings: { aiSettings: { enabled: true } } }),
}));

const reader = vi.hoisted(() => ({ location: 'shore' }));
vi.mock('@/store/readerStore', () => ({
  useReaderStore: () => ({ getProgress: () => ({ location: reader.location }) }),
}));
vi.mock('@/utils/cfi', () => ({
  findNearestCfi: () => null,
  isCfiInLocation: (cfi: string, location: string) => cfi === location,
}));

afterEach(cleanup);

describe('Reader panel navigation', () => {
  it('identifies the active contents view and lets Enter open bookmarks', () => {
    const onTabChange = vi.fn();
    render(<TabNavigation activeTab='toc' onTabChange={onTabChange} />);

    expect(screen.getByRole('button', { pressed: true }).getAttribute('aria-label')).toBe('TOC');
    const bookmarks = screen.getByRole('button', { name: 'Bookmark', pressed: false });
    fireEvent.keyDown(bookmarks, { key: 'Enter' });
    expect(onTabChange).toHaveBeenCalledWith('bookmarks');
  });

  it('identifies the active notebook view and lets Space open AI', () => {
    const onTabChange = vi.fn();
    render(<NotebookTabNavigation activeTab='notes' onTabChange={onTabChange} />);

    expect(screen.getByRole('button', { pressed: true }).getAttribute('aria-label')).toBe('Notes');
    const ai = screen.getByRole('button', { name: 'AI', pressed: false });
    fireEvent.keyDown(ai, { key: ' ' });
    expect(onTabChange).toHaveBeenCalledWith('ai');
  });

  it('moves the current search result indicator with the reading position', () => {
    const results = ['shore', 'harbor'].map((cfi) => ({
      cfi,
      excerpt: { pre: '', match: cfi, post: '' },
    }));
    const props = { bookKey: 'book', results, onSelectResult: vi.fn() };
    const { rerender } = render(<SearchResults {...props} />);
    expect(screen.getByRole('button', { current: 'page' }).textContent).toBe('shore');

    reader.location = 'harbor';
    rerender(<SearchResults {...props} />);
    expect(screen.getByRole('button', { current: 'page' }).textContent).toBe('harbor');
  });
});
