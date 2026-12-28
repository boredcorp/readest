import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('@/hooks/useTranslation', () => ({
  useTranslation: () => (message: string) => message,
}));

import LearningBoredReviewPanel, {
  type LearningBoredReviewOutboxStore,
} from '@/integrations/learningbored/LearningBoredReviewPanel';
import type {
  LearningBoredClient,
  LearningBoredDueReviewItem,
  LearningBoredReviewAnswer,
  LearningBoredReviewGrade,
  LearningBoredSubmitReviewGradeInput,
} from '@/integrations/learningbored/client';
import {
  createAccountGradeOutbox,
  createLearningBoredReviewGradeOutboxEntry,
  writeLearningBoredReviewGradeOutbox,
} from '@/integrations/learningbored/review-grade-outbox';
import { clearDeletedStudyDocument } from '@/integrations/learningbored/study-document-removal';
import { LearningBoredPresentationThemeProvider } from '@/integrations/learningbored/presentation/context';
import {
  createStudyStorage,
  StudyAccountContext,
} from '@/integrations/learningbored/study-storage';

const REQUEST_ID = '00000000-0000-4000-8000-000000000006';

const intervals = {
  again: { intervalSeconds: 60, intervalDays: 0, dueAt: '2026-08-02T12:01:00.000Z' },
  hard: { intervalSeconds: 600, intervalDays: 0, dueAt: '2026-08-02T12:10:00.000Z' },
  good: { intervalSeconds: 172_800, intervalDays: 2, dueAt: '2026-08-04T12:00:00.000Z' },
  easy: {
    intervalSeconds: 31_536_000,
    intervalDays: 365,
    dueAt: '2027-08-02T12:00:00.000Z',
  },
} as const;

function dueItem(
  id: string,
  stem: string,
  kind: LearningBoredDueReviewItem['recallItem']['kind'] = 'multiple_choice',
): LearningBoredDueReviewItem {
  return {
    recallItem: {
      id,
      kind,
      stem,
      documentId: 'document-fictional',
      conceptIds: [`concept-${id}`],
      ...(kind === 'multiple_choice'
        ? {
            options: [
              { id: 'choice-1', text: 'The outer fictional ring.' },
              { id: 'choice-2', text: 'The inner fictional rotor.' },
            ],
          }
        : {}),
    },
    reviewState: {
      state: 'new',
      dueAt: null,
      reps: 0,
      lapses: 0,
      overdueDays: 0,
    },
    intervalPreviews: intervals,
    source: {
      documentTitle: 'Fictional mechanics notes',
      chapter: 'Gentle mechanisms',
      pageLabel: 'p. 7',
      passageId: 'passage-fictional',
    },
  };
}

function revealedAnswer(): LearningBoredReviewAnswer {
  const selectedText = 'The inner fictional rotor moves while the outer ring stays still.';
  return {
    answer: 'The inner fictional rotor moves.',
    explanation: 'The passage contrasts the moving inner part with the stationary outer ring.',
    optionRationales: [
      {
        id: 'choice-1',
        text: 'The outer fictional ring.',
        isCorrect: false,
        rationale: 'The source describes the outer ring as stationary.',
      },
      {
        id: 'choice-2',
        text: 'The inner fictional rotor.',
        isCorrect: true,
        rationale: 'The source explicitly identifies the inner rotor as moving.',
      },
    ],
    rubric: ['Names the inner rotor.', 'Distinguishes it from the stationary ring.'],
    anchor: {
      documentId: 'document-fictional',
      title: 'Fictional mechanics notes',
      readerBookId: 'reader-book-fictional',
      passageId: 'passage-fictional',
      chapter: 'Gentle mechanisms',
      pageLabel: 'p. 7',
      location: {
        version: 1,
        kind: 'cfi',
        bookId: 'reader-book-fictional',
        cfi: 'epubcfi(/6/2!/4/2/1:0)',
        pageIndex: 6,
        pageLabel: 'p. 7',
      },
      sourceSpan: { sourceStart: 0, sourceEnd: selectedText.length },
      sourceText: selectedText,
      selectedText,
    },
  };
}

function reviewQueue(items: LearningBoredDueReviewItem[]) {
  return {
    items,
    queue: {
      dueNow: items.filter((item) => item.reviewState.dueAt !== null).length,
      dueToday: items.filter((item) => item.reviewState.dueAt !== null).length,
      newAvailable: items.filter((item) => item.reviewState.dueAt === null).length,
      reviewedToday: 4,
      dailyTarget: 12,
    },
  };
}

function createClient(
  items: LearningBoredDueReviewItem[],
  overrides: Partial<LearningBoredClient> = {},
): LearningBoredClient {
  const answer = revealedAnswer();
  return {
    getCredits: vi.fn(async () => ({
      availableChalk: 0,
      reservedChalk: 0,
      lifetimeGranted: 0,
      lifetimeSpent: 0,
      recent: [],
    })),
    listDocuments: vi.fn(async () => ({ documents: [] })),
    deleteDocument: vi.fn(async () => {
      throw new Error('Unexpected study document deletion');
    }),
    getDocument: vi.fn(async () => {
      throw new Error('Not used by review tests.');
    }),
    getDocumentMastery: vi.fn(async () => {
      throw new Error('Not used by review tests.');
    }),
    getDocumentReadiness: vi.fn(async () => {
      throw new Error('Not used by review tests.');
    }),
    listBlueprints: vi.fn(async () => ({ blueprints: [] })),
    createBlueprint: vi.fn(async () => {
      throw new Error('Not used by review tests.');
    }),
    patchBlueprint: vi.fn(async () => {
      throw new Error('Not used by review tests.');
    }),
    attachBlueprint: vi.fn(async () => {
      throw new Error('Not used by review tests.');
    }),
    setManualConceptMapping: vi.fn(async () => {
      throw new Error('Not used by review tests.');
    }),
    getBoardComprehension: vi.fn(async () => {
      throw new Error('Not used by review tests.');
    }),
    submitBoardComprehension: vi.fn(async () => {
      throw new Error('Not used by review tests.');
    }),
    createGeneration: vi.fn(async () => {
      throw new Error('Not used by review tests.');
    }),
    getGeneration: vi.fn(async () => {
      throw new Error('Not used by review tests.');
    }),
    getBoard: vi.fn(async () => {
      throw new Error('Not used by review tests.');
    }),
    rerenderBoard: vi.fn(async () => {
      throw new Error('Not used by review tests.');
    }),
    requestFigureRegeneration: vi.fn(async () => {
      throw new Error('Not used by review tests.');
    }),
    getFigureRegeneration: vi.fn(async () => {
      throw new Error('Not used by review tests.');
    }),
    cancelGeneration: vi.fn(async () => {
      throw new Error('Not used by review tests.');
    }),
    retryGeneration: vi.fn(async () => {
      throw new Error('Not used by review tests.');
    }),
    getNextReviewItems: vi.fn(async () => reviewQueue(items)),
    revealReviewItem: vi.fn(async (recallItemId) => ({ recallItemId, answer })),
    submitReviewGrade: vi.fn(async (input) => ({
      clientRequestId: input.clientRequestId,
      recallItemId: input.recallItemId,
      grade: input.grade,
      answer,
      reviewState: {
        state: 'learning' as const,
        stability: 1.4,
        difficulty: 5.1,
        reps: 1,
        lapses: 0,
        lastReviewedAt: '2026-08-02T12:00:00.000Z',
        dueAt: '2026-08-04T12:00:00.000Z',
        intervalSeconds: 172_800,
        intervalDays: 2,
      },
      schedulerVersion: '1.0.0',
    })),
    submitReviewGradeBatch: vi.fn(async () => ({ results: [] })),
    getReviewStats: vi.fn(async () => ({
      daily: [],
      intervalBuckets: [],
      totalReviews: 0,
      retentionRate: 0,
      lapseRate: 0,
      currentStreak: 0,
    })),
    submitFeedback: vi.fn(async () => undefined),
    ...overrides,
  };
}

async function beginReview(): Promise<void> {
  const begin = await screen.findByRole('button', { name: 'Begin review' });
  begin.focus();
  fireEvent.click(begin);
}

async function waitForGradesReady(): Promise<void> {
  await waitFor(() => {
    const again = screen.getByRole('button', { name: 'Again, next review 1 min' });
    expect((again as HTMLButtonElement).disabled).toBe(false);
  });
}

describe('LearningBored review panel', () => {
  beforeEach(() => {
    Object.defineProperty(window, 'innerWidth', { configurable: true, value: 375 });
    vi.spyOn(globalThis.crypto, 'randomUUID').mockReturnValue(REQUEST_ID);
    localStorage.clear();
  });

  afterEach(() => {
    cleanup();
    localStorage.clear();
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
  });

  it('does not send a private grade before reservation or after a queued account change', async () => {
    let active = true;
    const isCurrent = () => active;
    const storage = createStudyStorage('current', isCurrent);
    const account = { revision: 1, storage, isCurrent };
    const request = vi.fn(async (_key: string, operation: () => unknown) => operation());
    vi.stubGlobal('navigator', { locks: { request } });
    const client = createClient([dueItem('recall-one', 'Which fictional component moves?')]);
    render(
      <StudyAccountContext.Provider value={account}>
        <LearningBoredReviewPanel client={client} onClose={vi.fn()} />
      </StudyAccountContext.Provider>,
    );
    await beginReview();
    fireEvent.keyDown(window, { key: ' ', code: 'Space' });
    await screen.findByText('The inner fictional rotor moves.');
    await waitForGradesReady();
    let release!: () => void;
    const turn = new Promise<void>((resolve) => {
      release = resolve;
    });
    request.mockImplementationOnce((_key, operation) => turn.then(operation));
    fireEvent.keyDown(window, { key: '3', code: 'Digit3' });
    fireEvent.keyDown(window, { key: '4', code: 'Digit4' });
    expect(request).toHaveBeenCalledTimes(2);
    expect(client.submitReviewGrade).not.toHaveBeenCalled();
    active = false;
    release();
    await request.mock.results[1]?.value;
    expect(localStorage.length).toBe(0);
    expect(client.submitReviewGrade).not.toHaveBeenCalled();
  });

  it('does not present a false mobile drag affordance', async () => {
    const client = createClient([dueItem('recall-one', 'Which fictional component moves?')]);
    render(<LearningBoredReviewPanel client={client} onClose={vi.fn()} />);

    await screen.findByText('1 question is due now.');
    const panel = screen.getByTestId('learningbored-review-panel');
    expect(panel.querySelector('[aria-hidden="true"] > .h-1.w-10.rounded-full')).toBeNull();
  });

  it.each([
    ['document-1', undefined, 'From this book'],
    ['document-1', 'concept-1', 'This concept'],
    [undefined, undefined, 'Your due questions'],
  ] as const)('names the actual review scope %s %s', async (documentId, conceptId, label) => {
    const client = createClient([dueItem('recall-one', 'Which fictional component moves?')]);
    render(
      <LearningBoredReviewPanel
        client={client}
        onClose={vi.fn()}
        documentId={documentId}
        conceptId={conceptId}
      />,
    );
    await screen.findByText('1 question is due now.');
    expect(screen.getByText(label)).toBeTruthy();
    expect(client.revealReviewItem).not.toHaveBeenCalled();
  });

  it('owns a theme-aware presentation scope and explicit start state', async () => {
    const client = createClient([dueItem('recall-one', 'Which fictional component moves?')]);
    render(
      <LearningBoredPresentationThemeProvider value='dark'>
        <LearningBoredReviewPanel client={client} onClose={vi.fn()} />
      </LearningBoredPresentationThemeProvider>,
    );

    await screen.findByText('1 question is due now.');
    const panel = screen.getByTestId('learningbored-review-panel');
    expect(panel.classList.contains('lb-presentation')).toBe(true);
    expect(panel.getAttribute('data-lb-theme')).toBe('dark');
    expect(panel.getAttribute('data-lb-presentation')).toBe('review-work-surface');
    expect(panel.getAttribute('data-lb-review-state')).toBe('start');
    expect(panel.getAttribute('data-design-version')).toBe('facing-pages-v1');
    expect(panel.hasAttribute('data-impeccable-seed')).toBe(false);
    expect(panel.querySelector('style')).toBeNull();
  });

  it('renders a genuine empty initial queue as empty instead of a disabled start state', async () => {
    const client = createClient([]);
    render(<LearningBoredReviewPanel client={client} onClose={vi.fn()} />);

    expect(
      await screen.findByRole('heading', { name: 'No validated questions are due' }),
    ).toBeTruthy();
    expect(
      screen.getByText(
        '0 reviewed. No more validated questions are available from the remaining queue right now.',
      ),
    ).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Begin review' })).toBeNull();
    expect(
      screen.getByTestId('learningbored-review-panel').getAttribute('data-lb-review-state'),
    ).toBe('empty');
  });

  it('accepts an in-memory answer-free outbox without touching browser storage', async () => {
    const client = createClient([dueItem('recall-one', 'Which fictional component moves?')]);
    let stored: Parameters<LearningBoredReviewOutboxStore['write']>[0] | null = null;
    const writtenEntries: Parameters<LearningBoredReviewOutboxStore['write']>[0][] = [];
    const outboxStore: LearningBoredReviewOutboxStore = {
      read: vi.fn<LearningBoredReviewOutboxStore['read']>(() => ({ status: 'empty' })),
      write: vi.fn<LearningBoredReviewOutboxStore['write']>((entry) => {
        stored = entry;
        writtenEntries.push(entry);
        return { status: 'stored' };
      }),
      clear: vi.fn<LearningBoredReviewOutboxStore['clear']>(() => {
        stored = null;
        return { status: 'cleared' };
      }),
    };

    render(
      <LearningBoredReviewPanel client={client} onClose={vi.fn()} outboxStore={outboxStore} />,
    );
    await beginReview();
    fireEvent.keyDown(window, { key: ' ', code: 'Space' });
    await screen.findByText('The inner fictional rotor moves.');
    fireEvent.click(screen.getByRole('button', { name: 'Good, next review 2 days' }));

    await screen.findByRole('heading', { name: 'Review complete' });
    expect(outboxStore.write).toHaveBeenCalledTimes(1);
    expect(outboxStore.clear).toHaveBeenCalledWith(REQUEST_ID);
    const persistedRequest = JSON.stringify(writtenEntries[0]);
    expect(persistedRequest).not.toContain('The inner fictional rotor moves.');
    expect(persistedRequest).not.toContain('explanation');
    expect(localStorage.length).toBe(0);
    expect(stored).toBeNull();
  });

  it('keeps the AI-generated source-check notice visible throughout recall study', async () => {
    const client = createClient([dueItem('recall-one', 'Which fictional component moves?')]);
    render(<LearningBoredReviewPanel client={client} onClose={vi.fn()} />);

    await screen.findByText('1 question is due now.');
    const notice = screen.getByRole('note', { name: 'AI-generated review notice' });
    expect(notice.textContent).toContain(
      'AI-generated study aid. Check important details against the source.',
    );

    await beginReview();
    expect(screen.getByRole('note', { name: 'AI-generated review notice' })).toBe(notice);

    fireEvent.keyDown(window, { key: ' ', code: 'Space' });
    await screen.findByText('The inner fictional rotor moves.');
    expect(screen.getByRole('note', { name: 'AI-generated review notice' })).toBe(notice);
  });

  it('keeps answer material out of the DOM until a deliberate Space reveal', async () => {
    const item = dueItem('recall-one', 'Which fictional component moves?');
    const client = createClient([item]);

    render(
      <LearningBoredReviewPanel
        client={client}
        documentId='document-fictional'
        conceptId='concept-fictional'
        onClose={vi.fn()}
      />,
    );

    expect(await screen.findByText('1 question is due now.')).toBeTruthy();
    expect(client.getNextReviewItems).toHaveBeenCalledWith(
      { limit: 20, documentId: 'document-fictional', conceptId: 'concept-fictional' },
      expect.objectContaining({ signal: expect.any(AbortSignal) }),
    );
    expect(screen.queryByText('The inner fictional rotor moves.')).toBeNull();
    expect(screen.queryByText(/stationary outer ring/u)).toBeNull();
    expect(screen.queryByText(/Names the inner rotor/u)).toBeNull();
    expect(client.revealReviewItem).not.toHaveBeenCalled();

    await beginReview();
    const question = screen.getByRole('heading', { name: 'Which fictional component moves?' });
    expect(question).toBeTruthy();
    await waitFor(() => expect(document.activeElement).toBe(question));
    expect(screen.getByTestId('learningbored-review-status').textContent).toBe('Review started.');
    expect(screen.getByText('The outer fictional ring.')).toBeTruthy();
    expect(screen.queryByText('The inner fictional rotor moves.')).toBeNull();

    fireEvent.click(screen.getByLabelText('The inner fictional rotor.'));
    expect(
      screen.getByTestId('learningbored-review-panel').getAttribute('data-lb-review-state'),
    ).toBe('selected-choice');
    expect(
      screen.getByRole('region', { name: 'Review question and answer' }).getAttribute('tabindex'),
    ).toBe('0');

    fireEvent.keyDown(window, { key: ' ', code: 'Space' });

    expect(await screen.findByText('The inner fictional rotor moves.')).toBeTruthy();
    await waitFor(() => {
      expect(document.activeElement).toBe(screen.getByText('Answer').closest('section'));
    });
    expect(screen.getByTestId('learningbored-review-status').textContent).toBe(
      'Answer revealed. Choose a grade from 1 to 4.',
    );
    expect(
      screen.getByTestId('learningbored-review-panel').getAttribute('data-lb-review-state'),
    ).toBe('revealed-answer');
    expect(client.revealReviewItem).toHaveBeenCalledTimes(1);
    expect(screen.getByText(/contrasts the moving inner part/u)).toBeTruthy();
    expect(screen.getByText('The source describes the outer ring as stationary.')).toBeTruthy();
    expect(
      screen.getByText('The source explicitly identifies the inner rotor as moving.'),
    ).toBeTruthy();
    expect(screen.getByText('Names the inner rotor.')).toBeTruthy();
    expect(screen.getByText('Distinguishes it from the stationary ring.')).toBeTruthy();
    expect(
      screen.getAllByText('Fictional mechanics notes · Gentle mechanisms · p. 7'),
    ).toHaveLength(2);
    expect(
      screen.getByText('The inner fictional rotor moves while the outer ring stays still.'),
    ).toBeTruthy();

    expect(screen.getByRole('button', { name: 'Again, next review 1 min' })).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Hard, next review 10 min' })).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Good, next review 2 days' })).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Easy, next review 1 year' })).toBeTruthy();
    expect(
      screen
        .getByRole('button', { name: 'Again, next review 1 min' })
        .getAttribute('aria-keyshortcuts'),
    ).toBe('1');
    expect(screen.getByRole('button', { name: 'Close review' }).getAttribute('title')).toBe(
      'Close review',
    );
    expect(
      screen.getByRole('group', { name: 'Recall grade' }).querySelectorAll('button'),
    ).toHaveLength(4);

    const panel = screen.getByTestId('learningbored-review-panel');
    expect(panel.classList.contains('lb-presentation')).toBe(true);
  });

  it.each<[string, LearningBoredReviewGrade]>([
    ['1', 'again'],
    ['2', 'hard'],
    ['3', 'good'],
    ['4', 'easy'],
  ])('maps keyboard grade %s to %s and completes immediately', async (key, grade) => {
    const item = dueItem('recall-one', 'Which fictional component moves?');
    const client = createClient([item]);
    render(<LearningBoredReviewPanel client={client} onClose={vi.fn()} />);

    await beginReview();
    fireEvent.keyDown(window, { key: ' ', code: 'Space' });
    await screen.findByText('The inner fictional rotor moves.');
    await waitForGradesReady();
    fireEvent.keyDown(window, { key, code: `Digit${key}` });

    expect(await screen.findByRole('heading', { name: 'Review complete' })).toBeTruthy();
    expect(screen.getByTestId('learningbored-review-status').textContent).toMatch(
      /recorded\. Review complete\.$/u,
    );
    expect(client.submitReviewGrade).toHaveBeenCalledWith(
      expect.objectContaining({
        clientRequestId: REQUEST_ID,
        recallItemId: 'recall-one',
        delivery: 'interactive',
        grade,
      }),
    );
  });

  it('offers document progress when a scoped review completes', async () => {
    const item = dueItem('recall-one', 'Which fictional component moves?');
    const client = createClient([item]);
    const onOpenProgress = vi.fn();
    render(
      <LearningBoredReviewPanel
        client={client}
        documentId='document-fictional'
        onClose={vi.fn()}
        onOpenProgress={onOpenProgress}
      />,
    );

    await beginReview();
    fireEvent.keyDown(window, { key: ' ', code: 'Space' });
    await screen.findByText('The inner fictional rotor moves.');
    await waitForGradesReady();
    fireEvent.click(screen.getByRole('button', { name: 'Good, next review 2 days' }));

    fireEvent.click(await screen.findByRole('button', { name: 'View progress' }));
    expect(onOpenProgress).toHaveBeenCalledWith('document-fictional');
  });

  it('holds one request ID through an uncertain grade retry, then advances to the next item', async () => {
    const first = dueItem('recall-one', 'Which fictional component moves?');
    const second = dueItem('recall-two', 'What remains stationary?', 'short_answer');
    const submitReviewGrade = vi
      .fn<LearningBoredClient['submitReviewGrade']>()
      .mockRejectedValueOnce(new Error('Connection lost after write.'))
      .mockImplementationOnce(async (input) => createClient([]).submitReviewGrade(input));
    const getNextReviewItems = vi
      .fn<LearningBoredClient['getNextReviewItems']>()
      .mockResolvedValueOnce(reviewQueue([first, second]))
      .mockResolvedValueOnce(reviewQueue([second]));
    const client = createClient([first, second], { submitReviewGrade, getNextReviewItems });
    render(<LearningBoredReviewPanel client={client} onClose={vi.fn()} />);

    await beginReview();
    fireEvent.keyDown(window, { key: ' ', code: 'Space' });
    await screen.findByText('The inner fictional rotor moves.');
    await waitForGradesReady();
    fireEvent.keyDown(window, { key: '3', code: 'Digit3' });

    const retry = await screen.findByRole('button', { name: 'Retry grade' });
    expect((retry as HTMLButtonElement).disabled).toBe(false);
    expect(
      screen.getByTestId('learningbored-review-panel').getAttribute('data-lb-review-state'),
    ).toBe('pending-outbox');
    expect(screen.getByText('Which fictional component moves?')).toBeTruthy();
    const suppress = screen.getByRole('button', { name: 'Bad choice' }) as HTMLButtonElement;
    expect(suppress.disabled).toBe(true);
    fireEvent.click(suppress);
    expect(client.submitFeedback).not.toHaveBeenCalled();
    fireEvent.click(retry);

    expect(await screen.findByText('What remains stationary?')).toBeTruthy();
    const requests = submitReviewGrade.mock.calls.map(
      (call) => (call[0] as LearningBoredSubmitReviewGradeInput).clientRequestId,
    );
    expect(requests).toEqual([REQUEST_ID, REQUEST_ID]);
    const [initial, retryRequest] = submitReviewGrade.mock.calls.map(([request]) => request);
    expect(initial?.delivery).toBe('interactive');
    expect(retryRequest).toEqual({ ...initial, delivery: 'recovered' });
    expect(screen.queryByText('The inner fictional rotor moves.')).toBeNull();
  });

  it.each(['document-fictional', 'another-book'])(
    'marks a saved grade recovered when opening %s a day later',
    async (book) => {
      const first = dueItem('recall-one', 'Which fictional component moves?');
      const second = dueItem('recall-two', 'What remains stationary?', 'short_answer');
      const firstSubmit = vi
        .fn<LearningBoredClient['submitReviewGrade']>()
        .mockRejectedValue(new Error('Connection lost after write.'));
      const firstClient = createClient([first], { submitReviewGrade: firstSubmit });
      const firstRender = render(
        <LearningBoredReviewPanel
          client={firstClient}
          documentId='document-fictional'
          onClose={vi.fn()}
        />,
      );

      await beginReview();
      fireEvent.click(screen.getByLabelText('The inner fictional rotor.'));
      fireEvent.keyDown(window, { key: ' ', code: 'Space' });
      await screen.findByText('The inner fictional rotor moves.');
      await waitForGradesReady();
      fireEvent.keyDown(window, { key: '3', code: 'Digit3' });

      expect(await screen.findByRole('button', { name: 'Retry grade' })).toBeTruthy();
      fireEvent.keyDown(window, { key: '4', code: 'Digit4' });
      expect(firstSubmit).toHaveBeenCalledTimes(1);
      expect(globalThis.crypto.randomUUID).toHaveBeenCalledTimes(1);

      expect(localStorage).toHaveLength(1);
      const storageKey = localStorage.key(0);
      expect(storageKey).not.toBeNull();
      const persistedRaw = localStorage.getItem(storageKey!);
      expect(persistedRaw).not.toBeNull();
      const persisted = JSON.parse(persistedRaw!) as {
        documentScope: string | null;
        occurrence: {
          recallItemId: string;
          documentId: string;
          state: string;
          dueAt: string | null;
        };
        request: LearningBoredSubmitReviewGradeInput;
      };
      expect(persisted).toMatchObject({
        documentScope: 'document-fictional',
        occurrence: {
          recallItemId: 'recall-one',
          documentId: 'document-fictional',
          state: 'new',
          dueAt: null,
        },
        request: {
          clientRequestId: REQUEST_ID,
          recallItemId: 'recall-one',
          reviewOccurrence: { state: 'new', dueAt: null, reps: 0, lapses: 0 },
          grade: 'good',
          answeredOptionId: 'choice-2',
        },
      });
      expect(persistedRaw).not.toContain('"answer":');
      expect(persistedRaw).not.toContain('"explanation":');
      expect(persistedRaw).not.toContain('"anchor":');
      expect(persistedRaw).not.toContain('"sourceText":');
      expect(persistedRaw).not.toContain('"selectedText":');
      expect(persistedRaw).not.toContain('"delivery":');
      expect(firstSubmit).toHaveBeenCalledWith({ ...persisted.request, delivery: 'interactive' });

      firstRender.unmount();

      vi.spyOn(Date, 'now').mockReturnValue(Date.now() + 25 * 60 * 60 * 1000);
      second.recallItem.documentId = book;
      const secondClient = createClient([second]);
      render(
        <LearningBoredReviewPanel client={secondClient} documentId={book} onClose={vi.fn()} />,
      );

      expect(await screen.findByRole('button', { name: 'Begin review' })).toBeTruthy();
      expect(secondClient.submitReviewGrade).toHaveBeenCalledTimes(1);
      expect(secondClient.submitReviewGrade).toHaveBeenCalledWith(
        { ...persisted.request, delivery: 'recovered' },
        expect.objectContaining({ signal: expect.any(AbortSignal) }),
      );
      expect(secondClient.getNextReviewItems).toHaveBeenCalledWith(
        { limit: 20, documentId: book },
        expect.objectContaining({ signal: expect.any(AbortSignal) }),
      );
      expect(globalThis.crypto.randomUUID).toHaveBeenCalledTimes(1);
      expect(localStorage).toHaveLength(0);

      await beginReview();
      expect(screen.getByText('What remains stationary?')).toBeTruthy();
    },
  );

  it('replays an already-applied ID and reloads so its newly-due occurrence remains', async () => {
    const original = dueItem('recall-one', 'Which fictional component moves?');
    const request: LearningBoredSubmitReviewGradeInput = {
      clientRequestId: REQUEST_ID,
      recallItemId: original.recallItem.id,
      reviewOccurrence: { state: 'new', dueAt: null, reps: 0, lapses: 0 },
      grade: 'good',
      elapsedMs: 420,
    };
    const entry = createLearningBoredReviewGradeOutboxEntry(
      original,
      'document-fictional',
      request,
    );
    expect(writeLearningBoredReviewGradeOutbox(entry)).toEqual({ status: 'stored' });

    const newlyDue: LearningBoredDueReviewItem = {
      ...original,
      reviewState: {
        ...original.reviewState,
        state: 'learning',
        dueAt: '2026-08-02T11:59:00.000Z',
        reps: 1,
      },
    };
    const client = createClient([newlyDue]);
    render(
      <LearningBoredReviewPanel
        client={client}
        documentId='document-fictional'
        onClose={vi.fn()}
      />,
    );

    expect(await screen.findByRole('button', { name: 'Begin review' })).toBeTruthy();
    expect(client.submitReviewGrade).toHaveBeenCalledWith(
      { ...request, delivery: 'recovered' },
      expect.objectContaining({ signal: expect.any(AbortSignal) }),
    );
    expect(localStorage).toHaveLength(0);
    await beginReview();
    expect(screen.getByText('Which fictional component moves?')).toBeTruthy();
    expect(screen.queryByText('The inner fictional rotor moves.')).toBeNull();
    expect(globalThis.crypto.randomUUID).not.toHaveBeenCalled();
  });

  it('does not let an unapplied stale grade advance a newer occurrence after reopen', async () => {
    const original = dueItem('recall-one', 'Which fictional component moves?');
    const request: LearningBoredSubmitReviewGradeInput = {
      clientRequestId: REQUEST_ID,
      recallItemId: original.recallItem.id,
      reviewOccurrence: { state: 'new', dueAt: null, reps: 0, lapses: 0 },
      grade: 'good',
    };
    const entry = createLearningBoredReviewGradeOutboxEntry(
      original,
      'document-fictional',
      request,
    );
    expect(writeLearningBoredReviewGradeOutbox(entry)).toEqual({ status: 'stored' });

    const newlyDue: LearningBoredDueReviewItem = {
      ...original,
      reviewState: {
        ...original.reviewState,
        state: 'learning',
        dueAt: '2026-08-02T11:59:00.000Z',
        reps: 1,
      },
    };
    const staleOccurrence = Object.assign(
      new Error('The recall item has advanced since this review occurrence was loaded.'),
      { status: 400, code: 'invalid_request' },
    );
    const submitReviewGrade = vi
      .fn<LearningBoredClient['submitReviewGrade']>()
      .mockRejectedValue(staleOccurrence);
    const client = createClient([newlyDue], { submitReviewGrade });
    render(
      <LearningBoredReviewPanel
        client={client}
        documentId='document-fictional'
        onClose={vi.fn()}
      />,
    );

    expect(await screen.findByRole('button', { name: 'Reload review' })).toBeTruthy();
    expect(submitReviewGrade).toHaveBeenCalledTimes(1);
    expect(submitReviewGrade).toHaveBeenCalledWith(
      expect.objectContaining({
        clientRequestId: REQUEST_ID,
        delivery: 'recovered',
        reviewOccurrence: { state: 'new', dueAt: null, reps: 0, lapses: 0 },
      }),
      expect.objectContaining({ signal: expect.any(AbortSignal) }),
    );
    expect(localStorage).toHaveLength(0);

    fireEvent.click(screen.getByRole('button', { name: 'Reload review' }));
    await waitFor(() => expect(client.getNextReviewItems).toHaveBeenCalledTimes(2));
    expect(submitReviewGrade).toHaveBeenCalledTimes(1);
    await beginReview();
    expect(screen.getByText('Which fictional component moves?')).toBeTruthy();
    expect(screen.queryByText('The inner fictional rotor moves.')).toBeNull();
  });

  it('does not submit until the same grade request can be persisted safely', async () => {
    const item = dueItem('recall-one', 'Which fictional component moves?');
    const client = createClient([item]);
    render(<LearningBoredReviewPanel client={client} onClose={vi.fn()} />);

    await beginReview();
    fireEvent.keyDown(window, { key: ' ', code: 'Space' });
    await screen.findByText('The inner fictional rotor moves.');
    await waitForGradesReady();
    const setItem = vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => {
      throw new Error('Storage is unavailable.');
    });
    fireEvent.keyDown(window, { key: '3', code: 'Digit3' });

    expect(
      await screen.findByText(
        'This grade was not sent because its retry-safe local record could not be saved. Retry when local storage is available.',
      ),
    ).toBeTruthy();
    expect(client.submitReviewGrade).not.toHaveBeenCalled();
    fireEvent.keyDown(window, { key: '4', code: 'Digit4' });
    expect(client.submitReviewGrade).not.toHaveBeenCalled();
    expect(globalThis.crypto.randomUUID).toHaveBeenCalledTimes(1);

    setItem.mockRestore();
    fireEvent.click(screen.getByRole('button', { name: 'Retry grade' }));
    expect(await screen.findByRole('heading', { name: 'Review complete' })).toBeTruthy();
    expect(client.submitReviewGrade).toHaveBeenCalledTimes(1);
    expect(client.submitReviewGrade).toHaveBeenCalledWith(
      expect.objectContaining({
        clientRequestId: REQUEST_ID,
        grade: 'good',
        delivery: 'recovered',
      }),
    );
  });

  function reserveOtherBookGrade(storage?: ReturnType<typeof createStudyStorage>) {
    const other = dueItem('another-question', 'Which fictional part is stationary?');
    other.recallItem.documentId = 'another-book';
    const entry = createLearningBoredReviewGradeOutboxEntry(other, 'another-book', {
      clientRequestId: 'other-tab',
      recallItemId: other.recallItem.id,
      reviewOccurrence: { state: 'new', dueAt: null, reps: 0, lapses: 0 },
      grade: 'easy',
      elapsedMs: 1200,
    });
    expect(writeLearningBoredReviewGradeOutbox(entry, Date.now(), storage)).toEqual({
      status: 'stored',
    });
    return entry.request;
  }

  it.each(['while waiting', 'before the removal signal', 'during the retry'] as const)(
    'retires another document’s grade when it is deleted %s',
    async (timing) => {
      const request = vi.fn(async (_key: string, operation: () => unknown) => operation());
      vi.stubGlobal('navigator', { locks: { request } });
      const isCurrent = () => true;
      const storage = createStudyStorage('current', isCurrent);
      const account = { revision: 1, storage, isCurrent };
      const outbox = createAccountGradeOutbox(storage);
      reserveOtherBookGrade(storage);
      const client = createClient([dueItem('recall-one', 'Which fictional component moves?')]);
      vi.mocked(client.submitReviewGrade).mockRejectedValue(new TypeError('offline'));
      render(
        <StudyAccountContext.Provider value={account}>
          <LearningBoredReviewPanel
            client={client}
            documentId='document-fictional'
            onClose={vi.fn()}
          />
        </StudyAccountContext.Provider>,
      );
      const retry = await screen.findByRole('button', { name: 'Retry grade' });
      const remove = () =>
        clearDeletedStudyDocument(account, { id: 'another-book', readerBookId: null });
      if (timing === 'before the removal signal') {
        await outbox.clearDocument('another-book');
        fireEvent.click(retry);
      } else if (timing === 'during the retry') {
        let release!: () => void;
        const turn = new Promise<void>((resolve) => {
          release = resolve;
        });
        request.mockImplementationOnce((_key, operation) => turn.then(operation));
        fireEvent.click(retry);
        await act(async () => {
          expect(await remove()).toBe(true);
          release();
          await turn;
        });
      } else {
        await act(async () => {
          expect(
            await clearDeletedStudyDocument(account, { id: 'unrelated', readerBookId: null }),
          ).toBe(true);
        });
        expect(screen.getByRole('button', { name: 'Retry grade' })).toBe(retry);
        await act(async () => {
          expect(await remove()).toBe(true);
        });
      }
      await waitFor(() => expect(screen.queryByRole('button', { name: 'Retry grade' })).toBeNull());
      expect(await outbox.read()).toEqual({ status: 'empty' });
      expect(client.submitReviewGrade).toHaveBeenCalledTimes(1);
      expect(
        (screen.getByRole('button', { name: 'Begin review' }) as HTMLButtonElement).disabled,
      ).toBe(false);
    },
  );

  it('ignores a late failure of another document’s saved grade after that document is removed', async () => {
    const request = vi.fn(async (_key: string, operation: () => unknown) => operation());
    vi.stubGlobal('navigator', { locks: { request } });
    const isCurrent = () => true;
    const storage = createStudyStorage('current', isCurrent);
    const account = { revision: 1, storage, isCurrent };
    reserveOtherBookGrade(storage);
    const client = createClient([dueItem('recall-one', 'Which fictional component moves?')]);
    let reject!: () => void;
    vi.mocked(client.submitReviewGrade).mockImplementationOnce(
      () =>
        new Promise((_resolve, fail) => {
          reject = () => fail(new TypeError('offline'));
        }),
    );
    render(
      <StudyAccountContext.Provider value={account}>
        <LearningBoredReviewPanel
          client={client}
          documentId='document-fictional'
          onClose={vi.fn()}
        />
      </StudyAccountContext.Provider>,
    );
    await waitFor(() => expect(client.submitReviewGrade).toHaveBeenCalledOnce());
    await act(async () => {
      expect(
        await clearDeletedStudyDocument(account, { id: 'another-book', readerBookId: null }),
      ).toBe(true);
      reject();
    });
    await beginReview();
    expect(screen.queryByRole('button', { name: 'Retry grade' })).toBeNull();
    expect(screen.getByText('Which fictional component moves?')).toBeTruthy();
  });

  it.each(['confirmed', 'rejected'])(
    'keeps the unsent answer and progress when another tab’s grade is %s',
    async (outcome) => {
      const item = dueItem('recall-one', 'Which fictional component moves?');
      const client = createClient([item]);
      if (outcome === 'rejected') {
        vi.mocked(client.submitReviewGrade).mockRejectedValueOnce(
          Object.assign(new Error('Removed'), { status: 404, code: 'not_found' }),
        );
      }
      render(
        <LearningBoredReviewPanel
          client={client}
          documentId='document-fictional'
          onClose={vi.fn()}
        />,
      );
      await beginReview();
      fireEvent.click(screen.getByText('The inner fictional rotor.'));
      fireEvent.keyDown(window, { key: ' ', code: 'Space' });
      await screen.findByText('The inner fictional rotor moves.');
      await waitForGradesReady();
      const previous = reserveOtherBookGrade();
      fireEvent.keyDown(window, { key: '3', code: 'Digit3' });
      const retry = await screen.findByRole('button', { name: 'Retry grade' });
      expect(screen.getByText(/This grade was not sent.*previous grade/)).toBeTruthy();
      expect(client.submitReviewGrade).not.toHaveBeenCalled();
      // Flush the recovered request and the keyboard listener for the visible answer.
      await act(async () => {
        fireEvent.click(retry);
      });
      await waitForGradesReady();
      expect(client.submitReviewGrade).toHaveBeenCalledExactlyOnceWith({
        ...previous,
        delivery: 'recovered',
      });
      expect(screen.getByText('Question 1 of 1')).toBeTruthy();
      expect(screen.getByText('The inner fictional rotor moves.')).toBeTruthy();
      expect(
        screen.getByText(
          outcome === 'confirmed'
            ? /previous grade was confirmed.*Grade this question/
            : /previous grade could not be applied.*Grade this question/,
        ),
      ).toBeTruthy();
      expect(screen.queryByText(/Easy recorded/)).toBeNull();
      fireEvent.keyDown(window, { key: '3', code: 'Digit3' });
      expect(await screen.findByText('1 reviewed. 0 remain.')).toBeTruthy();
      expect(client.submitReviewGrade).toHaveBeenLastCalledWith(
        expect.objectContaining({
          recallItemId: item.recallItem.id,
          answeredOptionId: 'choice-2',
          delivery: 'interactive',
        }),
      );
    },
  );

  it('keeps continuation blocked until the conflicting grade at the page boundary is resolved', async () => {
    const item = dueItem('recall-one', 'Which fictional component moves?');
    const client = createClient([item]);
    const page = reviewQueue([item]);
    page.queue.newAvailable = 21;
    vi.mocked(client.getNextReviewItems).mockResolvedValueOnce(page);
    vi.mocked(client.submitReviewGrade).mockImplementationOnce(async (input) => {
      localStorage.clear();
      reserveOtherBookGrade();
      return createClient([]).submitReviewGrade(input);
    });
    render(<LearningBoredReviewPanel client={client} onClose={vi.fn()} />);
    await beginReview();
    fireEvent.keyDown(window, { key: ' ', code: 'Space' });
    await screen.findByText('The inner fictional rotor moves.');
    await waitForGradesReady();
    fireEvent.keyDown(window, { key: '3', code: 'Digit3' });
    const retry = await screen.findByRole('button', { name: 'Retry grade' });
    const next = screen.getByRole('button', { name: 'Continue review — 20 remaining' });
    fireEvent.click(next);
    expect(client.getNextReviewItems).toHaveBeenCalledTimes(1);
    expect((next as HTMLButtonElement).disabled).toBe(true);
    expect(screen.getByRole('button', { name: 'Retry grade' })).toBe(retry);
    fireEvent.click(retry);
    await waitFor(() => expect(client.getNextReviewItems).toHaveBeenCalledTimes(2));
    expect(screen.queryByRole('button', { name: 'Retry grade' })).toBeNull();
    expect(screen.getByText('Which fictional component moves?')).toBeTruthy();
  });

  it('counts this session’s confirmed grade even if the outbox changes before cleanup', async () => {
    const item = dueItem('recall-one', 'Which fictional component moves?');
    const client = createClient([item]);
    vi.mocked(client.submitReviewGrade).mockImplementationOnce(async (input) => {
      localStorage.clear();
      reserveOtherBookGrade();
      return createClient([]).submitReviewGrade(input);
    });
    vi.mocked(client.getNextReviewItems)
      .mockResolvedValueOnce(reviewQueue([item]))
      .mockResolvedValueOnce(reviewQueue([]));
    render(
      <LearningBoredReviewPanel
        client={client}
        documentId='document-fictional'
        onClose={vi.fn()}
      />,
    );
    await beginReview();
    fireEvent.keyDown(window, { key: ' ', code: 'Space' });
    await screen.findByText('The inner fictional rotor moves.');
    await waitForGradesReady();
    fireEvent.keyDown(window, { key: '3', code: 'Digit3' });
    const retry = await screen.findByRole('button', { name: 'Retry grade' });
    expect(screen.queryByText('The inner fictional rotor moves.')).toBeNull();
    fireEvent.click(retry);
    await waitFor(() => expect(client.getNextReviewItems).toHaveBeenCalledTimes(2));
    expect(await screen.findByText('1 reviewed. 0 remain.')).toBeTruthy();
    expect(
      vi.mocked(client.submitReviewGrade).mock.calls.map(([request]) => request.delivery),
    ).toEqual(['interactive', 'recovered']);
  });

  it.each(['offline', 'rejected'] as const)(
    'keeps the %s grade recovery action across a failed queue load and reconnect',
    async (result) => {
      const previous = reserveOtherBookGrade();
      const item = dueItem('recall-one', 'Which fictional component moves?');
      const client = createClient([item]);
      vi.mocked(client.submitReviewGrade).mockRejectedValueOnce(
        result === 'offline'
          ? new Error('Offline')
          : Object.assign(new Error('Stale'), { status: 400, code: 'invalid_request' }),
      );
      vi.mocked(client.getNextReviewItems).mockRejectedValueOnce(new Error('Offline'));
      render(<LearningBoredReviewPanel client={client} onClose={vi.fn()} />);

      const reconnect = await screen.findByRole('button', { name: 'Try again' });
      const retry = result === 'offline';
      const action = { name: retry ? 'Retry grade' : 'Reload review' };
      expect(screen.getByRole('button', action)).toBeTruthy();
      fireEvent.click(reconnect);
      const blocked = await screen.findByRole('button', {
        name: 'Confirm the pending grade first',
      });
      expect((blocked as HTMLButtonElement).disabled).toBe(true);
      expect(client.submitReviewGrade).toHaveBeenCalledTimes(1);
      expect(localStorage).toHaveLength(retry ? 1 : 0);
      fireEvent.click(screen.getByRole('button', action));

      await beginReview();
      expect(screen.getByText('Question 1 of 1')).toBeTruthy();
      expect(client.submitReviewGrade).toHaveBeenCalledTimes(retry ? 2 : 1);
      for (const [request] of vi.mocked(client.submitReviewGrade).mock.calls) {
        expect(request).toEqual({ ...previous, delivery: 'recovered' });
      }
      expect(globalThis.crypto.randomUUID).not.toHaveBeenCalled();
      expect(localStorage).toHaveLength(0);
    },
  );

  it('retires a confirmed retry even when the new queue fails to load', async () => {
    const first = dueItem('recall-one', 'Which fictional component moves?');
    const second = dueItem('recall-two', 'What remains stationary?', 'short_answer');
    const client = createClient([second]);
    vi.mocked(client.submitReviewGrade).mockRejectedValueOnce(new Error('Lost receipt'));
    vi.mocked(client.getNextReviewItems)
      .mockResolvedValueOnce(reviewQueue([first, second]))
      .mockRejectedValueOnce(new Error('Offline'));
    render(<LearningBoredReviewPanel client={client} onClose={vi.fn()} />);
    await beginReview();
    fireEvent.keyDown(window, { key: ' ', code: 'Space' });
    await screen.findByText('The inner fictional rotor moves.');
    await waitForGradesReady();
    fireEvent.keyDown(window, { key: '3', code: 'Digit3' });
    fireEvent.click(await screen.findByRole('button', { name: 'Retry grade' }));

    await screen.findByText('Your review queue could not be loaded. Please try again.');
    expect(screen.queryByText(first.recallItem.stem)).toBeNull();
    expect(localStorage).toHaveLength(0);
    fireEvent.keyDown(window, { key: ' ', code: 'Space' });
    expect(client.revealReviewItem).toHaveBeenCalledTimes(1);
    fireEvent.click(screen.getByRole('button', { name: 'Try again' }));
    expect(await screen.findByText(second.recallItem.stem)).toBeTruthy();
    expect(screen.getByText('Question 2 of 2')).toBeTruthy();
    expect(client.submitReviewGrade).toHaveBeenCalledTimes(2);
    expect(globalThis.crypto.randomUUID).toHaveBeenCalledTimes(1);
  });

  it('can confirm a saved grade directly while the initial queue is unavailable', async () => {
    const previous = reserveOtherBookGrade();
    const client = createClient([]);
    vi.mocked(client.submitReviewGrade).mockRejectedValueOnce(new Error('Offline'));
    vi.mocked(client.getNextReviewItems).mockRejectedValueOnce(new Error('Offline'));
    render(<LearningBoredReviewPanel client={client} onClose={vi.fn()} />);
    const reconnect = await screen.findByRole('button', { name: 'Try again' });
    fireEvent.click(screen.getByRole('button', { name: 'Retry grade' }));
    expect((reconnect as HTMLButtonElement).disabled).toBe(true);
    await waitFor(() => expect(client.getNextReviewItems).toHaveBeenCalledTimes(2));
    expect(client.submitReviewGrade).toHaveBeenLastCalledWith({
      ...previous,
      delivery: 'recovered',
    });
    expect(localStorage).toHaveLength(0);
    expect(screen.queryByRole('button', { name: 'Retry grade' })).toBeNull();
  });

  it('excludes a previous grade from session progress when reopening requires a retry', async () => {
    const previous = reserveOtherBookGrade();
    const item = dueItem('recall-one', 'Which fictional component moves?');
    const client = createClient([item]);
    vi.mocked(client.submitReviewGrade).mockRejectedValueOnce(new Error('Offline'));
    render(
      <LearningBoredReviewPanel
        client={client}
        documentId='document-fictional'
        onClose={vi.fn()}
      />,
    );
    fireEvent.click(await screen.findByRole('button', { name: 'Retry grade' }));
    await waitFor(() => expect(client.getNextReviewItems).toHaveBeenCalledTimes(2));
    expect(client.submitReviewGrade).toHaveBeenLastCalledWith({
      ...previous,
      delivery: 'recovered',
    });
    await beginReview();
    expect(screen.getByText('Question 1 of 1')).toBeTruthy();
  });

  it('keeps a second tab’s pending grade when a previous recovery is rejected', async () => {
    const item = dueItem('recall-one', 'Which fictional component moves?');
    const grade = (clientRequestId: string) =>
      createLearningBoredReviewGradeOutboxEntry(item, undefined, {
        clientRequestId,
        recallItemId: item.recallItem.id,
        reviewOccurrence: { state: 'new', dueAt: null, reps: 0, lapses: 0 },
        grade: 'good',
        elapsedMs: 420,
      });
    const second = grade('another-tab');
    const outboxStore: LearningBoredReviewOutboxStore = {
      read: () => ({ status: 'available', entry: grade(REQUEST_ID) }),
      clear: vi.fn<LearningBoredReviewOutboxStore['clear']>(() => ({
        status: 'conflict',
        entry: second,
      })),
      write: () => ({ status: 'stored' }),
    };
    const submitReviewGrade = vi
      .fn<LearningBoredClient['submitReviewGrade']>()
      .mockRejectedValueOnce(
        Object.assign(new Error('Removed'), { status: 404, code: 'not_found' }),
      )
      .mockRejectedValueOnce(new Error('Offline'));
    const client = createClient([item], { submitReviewGrade });
    render(
      <LearningBoredReviewPanel client={client} onClose={vi.fn()} outboxStore={outboxStore} />,
    );
    fireEvent.click(await screen.findByRole('button', { name: 'Retry grade' }));
    await waitFor(() =>
      expect(submitReviewGrade).toHaveBeenLastCalledWith({
        ...second.request,
        delivery: 'recovered',
      }),
    );
    expect(outboxStore.clear).toHaveBeenCalledExactlyOnceWith(REQUEST_ID);
  });

  it.each([
    [401, 'unauthorized'],
    [403, 'http_error'],
    [404, 'http_error'],
  ] as const)('keeps the original grade through %s on submit and reopen', async (status, code) => {
    const item = dueItem('recall-one', 'Which fictional component moves?');
    const error = Object.assign(new Error('Unavailable'), { status, code });
    const submitReviewGrade = vi
      .fn<LearningBoredClient['submitReviewGrade']>()
      .mockRejectedValueOnce(error)
      .mockRejectedValueOnce(error)
      .mockImplementationOnce(async (input) => createClient([]).submitReviewGrade(input));
    const client = createClient([item], { submitReviewGrade });
    const panel = <LearningBoredReviewPanel client={client} onClose={vi.fn()} />;
    const view = render(panel);
    await beginReview();
    fireEvent.keyDown(window, { key: ' ', code: 'Space' });
    await screen.findByText('The inner fictional rotor moves.');
    await waitForGradesReady();
    fireEvent.keyDown(window, { key: '3', code: 'Digit3' });
    await screen.findByRole('button', { name: 'Retry grade' });
    const original = submitReviewGrade.mock.calls[0]![0];
    expect(original.delivery).toBe('interactive');
    expect(localStorage).toHaveLength(1);
    view.unmount();
    render(panel);
    const retry = await screen.findByRole('button', { name: 'Retry grade' });
    expect(localStorage).toHaveLength(1);
    fireEvent.click(retry);
    await waitFor(() => expect(localStorage).toHaveLength(0));
    const recovered = { ...original, delivery: 'recovered' };
    expect(submitReviewGrade.mock.calls.map(([request]) => request)).toEqual([
      original,
      recovered,
      recovered,
    ]);
  });

  it.each(['reveal', 'grade'])(
    'retires the entire visible question when %s confirms it was removed',
    async (operation) => {
      const item = dueItem('recall-one', 'Which fictional component moves?');
      const fresh = dueItem('recall-two', 'A different question?');
      const client = createClient([fresh]);
      vi.mocked(client.getNextReviewItems).mockResolvedValueOnce(reviewQueue([item]));
      const removed = { status: 404, code: 'not_found' };
      if (operation === 'reveal') vi.mocked(client.revealReviewItem).mockRejectedValueOnce(removed);
      else vi.mocked(client.submitReviewGrade).mockRejectedValueOnce(removed);
      render(<LearningBoredReviewPanel client={client} onClose={vi.fn()} />);
      await beginReview();
      fireEvent.click(screen.getByText('The inner fictional rotor.'));
      fireEvent.keyDown(window, { key: ' ', code: 'Space' });
      if (operation === 'grade') {
        await screen.findByText(revealedAnswer().anchor.sourceText);
        await waitForGradesReady();
        fireEvent.keyDown(window, { key: '3', code: 'Digit3' });
      }

      const reload = await screen.findByRole('button', { name: 'Reload review' });
      expect(screen.queryByText(item.recallItem.stem)).toBeNull();
      expect(screen.queryByText(/The inner fictional rotor/)).toBeNull();
      expect(screen.queryByText(revealedAnswer().anchor.sourceText)).toBeNull();
      expect(screen.queryByRole('button', { name: 'Bad choice' })).toBeNull();
      expect(screen.queryByRole('button', { name: /Good, next review/ })).toBeNull();
      expect(screen.queryByRole('button', { name: /Retry grade|Reveal answer/ })).toBeNull();
      expect(localStorage).toHaveLength(0);
      fireEvent.keyDown(window, { key: ' ', code: 'Space' });
      fireEvent.keyDown(window, { key: '4', code: 'Digit4' });
      expect(client.revealReviewItem).toHaveBeenCalledTimes(1);
      expect(client.submitReviewGrade).toHaveBeenCalledTimes(operation === 'grade' ? 1 : 0);
      fireEvent.click(reload);
      await beginReview();
      expect(screen.getByText(fresh.recallItem.stem)).toBeTruthy();
      expect(screen.queryByText(/your choice/)).toBeNull();
      expect(client.getNextReviewItems).toHaveBeenCalledTimes(2);
    },
  );

  it('hides a removed private question even while the grade lock prevents cleanup', async () => {
    const isCurrent = () => true;
    const storage = createStudyStorage('current', isCurrent);
    const account = { revision: 1, storage, isCurrent };
    const request = vi.fn(async (_key: string, operation: () => unknown) => operation());
    vi.stubGlobal('navigator', { locks: { request } });
    const item = dueItem('recall-one', 'Which fictional component moves?');
    const client = createClient([item]);
    vi.mocked(client.submitReviewGrade).mockImplementationOnce(async () => {
      request.mockRejectedValueOnce(new Error('Lock unavailable'));
      throw Object.assign(new Error('Removed'), { status: 404, code: 'not_found' });
    });
    render(
      <StudyAccountContext.Provider value={account}>
        <LearningBoredReviewPanel client={client} onClose={vi.fn()} />
      </StudyAccountContext.Provider>,
    );
    await beginReview();
    fireEvent.keyDown(window, { key: ' ', code: 'Space' });
    await screen.findByText(revealedAnswer().anchor.sourceText);
    await waitForGradesReady();
    fireEvent.keyDown(window, { key: '3', code: 'Digit3' });
    const reload = await screen.findByRole('button', { name: 'Reload review' });
    await waitFor(() => expect((reload as HTMLButtonElement).disabled).toBe(false));
    expect(screen.queryByText(item.recallItem.stem)).toBeNull();
    expect(screen.queryByText(revealedAnswer().anchor.sourceText)).toBeNull();
    expect((await createAccountGradeOutbox(storage).read()).status).toBe('available');
    fireEvent.click(reload);
    // A cached copy of the removed item cannot be restored by a queue refresh.
    await screen.findByText('No validated questions are due');
    expect((await createAccountGradeOutbox(storage).read()).status).toBe('empty');
    expect(client.submitReviewGrade).toHaveBeenCalledTimes(1);
    expect(screen.queryByText(item.recallItem.stem)).toBeNull();
  });

  it('permits a reveal retry after a generic proxy 404', async () => {
    const item = dueItem('recall-one', 'Which fictional component moves?');
    const client = createClient([item]);
    vi.mocked(client.revealReviewItem).mockRejectedValueOnce({ status: 404, code: 'http_error' });
    render(<LearningBoredReviewPanel client={client} onClose={vi.fn()} />);
    await beginReview();
    fireEvent.keyDown(window, { key: ' ', code: 'Space' });
    await screen.findByText(/answer could not be revealed/);
    expect(screen.getByText(item.recallItem.stem)).toBeTruthy();
    fireEvent.keyDown(window, { key: ' ', code: 'Space' });
    expect(await screen.findByText(revealedAnswer().anchor.sourceText)).toBeTruthy();
  });

  it('reloads the queue instead of retrying a stale grade rejection forever', async () => {
    const item = dueItem('recall-one', 'Which fictional component moves?');
    const definitiveError = Object.assign(new Error('The item has advanced.'), {
      status: 400,
      code: 'invalid_request',
    });
    const submitReviewGrade = vi
      .fn<LearningBoredClient['submitReviewGrade']>()
      .mockRejectedValue(definitiveError);
    const client = createClient([item], { submitReviewGrade });
    render(<LearningBoredReviewPanel client={client} onClose={vi.fn()} />);

    await beginReview();
    fireEvent.keyDown(window, { key: ' ', code: 'Space' });
    await screen.findByText('The inner fictional rotor moves.');
    await waitForGradesReady();
    fireEvent.keyDown(window, { key: '3', code: 'Digit3' });

    const reload = await screen.findByRole('button', { name: 'Reload review' });
    expect(
      screen.getByTestId('learningbored-review-panel').getAttribute('data-lb-review-state'),
    ).toBe('rejection-recovery');
    expect(screen.queryByRole('button', { name: 'Retry grade' })).toBeNull();
    expect(submitReviewGrade).toHaveBeenCalledTimes(1);
    expect(
      (screen.getByRole('button', { name: 'Good, next review 2 days' }) as HTMLButtonElement)
        .disabled,
    ).toBe(true);
    expect((screen.getByRole('button', { name: 'Bad choice' }) as HTMLButtonElement).disabled).toBe(
      true,
    );
    fireEvent.keyDown(window, { key: '4', code: 'Digit4' });
    expect(submitReviewGrade).toHaveBeenCalledTimes(1);
    fireEvent.click(reload);

    await waitFor(() => expect(client.getNextReviewItems).toHaveBeenCalledTimes(2));
    expect(await screen.findByRole('button', { name: 'Begin review' })).toBeTruthy();
    expect(submitReviewGrade).toHaveBeenCalledTimes(1);
  });

  it('locks duplicate grade shortcuts while the request is active', async () => {
    let releaseGrade: () => void = () => undefined;
    const gradeGate = new Promise<void>((resolve) => {
      releaseGrade = resolve;
    });
    const fallbackClient = createClient([]);
    const submitReviewGrade = vi.fn<LearningBoredClient['submitReviewGrade']>(async (input) => {
      await gradeGate;
      return fallbackClient.submitReviewGrade(input);
    });
    const client = createClient([dueItem('recall-one', 'Which fictional component moves?')], {
      submitReviewGrade,
    });
    render(<LearningBoredReviewPanel client={client} onClose={vi.fn()} />);

    await beginReview();
    fireEvent.keyDown(window, { key: ' ', code: 'Space' });
    await screen.findByText('The inner fictional rotor moves.');
    await waitForGradesReady();
    fireEvent.keyDown(window, { key: '3', code: 'Digit3' });
    fireEvent.keyDown(window, { key: '3', code: 'Digit3' });

    expect(submitReviewGrade).toHaveBeenCalledTimes(1);
    releaseGrade();
    expect(await screen.findByRole('heading', { name: 'Review complete' })).toBeTruthy();
  });

  it('suppresses a reported item in one action and removes it from the session immediately', async () => {
    const first = dueItem('recall-one', 'Which fictional component moves?');
    const second = dueItem('recall-two', 'What remains stationary?', 'short_answer');
    const submitFeedback = vi.fn<LearningBoredClient['submitFeedback']>(async () => undefined);
    const client = createClient([first, second], { submitFeedback });
    render(<LearningBoredReviewPanel client={client} onClose={vi.fn()} />);

    await beginReview();
    fireEvent.click(screen.getByRole('button', { name: 'Bad choice' }));

    expect(screen.queryByText('Which fictional component moves?')).toBeNull();
    expect(screen.getByText('What remains stationary?')).toBeTruthy();
    await waitFor(() =>
      expect(submitFeedback).toHaveBeenCalledWith({
        recallItemId: 'recall-one',
        category: 'bad_distractor',
        suppressItem: true,
      }),
    );
    expect(client.revealReviewItem).not.toHaveBeenCalled();
  });

  it('excludes disputed questions on continuation even when the reports never reached the API', async () => {
    const page = Array.from({ length: 20 }, (_, i) =>
      dueItem(`disputed-${i}`, `Disputed question ${i}?`, 'short_answer'),
    );
    const next = dueItem('next', 'Which component is fixed?', 'short_answer');
    const all = [...page, next];
    const client = createClient(all, {
      getNextReviewItems: vi.fn(async ({ limit = 20 } = {}) => ({
        ...reviewQueue(all),
        items: all.slice(0, limit),
      })),
      submitFeedback: vi.fn().mockRejectedValue(new Error('Offline')),
    });
    render(<LearningBoredReviewPanel client={client} onClose={vi.fn()} />);
    await beginReview();
    for (const disputed of page) {
      expect(screen.getByText(disputed.recallItem.stem)).toBeTruthy();
      fireEvent.click(screen.getByRole('button', { name: 'Ambiguous' }));
      await screen.findByText(/could not confirm suppression/);
    }
    fireEvent.click(screen.getByRole('button', { name: 'Continue review — 1 remaining' }));
    await screen.findByText(next.recallItem.stem);
    expect(screen.queryByText(/Disputed question/)).toBeNull();
    expect(screen.getByText('Question 21 of 21')).toBeTruthy();
    fireEvent.keyDown(window, { key: ' ', code: 'Space' });
    await waitForGradesReady();
    fireEvent.keyDown(window, { key: '3', code: 'Digit3' });
    expect(await screen.findByText('1 reviewed, 20 removed. 0 remain.')).toBeTruthy();
    expect(client.submitReviewGrade).toHaveBeenCalledExactlyOnceWith(
      expect.objectContaining({ recallItemId: 'next' }),
    );
    expect(client.getNextReviewItems).toHaveBeenCalledTimes(2);
  }, 15_000);

  it('announces completion when the final question is suppressed', async () => {
    const item = dueItem('recall-one', 'Which fictional component moves?');
    const client = createClient([item]);
    render(<LearningBoredReviewPanel client={client} onClose={vi.fn()} />);

    await beginReview();
    fireEvent.click(screen.getByRole('button', { name: 'Ambiguous' }));

    expect(await screen.findByRole('heading', { name: 'Review complete' })).toBeTruthy();
    expect(screen.getByTestId('learningbored-review-status').textContent).toBe(
      'Question removed. Review complete.',
    );
  });

  it('locks answer choices while a deliberate reveal request is in flight', async () => {
    const item = dueItem('recall-one', 'Which fictional component moves?');
    let resolveReveal!: (value: {
      recallItemId: string;
      answer: LearningBoredReviewAnswer;
    }) => void;
    const revealRequest = new Promise<{
      recallItemId: string;
      answer: LearningBoredReviewAnswer;
    }>((resolve) => {
      resolveReveal = resolve;
    });
    const client = createClient([item], {
      revealReviewItem: vi.fn(() => revealRequest),
    });
    render(<LearningBoredReviewPanel client={client} onClose={vi.fn()} />);

    await beginReview();
    const firstChoice = screen.getByLabelText('The outer fictional ring.') as HTMLInputElement;
    const secondChoice = screen.getByLabelText('The inner fictional rotor.') as HTMLInputElement;
    fireEvent.click(firstChoice);
    fireEvent.click(screen.getByRole('button', { name: /Reveal answer/u }));

    const choices = firstChoice.closest('fieldset') as HTMLFieldSetElement;
    await waitFor(() => expect(choices.disabled).toBe(true));
    expect(
      screen.getByTestId('learningbored-review-panel').getAttribute('data-lb-review-state'),
    ).toBe('reveal-request');
    expect(firstChoice.checked).toBe(true);
    expect(secondChoice.checked).toBe(false);

    resolveReveal({ recallItemId: item.recallItem.id, answer: revealedAnswer() });
    expect(await screen.findByText('The inner fictional rotor moves.')).toBeTruthy();
  });

  it('continues a review larger than one twenty-item page and reports truthful totals', async () => {
    let requestSequence = 0;
    vi.mocked(globalThis.crypto.randomUUID).mockImplementation(() => {
      requestSequence += 1;
      return `00000000-0000-4000-8000-${String(requestSequence).padStart(12, '0')}`;
    });
    const firstPage = Array.from({ length: 20 }, (_, index) =>
      dueItem(`recall-${index + 1}`, `Fictional question ${index + 1}?`, 'short_answer'),
    );
    const finalItem = dueItem('recall-21', 'Fictional question 21?', 'short_answer');
    const queueSummary = (newAvailable: number) => ({
      dueNow: 0,
      dueToday: 0,
      newAvailable,
      reviewedToday: 4,
      dailyTarget: 12,
    });
    const getNextReviewItems = vi
      .fn<LearningBoredClient['getNextReviewItems']>()
      .mockResolvedValueOnce({ items: firstPage, queue: queueSummary(21) })
      .mockResolvedValueOnce({ items: [finalItem], queue: queueSummary(1) });
    const client = createClient(firstPage, { getNextReviewItems });
    render(<LearningBoredReviewPanel client={client} onClose={vi.fn()} />);

    expect(await screen.findByText('21 questions are due now.')).toBeTruthy();
    await beginReview();
    for (let index = 0; index < firstPage.length; index += 1) {
      expect(screen.getByText(`Fictional question ${index + 1}?`)).toBeTruthy();
      fireEvent.click(screen.getByRole('button', { name: /^Reveal answer/u }));
      await screen.findByText('The inner fictional rotor moves.');
      await waitForGradesReady();
      fireEvent.click(screen.getByRole('button', { name: 'Good, next review 2 days' }));
      if (index + 1 < firstPage.length) {
        await screen.findByText(`Fictional question ${index + 2}?`);
      }
    }

    expect(
      await screen.findByRole('heading', { name: 'More questions are available' }),
    ).toBeTruthy();
    expect(
      screen.getByTestId('learningbored-review-panel').getAttribute('data-lb-review-state'),
    ).toBe('continuation');
    expect(screen.getByText('20 reviewed. 1 remain.')).toBeTruthy();
    expect(getNextReviewItems).toHaveBeenCalledTimes(1);
    fireEvent.click(screen.getByRole('button', { name: 'Continue review — 1 remaining' }));

    expect(await screen.findByText('Fictional question 21?')).toBeTruthy();
    expect(getNextReviewItems).toHaveBeenCalledTimes(2);
    fireEvent.click(screen.getByRole('button', { name: /^Reveal answer/u }));
    await screen.findByText('The inner fictional rotor moves.');
    await waitForGradesReady();
    fireEvent.click(screen.getByRole('button', { name: 'Good, next review 2 days' }));

    expect(await screen.findByRole('heading', { name: 'Review complete' })).toBeTruthy();
    expect(screen.getByText('21 reviewed. 0 remain.')).toBeTruthy();
    expect(client.submitReviewGrade).toHaveBeenCalledTimes(21);
    expect(
      new Set(
        vi.mocked(client.submitReviewGrade).mock.calls.map(([input]) => input.clientRequestId),
      ).size,
    ).toBe(21);
  }, 15_000);

  it('stops after an empty continuation even when raw queue counts remain nonzero', async () => {
    const item = dueItem('recall-one', 'Which fictional component moves?');
    const summary = (newAvailable: number) => ({
      dueNow: 0,
      dueToday: 0,
      newAvailable,
      reviewedToday: 4,
      dailyTarget: 12,
    });
    const getNextReviewItems = vi
      .fn<LearningBoredClient['getNextReviewItems']>()
      .mockResolvedValueOnce({ items: [item], queue: summary(2) })
      .mockResolvedValueOnce({ items: [], queue: summary(1) });
    const client = createClient([item], { getNextReviewItems });
    render(<LearningBoredReviewPanel client={client} onClose={vi.fn()} />);

    await beginReview();
    fireEvent.keyDown(window, { key: ' ', code: 'Space' });
    await screen.findByText('The inner fictional rotor moves.');
    await waitForGradesReady();
    fireEvent.keyDown(window, { key: '3', code: 'Digit3' });

    fireEvent.click(await screen.findByRole('button', { name: 'Continue review — 1 remaining' }));
    expect(
      await screen.findByText(
        '1 reviewed. No more validated questions are available from the remaining queue right now.',
      ),
    ).toBeTruthy();
    expect(
      screen.getByTestId('learningbored-review-panel').getAttribute('data-lb-review-state'),
    ).toBe('empty');
    await waitFor(() => expect(getNextReviewItems).toHaveBeenCalledTimes(2));
    expect(screen.queryByRole('button', { name: /Continue review/u })).toBeNull();
  });
});
