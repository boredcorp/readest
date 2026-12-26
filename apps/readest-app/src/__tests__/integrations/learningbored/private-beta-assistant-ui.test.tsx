import { cleanup, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import NotebookTabs from '@/app/reader/components/notebook/NotebookTabNavigation';
import SidebarContent from '@/app/reader/components/sidebar/Content';
import type { BookDoc } from '@/libs/document';

const history = vi.hoisted(() => vi.fn(() => <div>Unowned history</div>));
vi.mock('@/context/EnvContext', () => ({ useEnv: () => ({}) }));
vi.mock('@/hooks/useTranslation', () => ({ useTranslation: () => (key: string) => key }));
vi.mock('@/store/settingsStore', () => ({
  useSettingsStore: () => ({ settings: { aiSettings: { enabled: true } } }),
}));
vi.mock('@/store/sidebarStore', () => ({ useSidebarStore: () => ({}) }));
vi.mock('@/store/readerStore', () => ({ useReaderStore: () => ({}) }));
vi.mock('@/store/bookDataStore', () => ({
  useBookDataStore: () => ({ getConfig: () => ({ viewSettings: { sideBarTab: 'history' } }) }),
}));
vi.mock('overlayscrollbars-react', () => ({
  OverlayScrollbarsComponent: ({ children }: React.PropsWithChildren) => children,
}));
vi.mock('@/app/reader/components/sidebar/TOCView', () => ({ default: () => <div>Chapters</div> }));
vi.mock('@/app/reader/components/sidebar/BooknoteView', () => ({ default: () => null }));
vi.mock('@/app/reader/components/sidebar/ChatHistoryView', () => ({ default: history }));

function openBook() {
  render(
    <>
      <SidebarContent bookDoc={{ toc: [] } as unknown as BookDoc} sideBarBookKey='same-book' />
      <NotebookTabs activeTab='notes' onTabChange={vi.fn()} />
    </>,
  );
}

describe('saved assistant settings and restored chat tabs', () => {
  afterEach(() => {
    cleanup();
    vi.clearAllMocks();
    vi.unstubAllEnvs();
  });

  it('never mounts shared history for the same book, even before resetting the saved tab', () => {
    vi.stubEnv('NEXT_PUBLIC_LEARNINGBORED_DEPLOYMENT_PROFILE', 'private_beta');
    openBook();
    expect(history).not.toHaveBeenCalled();
    expect(screen.getByText('Chapters')).toBeTruthy();
    expect(screen.queryByTitle('Chat')).toBeNull();
    expect(screen.queryByTitle('AI')).toBeNull();
  });

  it('retains the saved history tab for ordinary Readest', () => {
    vi.stubEnv('NEXT_PUBLIC_LEARNINGBORED_DEPLOYMENT_PROFILE', undefined);
    vi.stubEnv('NEXT_PUBLIC_LEARNINGBORED_ENABLED', undefined);
    openBook();
    expect(screen.getByText('Unowned history')).toBeTruthy();
    expect(screen.getByTitle('Chat')).toBeTruthy();
    expect(screen.getByTitle('AI')).toBeTruthy();
  });
});
