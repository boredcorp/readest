import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createRef } from 'react';

import type { LearningBoredClient } from '@/integrations/learningbored/client';
import type { LearningBoredDocumentSummary } from '@/integrations/learningbored/client';
import { orderBookshelfItemsForPresentation } from '@/app/library/components/bookshelfPresentation';
import { LearningBoredClientProvider } from '@/integrations/learningbored/LearningBoredClientContext';
import { confirmLearningBoredImport } from '@/integrations/learningbored/presentation/import-privacy';
import LearningBoredLibraryPresentation, {
  LearningBoredLibraryEmptyState,
  LearningBoredLibrarySurface,
} from '@/integrations/learningbored/presentation/LearningBoredLibraryPresentation';
import LearningBoredRuntimePresentationProviders from '@/integrations/learningbored/presentation/LearningBoredRuntimePresentationProviders';
import SelectedRoutePresentation from '@/integrations/learningbored/presentation/SelectedRoutePresentation';
import { useSettingsStore } from '@/store/settingsStore';
import { useThemeStore } from '@/store/themeStore';
import type { SystemSettings } from '@/types/settings';
import type { Book } from '@/types/book';

vi.mock('@/hooks/useTranslation', () => ({
  useTranslation: () => (message: string, values?: Record<string, string | number>) => {
    if (!values) return message;
    return Object.entries(values).reduce(
      (result, [key, value]) => result.replace(`{{${key}}}`, String(value)),
      message,
    );
  },
}));

function clientWithListDocuments(
  listDocuments: LearningBoredClient['listDocuments'],
): LearningBoredClient {
  return { listDocuments } as unknown as LearningBoredClient;
}

function document(readerBookId: string, dueCount: number): LearningBoredDocumentSummary {
  return {
    id: `document-${readerBookId}`,
    title: `Document ${readerBookId}`,
    author: null,
    format: 'EPUB',
    sourceType: 'upload',
    readerBookId,
    pageCount: null,
    blueprintId: null,
    boardCount: 2,
    recallItemCount: 5,
    dueCount,
    lastOpenedAt: null,
    createdAt: '2026-08-01T10:00:00.000Z',
    updatedAt: '2026-08-03T10:00:00.000Z',
  };
}

beforeEach(() => {
  useThemeStore.setState({ isDarkMode: false });
  useSettingsStore.setState({ settings: {} as SystemSettings });
});

afterEach(() => {
  cleanup();
  vi.unstubAllEnvs();
});

describe('LearningBored library presentation isolation', () => {
  it.each([true, false])('discloses full-file uploads before importing (empty=%s)', (empty) => {
    vi.stubEnv('NEXT_PUBLIC_LEARNINGBORED_DEPLOYMENT_PROFILE', 'private_beta');
    render(
      <LearningBoredLibrarySurface
        pageRef={createRef<HTMLDivElement>()}
        title='Your Library'
        controlBar={<button type='button'>Add book</button>}
        busy={false}
        syncing={false}
        syncProgress={0}
        documentCount={empty ? 0 : 1}
        dueCount={0}
        enrichmentStatus='available'
      >
        {empty ? (
          <LearningBoredLibraryEmptyState onImport={vi.fn()} />
        ) : (
          <section aria-label='Bookshelf'>Fictional shelf</section>
        )}
      </LearningBoredLibrarySurface>,
    );
    const notice = screen.getByRole('note', { name: 'Before you import' });
    expect(notice.textContent).toContain('signed in');
    expect(notice.textContent).toContain('full book and cover');
    expect(notice.textContent).toContain('including PDFs');
    expect(notice.textContent).toContain('by default');
    expect(notice.textContent).toContain('private cloud storage');
    expect(notice.textContent).toMatch(
      /uploads off.*book details, reading progress, highlights and notes/u,
    );
    expect(screen.queryByText('Private to your account')).toBeNull();
    expect(screen.getByText('Cloud files are private to your account')).toBeTruthy();
    expect(screen.getByRole('button', { name: empty ? 'Import Books' : 'Add book' })).toBeTruthy();
  });

  it('allows cancelling a private-beta import and explains where the data goes', async () => {
    vi.stubEnv('NEXT_PUBLIC_LEARNINGBORED_DEPLOYMENT_PROFILE', 'private_beta');
    const ask = vi.fn(async (_message: string) => false);
    expect(await confirmLearningBoredImport({ ask }, (text) => text)).toBe(false);
    expect(ask).toHaveBeenCalledOnce();
    const notice = ask.mock.calls[0]![0];
    expect(notice).toContain('full book and cover');
    expect(notice).toContain('including PDFs');
    expect(notice).toMatch(/Board it.*selected passage.*nearby context.*OpenAI/u);
    expect(notice).toContain('after sign-out');
    expect(notice).toContain('separate browser profile');
    expect(notice).toContain('Auto Upload Books to Cloud');
    expect(notice).toMatch(/uploads off.*book details, reading progress, highlights and notes/u);
    ask.mockResolvedValueOnce(true);
    expect(await confirmLearningBoredImport({ ask }, (text) => text)).toBe(true);
  });

  it('leaves normal Readest imports untouched', async () => {
    vi.stubEnv('NEXT_PUBLIC_LEARNINGBORED_DEPLOYMENT_PROFILE', undefined);
    vi.stubEnv('NEXT_PUBLIC_LEARNINGBORED_ENABLED', 'false');
    const ask = vi.fn(async () => false);
    expect(await confirmLearningBoredImport({ ask }, (text) => text)).toBe(true);
    expect(ask).not.toHaveBeenCalled();
  });

  it('checks one confirmation before each manual import path starts work', () => {
    const source = (path: string) =>
      readFileSync(resolve(import.meta.dirname, '../../..', path), 'utf8');
    const library = source('app/library/page.tsx');
    const settings = source('app/library/components/SettingsMenu.tsx');
    expect(settings).toMatch(/Auto Upload Books to Cloud[^]*?getLearningBoredSyncNotice\(_\)/u);
    expect(library).toContain('await importBooks(selectedFiles, groupId)');
    expect(library).toContain('importBooks(result.files, groupId)');
    expect(library).toContain('importBooks(toImportFiles, undefined)');
    for (const [file, start, work] of [
      ['app/library/page.tsx', 'const importBooks =', 'const processFile ='],
      ['app/library/page.tsx', 'const processOpenWithFiles =', 'for (const file of openWithFiles)'],
      ['app/library/components/Bookshelf.tsx', 'const importBook =', 'appService.importBook('],
      ['app/library/components/BackupWindow.tsx', 'const handleRestore =', 'restoreFromBackupZip('],
      ['app/opds/page.tsx', 'const handleDownload =', 'await downloadFile('],
    ] as const) {
      const code = source(file);
      const begin = code.indexOf(start);
      const end = code.indexOf(work, begin);
      expect(begin, file).toBeGreaterThan(-1);
      expect(end, file).toBeGreaterThan(begin);
      expect(code.slice(begin, end), file).toMatch(
        /!\(await confirmLearningBoredImport\(appService, _\)\)\) return/u,
      );
    }
    expect(source('app/opds/components/CatalogManager.tsx')).toContain(
      'getLearningBoredImportNotice',
    );
    expect(source('hooks/useOPDSSubscriptions.ts')).not.toContain('confirmLearningBoredImport');
  });

  it('explains private beta capture limits and the cost before the first import', () => {
    vi.stubEnv('NEXT_PUBLIC_LEARNINGBORED_DEPLOYMENT_PROFILE', 'private_beta');
    render(<LearningBoredLibraryEmptyState onImport={vi.fn()} />);
    const steps = screen.getByRole('list', { name: 'Make your first Board' });
    expect(steps.textContent).toContain('supported reflowable EPUB');
    expect(steps.textContent).toMatch(/Board it.*1 Chalk/u);
    expect(steps.textContent).toContain('Check the AI explanation against the text.');
    expect(steps.textContent).toContain('review is free');
    expect(screen.getByText('You can read PDFs, but passage capture is unavailable.')).toBeTruthy();
  });

  it('walks first-time readers from one passage to a Board before practice', () => {
    const importBook = vi.fn();
    render(<LearningBoredLibraryEmptyState onImport={importBook} />);
    const steps = screen.getByRole('list', { name: 'Make your first Board' });
    expect(steps.textContent).toMatch(/passage.*Board it.*review/u);
    fireEvent.click(screen.getByRole('button', { name: 'Import Books' }));
    expect(importBook).toHaveBeenCalledOnce();
  });

  it('leaves the default Readest ordering and collection identity untouched', () => {
    const canonicalShelf = [
      { hash: 'book-one', title: 'First book', format: 'EPUB' } as Book,
      { hash: 'book-two', title: 'Second book', format: 'EPUB' } as Book,
    ];

    expect(orderBookshelfItemsForPresentation(canonicalShelf)).toBe(canonicalShelf);
  });

  it('owns one named Operate work plane and heading', () => {
    render(
      <LearningBoredLibrarySurface
        pageRef={createRef<HTMLDivElement>()}
        title='Your Library'
        controlBar={<div>Library controls</div>}
        busy={false}
        syncing={false}
        syncProgress={0}
        documentCount={1}
        dueCount={3}
        enrichmentStatus='available'
      >
        <section aria-label='Bookshelf'>Fictional shelf</section>
      </LearningBoredLibrarySurface>,
    );

    expect(screen.getAllByRole('main')).toHaveLength(1);
    expect(screen.getByRole('main', { name: 'Your Library' })).toBeTruthy();
    expect(screen.getByRole('heading', { level: 1, name: 'Your Library' })).toBeTruthy();
    expect(screen.getByRole('status').textContent).toBe('3 reviews due');
  });

  it('does not request LearningBored enrichment when Readest is selected', async () => {
    const listDocuments = vi.fn<LearningBoredClient['listDocuments']>();
    const client = clientWithListDocuments(listDocuments);

    render(
      <LearningBoredClientProvider value={client}>
        <SelectedRoutePresentation
          presentation='readest'
          readest={<p>Readest library</p>}
          learningbored={
            <LearningBoredLibraryPresentation>
              {() => <p>LearningBored library</p>}
            </LearningBoredLibraryPresentation>
          }
        />
      </LearningBoredClientProvider>,
    );

    expect(screen.getByText('Readest library')).toBeTruthy();
    await waitFor(() => expect(listDocuments).not.toHaveBeenCalled());
  });

  it('keeps local library actions mounted when enrichment fails', async () => {
    const listDocuments = vi
      .fn<LearningBoredClient['listDocuments']>()
      .mockRejectedValue(new Error('Synthetic offline failure'));
    const localAction = vi.fn();

    render(
      <LearningBoredClientProvider value={clientWithListDocuments(listDocuments)}>
        <LearningBoredLibraryPresentation>
          {(context) => (
            <div>
              <p>{context.enrichmentStatus}</p>
              <p>{context.dueCount === null ? 'Due count unavailable' : context.dueCount}</p>
              <button type='button' onClick={localAction}>
                Open local book
              </button>
            </div>
          )}
        </LearningBoredLibraryPresentation>
      </LearningBoredClientProvider>,
    );

    expect(screen.getByRole('button', { name: 'Open local book' })).toBeTruthy();
    await screen.findByText('unavailable');
    expect(screen.getByText('Due count unavailable')).toBeTruthy();

    fireEvent.click(screen.getByRole('button', { name: 'Open local book' }));
    expect(localAction).toHaveBeenCalledTimes(1);
  });

  it('promotes delayed due work without mutating the canonical shelf', async () => {
    let resolveDocuments:
      | ((value: { documents: LearningBoredDocumentSummary[] }) => void)
      | undefined;
    const listDocuments = vi.fn<LearningBoredClient['listDocuments']>(
      () =>
        new Promise((resolve) => {
          resolveDocuments = resolve;
        }),
    );
    const quiet = { hash: 'book-quiet', title: 'Quiet book', format: 'EPUB' } as Book;
    const urgent = { hash: 'book-urgent', title: 'Urgent book', format: 'EPUB' } as Book;
    const canonicalShelf = [quiet, urgent];

    render(
      <LearningBoredClientProvider value={clientWithListDocuments(listDocuments)}>
        <LearningBoredLibraryPresentation>
          {(context) => {
            const presentedShelf = orderBookshelfItemsForPresentation(
              canonicalShelf,
              context.bookshelfPresentation,
            );
            return (
              <>
                <p>{context.enrichmentStatus}</p>
                <ol aria-label='Presented shelf'>
                  {presentedShelf.map((book) => (
                    <li key={book.hash}>
                      <span>{book.title}</span>
                      {context.bookshelfPresentation.presentItem?.(book)?.status}
                    </li>
                  ))}
                </ol>
              </>
            );
          }}
        </LearningBoredLibraryPresentation>
      </LearningBoredClientProvider>,
    );

    const itemTitles = () =>
      Array.from(screen.getByRole('list', { name: 'Presented shelf' }).children).map(
        (item) => item.querySelector('span')?.textContent,
      );
    expect(itemTitles()).toEqual(['Quiet book', 'Urgent book']);

    await act(async () => {
      resolveDocuments?.({ documents: [document('book-urgent', 5)] });
    });

    await screen.findByText('available');
    expect(screen.getByText('5 due')).toBeTruthy();
    expect(itemTitles()).toEqual(['Urgent book', 'Quiet book']);
    expect(canonicalShelf.map((book) => book.title)).toEqual(['Quiet book', 'Urgent book']);
  });

  it('maps the Reader dark and e-ink settings onto the selected presentation root', () => {
    const listDocuments = vi.fn(async () => ({ documents: [] }));

    useThemeStore.setState({ isDarkMode: true });
    const dark = render(
      <LearningBoredRuntimePresentationProviders>
        <LearningBoredClientProvider value={clientWithListDocuments(listDocuments)}>
          <LearningBoredLibraryPresentation>Library</LearningBoredLibraryPresentation>
        </LearningBoredClientProvider>
      </LearningBoredRuntimePresentationProviders>,
    );
    expect(
      dark.container
        .querySelector('[data-lb-presentation="library"]')
        ?.getAttribute('data-lb-theme'),
    ).toBe('dark');

    dark.unmount();
    useThemeStore.setState({ isDarkMode: false });
    useSettingsStore.setState({
      settings: { globalViewSettings: { isEink: true } } as SystemSettings,
    });
    const eink = render(
      <LearningBoredRuntimePresentationProviders>
        <LearningBoredClientProvider value={clientWithListDocuments(listDocuments)}>
          <LearningBoredLibraryPresentation>Library</LearningBoredLibraryPresentation>
        </LearningBoredClientProvider>
      </LearningBoredRuntimePresentationProviders>,
    );
    expect(
      eink.container
        .querySelector('[data-lb-presentation="library"]')
        ?.getAttribute('data-lb-theme'),
    ).toBe('eink');
  });
});
