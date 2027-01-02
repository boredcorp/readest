import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { BookNote } from '@/types/book';
import { mergePrivateBookNotes } from '@/integrations/learningbored/private-book-config';

vi.hoisted(() => vi.stubEnv('NEXT_PUBLIC_LEARNINGBORED_DEPLOYMENT_PROFILE', 'private_beta'));

const mocks = vi.hoisted(() => ({
  format: 'PDF',
  excerpts: [] as BookNote[],
  copyToNotebook: false,
  dispatch: vi.fn(),
  getCfi: vi.fn(() => 'epubcfi(/6/2!/4/2/1:0)'),
  quickAction: null as string | null,
  onLoad: vi.fn<(event: Event) => void>(),
}));

let setSelectionForTest: ((selection: unknown) => void) | undefined;

vi.mock('@/context/EnvContext', () => ({
  useEnv: () => ({ envConfig: {}, appService: null }),
}));

vi.mock('@/hooks/useTranslation', async () => {
  const { formatLearningBoredCopy } =
    await import('@/integrations/learningbored/presentation/context');
  return { useTranslation: () => formatLearningBoredCopy };
});

vi.mock('@/hooks/useResponsiveSize', () => ({
  useResponsiveSize: (size: number) => size,
}));

vi.mock('@/hooks/useShortcuts', () => ({ default: () => undefined }));
vi.mock('@/app/reader/hooks/useNotesSync', () => ({ useNotesSync: () => undefined }));
vi.mock('@/app/reader/hooks/useReadwiseSync', () => ({ useReadwiseSync: () => undefined }));
vi.mock('@/app/reader/hooks/useHardcoverSync', () => ({ useHardcoverSync: () => undefined }));
vi.mock('@/app/reader/hooks/useFoliateEvents', () => ({
  useFoliateEvents: (_view: unknown, handlers: { onLoad: (event: Event) => void }) => {
    mocks.onLoad.mockImplementation(handlers.onLoad);
  },
}));

vi.mock('@/app/reader/hooks/useTextSelector', () => ({
  useTextSelector: (_bookKey: string, setSelection: (selection: unknown) => void) => {
    setSelectionForTest = setSelection;
    return {
      isTextSelected: { current: true },
      isInstantAnnotating: { current: false },
      handleScroll: () => undefined,
      handleTouchStart: () => undefined,
      handleTouchMove: () => undefined,
      handleTouchEnd: () => undefined,
      handlePointerDown: () => undefined,
      handlePointerMove: () => undefined,
      handlePointerCancel: () => undefined,
      handlePointerUp: () => undefined,
      handleSelectionchange: () => undefined,
      handleShowPopup: () => undefined,
      handleUpToPopup: () => undefined,
      handleContextmenu: () => undefined,
    };
  },
}));

vi.mock('@/store/settingsStore', () => ({
  useSettingsStore: () => ({
    settings: {
      globalReadSettings: {
        highlightStyle: 'highlight',
        highlightStyles: {
          highlight: 'yellow',
          underline: 'red',
          squiggly: 'blue',
        },
      },
    },
  }),
}));

vi.mock('@/store/themeStore', () => ({
  useThemeStore: () => ({ isDarkMode: false }),
}));

vi.mock('@/store/bookDataStore', () => ({
  useBookDataStore: () => ({
    getConfig: () => ({ booknotes: mocks.excerpts }),
    saveConfig: vi.fn(),
    getBookData: () => ({
      book: {
        title: 'Fictional PDF lesson',
        format: mocks.format,
        primaryLanguage: 'en',
      },
      bookDoc: { toc: [], metadata: { language: 'en' } },
      isFixedLayout: true,
    }),
    updateBooknotes: vi.fn(),
  }),
}));

vi.mock('@/store/readerStore', () => ({
  useReaderStore: () => ({
    getProgress: () => ({
      page: 1,
      sectionHref: 'page-1',
      location: { current: 0, next: 1, total: 1 },
    }),
    getView: () => ({
      renderer: {
        addEventListener: vi.fn(),
        removeEventListener: vi.fn(),
      },
      getCFI: mocks.getCfi,
      deselect: vi.fn(),
      addAnnotation: vi.fn(),
    }),
    getViewsById: () => [],
    getViewSettings: () => ({
      vertical: false,
      rtl: false,
      scrolled: false,
      copyToNotebook: mocks.copyToNotebook,
      enableAnnotationQuickActions: !!mocks.quickAction,
      annotationQuickAction: mocks.quickAction,
      defaultFontSize: 16,
      lineHeight: 1.5,
      isEink: false,
      isColorEink: false,
    }),
  }),
}));

vi.mock('@/store/notebookStore', () => ({
  useNotebookStore: () => ({
    setNotebookVisible: vi.fn(),
    setNotebookNewAnnotation: vi.fn(),
  }),
}));

vi.mock('@/store/deviceStore', () => ({
  useDeviceControlStore: () => ({ listenToNativeTouchEvents: vi.fn() }),
}));

vi.mock('@/integrations/learningbored/config', () => ({
  isLearningBoredReaderEnabled: () => true,
}));

vi.mock('@/utils/event', () => ({
  eventDispatcher: {
    dispatch: mocks.dispatch,
    on: vi.fn(),
    off: vi.fn(),
  },
}));

vi.mock('@/utils/sel', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/utils/sel')>();
  return {
    ...actual,
    getPosition: () => ({ point: { x: 120, y: 100 }, dir: 'up' }),
    getPopupPosition: () => ({ point: { x: 20, y: 40 }, dir: 'up' }),
  };
});

vi.mock('@/app/reader/components/annotator/AnnotationPopup', () => ({
  default: ({
    buttons,
  }: {
    buttons: Array<{
      tooltipText: string;
      onClick: () => void;
      visible?: boolean;
    }>;
  }) => (
    <div>
      {buttons
        .filter(({ visible }) => visible !== false)
        .map(({ tooltipText, onClick }) => (
          <button key={tooltipText} type='button' onClick={onClick}>
            {tooltipText}
          </button>
        ))}
    </div>
  ),
}));

vi.mock('@/app/reader/components/annotator/AnnotationRangeEditor', () => ({
  default: () => null,
}));
vi.mock('@/app/reader/components/annotator/WiktionaryPopup', () => ({ default: () => null }));
vi.mock('@/app/reader/components/annotator/WikipediaPopup', () => ({ default: () => null }));
vi.mock('@/app/reader/components/annotator/TranslatorPopup', () => ({ default: () => null }));
vi.mock('@/app/reader/components/annotator/ProofreadPopup', () => ({ default: () => null }));
vi.mock('@/app/reader/components/annotator/ExportMarkdownDialog', () => ({ default: () => null }));
vi.mock('@/integrations/learningbored/LearningBoredCapturePanel', () => ({ default: () => null }));

import Annotator from '@/app/reader/components/annotator/Annotator';
import { subscribeToLearningBoredCaptures } from '@/integrations/learningbored/bridge';

describe('LearningBored PDF action in the annotator', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.stubEnv('NEXT_PUBLIC_LEARNINGBORED_DEPLOYMENT_PROFILE', 'private_beta');
    mocks.quickAction = null;
    mocks.excerpts = [];
    mocks.copyToNotebook = false;
    mocks.format = 'PDF';
    localStorage.clear();
    setSelectionForTest = undefined;

    const gridCell = document.createElement('div');
    gridCell.id = 'gridcell-pdf-book';
    document.body.append(gridCell);
  });

  afterEach(() => {
    vi.unstubAllEnvs();
    cleanup();
    document.body.innerHTML = '';
  });

  it('copies a live excerpt twice, deletes it once and deliberately recreates it with a new ID', async () => {
    mocks.copyToNotebook = true;
    render(<Annotator bookKey='pdf-book' />);
    const paragraph = document.createElement('p');
    paragraph.textContent = 'A fictional line.';
    document.body.append(paragraph);
    const copy = async () => {
      const range = document.createRange();
      range.selectNodeContents(paragraph);
      act(() =>
        setSelectionForTest?.({
          key: 'pdf-book',
          text: range.toString(),
          range,
          index: 0,
          page: 1,
        }),
      );
      fireEvent.click(await screen.findByRole('button', { name: 'Copy' }));
    };
    await copy();
    expect(mocks.excerpts).toHaveLength(1);
    const first = { ...mocks.excerpts[0]!, updatedAt: Date.now() + 60_000 };
    mocks.excerpts[0] = { ...first, note: 'Keep my note' };
    await copy();
    const saved = mergePrivateBookNotes([first], mocks.excerpts);
    expect(saved).toHaveLength(1);
    expect(saved[0]).toMatchObject({ id: first.id, note: 'Keep my note' });
    expect(saved[0]!.updatedAt).toBeGreaterThan(first.updatedAt);
    mocks.excerpts[0]!.deletedAt = Date.now();
    expect(
      mergePrivateBookNotes(saved, mocks.excerpts).filter((entry) => !entry.deletedAt),
    ).toEqual([]);
    await copy();
    expect(mocks.excerpts).toHaveLength(2);
    expect(mocks.excerpts[1]!.id).not.toBe(first.id);
  });

  it('does not open translation from a PDF context menu in the private beta', () => {
    render(<Annotator bookKey='pdf-book' />);
    const doc = Object.assign(new EventTarget(), {
      getSelection: vi.fn(() => ({
        isCollapsed: false,
        getRangeAt: () => document.createRange(),
        toString: () => 'A fictional line',
      })),
    });
    mocks.onLoad(new CustomEvent('load', { detail: { doc, index: 0 } }));
    act(() => {
      doc.dispatchEvent(new Event('contextmenu'));
    });
    expect(doc.getSelection).not.toHaveBeenCalled();
    expect(mocks.getCfi).not.toHaveBeenCalled();
  });

  it.each(['dictionary', 'wikipedia', 'translate'])(
    'restores the local selection menu instead of a saved %s action',
    async (action) => {
      mocks.quickAction = action;
      render(<Annotator bookKey='pdf-book' />);
      const paragraph = document.createElement('p');
      paragraph.textContent = 'A fictional process.';
      document.body.append(paragraph);
      const range = document.createRange();
      range.selectNodeContents(paragraph);
      act(() => {
        setSelectionForTest?.({
          key: 'pdf-book',
          text: range.toString(),
          range,
          index: 0,
          page: 1,
        });
      });
      expect(await screen.findByRole('button', { name: 'Copy' })).toBeTruthy();
      expect(screen.queryByRole('button', { name: /Dictionary|Wikipedia|Translate/u })).toBeNull();
    },
  );

  it.each([19, 12001])(
    'warns without publishing an EPUB selection of length %i',
    async (length) => {
      mocks.format = 'EPUB';
      const received = vi.fn();
      const unsubscribe = subscribeToLearningBoredCaptures(received);
      try {
        render(<Annotator bookKey='pdf-book' />);
        const paragraph = document.createElement('p');
        paragraph.textContent = 'x'.repeat(length);
        document.body.append(paragraph);
        const range = document.createRange();
        range.selectNodeContents(paragraph);
        act(() =>
          setSelectionForTest?.({
            key: 'pdf-book',
            text: range.toString(),
            range,
            index: 0,
            page: 1,
          }),
        );
        fireEvent.click(
          await screen.findByRole('button', {
            name: 'Board it — capture the selected passage for LearningBored',
          }),
        );
        expect(mocks.dispatch).toHaveBeenCalledWith('toast', {
          type: 'warning',
          message: 'Select between 20 and 12000 characters for Board it.',
          timeout: 4000,
        });
        expect(received).not.toHaveBeenCalled();
      } finally {
        unsubscribe();
      }
    },
  );

  it('shows the learner-visible unavailable warning when Board it is chosen for a PDF', async () => {
    render(<Annotator bookKey='pdf-book' />);

    const paragraph = document.createElement('p');
    paragraph.textContent = 'A fictional PDF passage about a generic process.';
    document.body.append(paragraph);
    const range = document.createRange();
    range.selectNodeContents(paragraph);

    expect(setSelectionForTest).toBeDefined();
    act(() => {
      setSelectionForTest?.({
        key: 'pdf-book',
        text: range.toString(),
        range,
        index: 0,
        page: 1,
      });
    });

    const boardIt = await screen.findByRole('button', {
      name: 'Board it — capture the selected passage for LearningBored',
    });
    fireEvent.click(boardIt);

    await waitFor(() => {
      expect(mocks.dispatch).toHaveBeenCalledWith('toast', {
        type: 'warning',
        message: 'Board it is unavailable for PDF because exact selected text cannot be preserved.',
        timeout: 4000,
      });
    });
    expect(mocks.getCfi).not.toHaveBeenCalled();
  });
});
