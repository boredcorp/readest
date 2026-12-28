import { webcrypto } from 'node:crypto';
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';

import type {
  LearningBoredClient,
  LearningBoredCredits,
} from '@/integrations/learningbored/client';
import { LearningBoredClientProvider } from '@/integrations/learningbored/LearningBoredClientContext';
import { StudyAccountContext } from '@/integrations/learningbored/study-storage';
import { getLearningBoredReaderSessionStorageKey } from '@/integrations/learningbored/session';
import { clearDeletedStudyDocument } from '@/integrations/learningbored/study-document-removal';
import { LEARNINGBORED_PREVIEW_REVIEW_ITEM } from '@/integrations/learningbored/preview/review-fixtures';
import LearningBoredAccountPresentation, {
  type LearningBoredAccountPresentationProps,
} from '@/integrations/learningbored/presentation/LearningBoredAccountPresentation';
import LearningBoredRuntimePresentationProviders from '@/integrations/learningbored/presentation/LearningBoredRuntimePresentationProviders';
import SelectedRoutePresentation from '@/integrations/learningbored/presentation/SelectedRoutePresentation';
import {
  createLearningBoredSdkClient,
  type LearningBoredSdkPort,
} from '@/integrations/learningbored/sdk-client';
import { useThemeStore } from '@/store/themeStore';

vi.mock('@/app/user/components/Header', () => ({
  default: ({ onGoBack }: { onGoBack: () => void }) => (
    <button type='button' onClick={onGoBack}>
      Go Back
    </button>
  ),
}));

vi.mock('@/hooks/useTranslation', () => ({
  useTranslation: () => (value: string) => value,
}));

const CREDITS: LearningBoredCredits = {
  availableChalk: 12,
  reservedChalk: 1,
  lifetimeGranted: 20,
  lifetimeSpent: 7,
  recent: [
    {
      eventType: 'chalk_committed',
      chalkDelta: -1,
      createdAt: '2026-08-06T08:30:00.000Z',
    },
    {
      eventType: 'chalk_released',
      chalkDelta: 0,
      createdAt: '2026-08-05T10:00:00.000Z',
    },
  ],
};

const presentationProps: LearningBoredAccountPresentationProps = {
  status: 'ready',
  userFullName: 'Avery North',
  userEmail: 'avery@example.test',
  onBack: vi.fn(),
  onToggleStorage: vi.fn(),
  onResetPassword: vi.fn(),
  onUpdateEmail: vi.fn(),
  onSignOut: vi.fn(),
};

function clientWithCredits(getCredits: LearningBoredClient['getCredits']): LearningBoredClient {
  return { getCredits } as unknown as LearningBoredClient;
}

function renderAccount(
  getCredits: LearningBoredClient['getCredits'],
  props: Partial<LearningBoredAccountPresentationProps> = {},
) {
  return render(
    <LearningBoredRuntimePresentationProviders>
      <LearningBoredClientProvider value={clientWithCredits(getCredits)}>
        <LearningBoredAccountPresentation {...presentationProps} {...props} />
      </LearningBoredClientProvider>
    </LearningBoredRuntimePresentationProviders>,
  );
}

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
  useThemeStore.setState({ isDarkMode: false });
});

function studyAccount(availableChalk = CREDITS.availableChalk) {
  vi.stubGlobal('crypto', webcrypto);
  vi.stubGlobal('navigator', {
    locks: { request: async (_name: string, operation: () => unknown) => operation() },
  });
  vi.stubEnv('NEXT_PUBLIC_LEARNINGBORED_DEPLOYMENT_PROFILE', 'private_beta');
  const isCurrent = vi.fn(() => true);
  const account = {
    revision: 1,
    isCurrent,
    storage: {
      getItem: vi.fn<(key: string) => string | null>(() => null),
      setItem: vi.fn(),
      removeItem: vi.fn(),
      matchesKey: (scoped: string, key: string) => scoped === 'current:' + key,
    },
  };
  const document = {
    id: 'doc_one',
    title: 'The orchard',
    author: 'A. Example',
    format: 'epub',
    readerBookId: 'book_one',
    sourceType: 'upload',
    blueprintId: null,
    pageCount: null,
    boardCount: 2,
    recallItemCount: 6,
    dueCount: 1,
    lastOpenedAt: null,
    createdAt: '2026-12-01T10:00:00.000Z',
    updatedAt: '2026-12-01T10:00:00.000Z',
  };
  const other = { ...document, id: 'doc_two', readerBookId: 'book_two', boardCount: 4 };
  const documents = [document, other];
  const sourceSpan = { sourceStart: 0, sourceEnd: 10 };
  const links = ['Pollen', 'Fruit'].map((name, index) => ({
    conceptId: 'concept_' + index,
    name,
    score: null,
    tier: 'new',
    itemCount: 0,
    dueCount: 0,
    lastReviewedAt: null,
    dueItemIds: [],
    boardIds: index ? ['board_one', 'board_two'] : ['board_one'],
  }));
  const spec = {
    version: '3.0.0',
    kind: 'concept_map',
    title: 'The orchard cycle',
    titleSourceSpan: sourceSpan,
    nodes: links.map(({ conceptId, name }) => ({
      id: 'node_' + conceptId,
      kind: 'content',
      label: name,
      description: 'A step in the cycle.',
      conceptIds: [conceptId],
      undefinedConceptIds: [],
      figureStatus: 'not_requested',
      provenance: 'anchored',
      sourceSpan,
    })),
    edges: [],
    groups: [],
  };
  const saved = {
    id: 'board_one',
    generationId: 'generation_one',
    documentId: other.id,
    title: spec.title,
    kind: spec.kind,
    spec,
    specVersion: spec.version,
    compositionVersion: '2.0.0',
    outline: '# The orchard cycle',
    cachedSvg: null,
    rendererVersion: null,
    nodeCount: 2,
    edgeCount: 0,
    scaffoldNodeCount: 0,
    figureCount: 0,
    figureFailureCount: 0,
    showScaffold: true,
    figureFailureNodeIds: [],
    figures: [],
    recallPreview: [],
  };
  let answered = false;
  const transport = vi.fn(async (input: string | Request | URL, init?: RequestInit) => {
    if (init?.method === 'DELETE') return new Response(null, { status: 204 });
    const url = String(input);
    if (url.endsWith('/documents')) return Response.json({ documents });
    if (url.endsWith('/documents/doc_two')) return Response.json(other);
    if (url.endsWith('/documents/doc_two/mastery'))
      return Response.json({
        documentId: other.id,
        concepts: links,
        summary: { new: 2, learning: 0, retained: 0, lapsed: 0 },
        computedAt: document.createdAt,
        derivationVersion: '1.0.0',
      });
    if (url.endsWith('/boards/board_one?includeSource=true'))
      return Response.json({ ...saved, selectedText: 'Pollen now travels between flowers.' });
    if (url.endsWith('/boards/board_one')) return Response.json(saved);
    if (url.endsWith('/boards/board_one/comprehension')) {
      if (init?.method === 'POST') answered = true;
      return Response.json({
        boardId: saved.id,
        passageId: 'passage_one',
        status: answered ? 'answered' : 'unanswered',
        outcome: answered ? 'breakthrough' : null,
        feedbackId: answered ? 'clarity' : null,
        respondedAt: answered ? document.createdAt : null,
      });
    }
    if (url.endsWith('/feedback') && init?.method === 'POST') {
      return Response.json({
        id: 'correction',
        suppressedRecallItemId: null,
        createdAt: document.createdAt,
      });
    }
    if (url.endsWith('/me/credits')) return Response.json({ ...CREDITS, availableChalk });
    if (url.includes('/review/next?')) {
      const item = LEARNINGBORED_PREVIEW_REVIEW_ITEM;
      return Response.json({
        items: [
          {
            ...item,
            recallItem: {
              ...item.recallItem,
              documentId: other.id,
              options: item.recallItem.options?.map(({ text }, i) => ({
                id: 'choice-' + (i + 1),
                text,
              })),
            },
          },
        ],
        queue: { dueNow: 1, dueToday: 1, newAvailable: 0, reviewedToday: 0, dailyTarget: 10 },
      });
    }
    throw new Error('Unexpected request');
  });
  const client = createLearningBoredSdkClient({
    apiBaseUrl: 'https://api.example.test',
    transport,
  });
  const tree = (revision: number) => (
    <LearningBoredRuntimePresentationProviders>
      <StudyAccountContext.Provider value={{ ...account, revision }}>
        <LearningBoredClientProvider value={client}>
          <LearningBoredAccountPresentation {...presentationProps} />
        </LearningBoredClientProvider>
      </StudyAccountContext.Provider>
    </LearningBoredRuntimePresentationProviders>
  );
  const view = render(tree(1));
  const deletes = () => transport.mock.calls.filter(([, init]) => init?.method === 'DELETE');
  const open = async () => {
    fireEvent.click(screen.getByRole('button', { name: 'Manage study documents' }));
    const actions = await screen.findAllByRole('button', { name: /Review deletion/ });
    fireEvent.click(actions[1]!);
  };
  const confirm = () =>
    fireEvent.click(screen.getByRole('button', { name: 'Delete study document' }));
  return {
    open,
    confirm,
    client,
    deletes,
    isCurrent,
    saved,
    other,
    transport,
    storage: account.storage,
    switchUser: () => view.rerender(tree(2)),
  };
}

describe('Return to practice from Account', () => {
  async function practiceActions() {
    fireEvent.click(screen.getByRole('button', { name: 'Manage study documents' }));
    const buttons = await screen.findAllByRole('button', { name: /^Practise/ });
    // jsdom does not implement native modal transitions.
    const dialog = document.querySelector('dialog')!;
    dialog.showModal = () => {
      dialog.open = true;
    };
    dialog.close = () => {
      dialog.open = false;
      fireEvent(dialog, new Event('close'));
    };
    return buttons;
  }

  async function openPractice(button: HTMLElement) {
    fireEvent.click(button);
    // Let the real lazy module finish loading before timing the visible content.
    await act(() => vi.dynamicImportSettled());
    return screen.findByRole('button', { name: 'Begin review' });
  }

  async function viewSavedBoards() {
    await practiceActions();
    const buttons = screen.getAllByRole('button', { name: /^View Boards/ });
    fireEvent.click(buttons[1]!);
    await act(() => vi.dynamicImportSettled());
    return screen.findAllByRole('button', { name: /^Open Board/ });
  }

  it('checks original words and changes a saved layout at zero Chalk without a local capture', async () => {
    const account = studyAccount(0);
    fireEvent.click((await viewSavedBoards())[0]!);
    fireEvent.click(await screen.findByRole('button', { name: 'The orchard cycle' }));
    expect(screen.getByLabelText('From your passage').textContent).toBe('Pollen now');
    const shape = screen.getByRole('combobox', { name: 'Board shape' }) as HTMLSelectElement;
    expect(shape.disabled).toBe(false);
    fireEvent.change(shape, { target: { value: 'process_flow' } });
    await waitFor(() => {
      expect(shape.disabled).toBe(false);
      expect(shape.value).toBe('process_flow');
    });
    expect(
      account.transport.mock.calls.filter(([url]) => String(url).includes('/boards/board_one?')),
    ).toHaveLength(2);
    for (const [url, init] of account.transport.mock.calls) {
      expect(init?.method).toBe('GET');
      if (String(url).includes('/boards/board_one?'))
        expect(String(url)).toMatch(/board_one\?includeSource=true$/);
    }
    expect(screen.queryByText('Board it')).toBeNull();
    expect(JSON.stringify(localStorage)).not.toContain('Pollen now');
    account.switchUser();
    expect(screen.queryByText('The orchard cycle')).toBeNull();
    expect(screen.queryByLabelText('From your passage')).toBeNull();
  });

  async function draftSavedBoardReport() {
    const account = studyAccount(0);
    fireEvent.click((await viewSavedBoards())[0]!);
    fireEvent.click(await screen.findByRole('button', { name: 'Report' }));
    const draft = screen.getByLabelText('Details (optional)');
    fireEvent.change(draft, { target: { value: 'Please check the second step.' } });
    const shape = screen.getByRole('combobox', { name: 'Board shape' }) as HTMLSelectElement;
    return { account, draft, shape };
  }

  it('retains the saved Board and unsent feedback while retrying a transient reshape failure', async () => {
    const { account, draft, shape } = await draftSavedBoardReport();
    const original = shape.value;
    account.transport.mockRejectedValueOnce(new TypeError('offline'));
    fireEvent.change(shape, { target: { value: 'process_flow' } });
    await screen.findByRole('alert');
    expect(screen.getByText('The orchard cycle')).toBeTruthy();
    expect(screen.getByDisplayValue('Please check the second step.')).toBe(draft);
    expect(shape.value).toBe(original);
    fireEvent.click(screen.getByRole('button', { name: 'Try again' }));
    await waitFor(() => {
      expect(shape.disabled).toBe(false);
      expect(shape.value).toBe('process_flow');
    });
    for (const status of [503, 404]) {
      account.transport.mockResolvedValueOnce(new Response('Temporary proxy error', { status }));
      fireEvent.change(shape, { target: { value: original } });
      await screen.findByRole('alert');
      expect(shape.value).toBe('process_flow');
      expect(screen.getByDisplayValue('Please check the second step.')).toBe(draft);
    }
    fireEvent.change(shape, { target: { value: original } });
    await waitFor(() => expect(shape.disabled).toBe(false));
    expect(shape.value).toBe(original);
    expect(screen.queryByRole('alert')).toBeNull();
    expect(screen.getByDisplayValue('Please check the second step.')).toBe(draft);
    expect(account.transport.mock.calls.every(([, init]) => init?.method === 'GET')).toBe(true);
    account.switchUser();
    expect(screen.queryByDisplayValue('Please check the second step.')).toBeNull();
  });

  it.each([401, 403, 404, 'wrong document', 'wrong Board'] as const)(
    'clears the saved Board and feedback on a rejected reshape (%s)',
    async (failure) => {
      const { account, shape } = await draftSavedBoardReport();
      if (failure === 'wrong document') account.saved.documentId = 'doc_one';
      else if (failure === 'wrong Board') account.saved.id = 'another_board';
      else
        account.transport.mockResolvedValueOnce(
          Response.json({ error: 'not_found' }, { status: failure }),
        );
      fireEvent.change(shape, { target: { value: 'process_flow' } });
      await screen.findByRole('alert');
      expect(screen.queryByText('The orchard cycle')).toBeNull();
      expect(screen.queryByDisplayValue('Please check the second step.')).toBeNull();
    },
  );

  it.each(['open', 'reshape'])(
    'rechecks saved links after a deleted Board rejects %s without showing cached concepts',
    async (action) => {
      const account = studyAccount(0);
      const [open] = await viewSavedBoards();
      const missing = () => Response.json({ error: 'not_found' }, { status: 404 });
      if (action === 'open') {
        account.transport.mockResolvedValueOnce(missing());
        fireEvent.click(open!);
      } else {
        fireEvent.click(open!);
        await screen.findByRole('button', { name: 'Yes, I understand it' });
        account.transport.mockResolvedValueOnce(missing());
        fireEvent.change(screen.getByRole('combobox', { name: 'Board shape' }), {
          target: { value: 'process_flow' },
        });
      }
      await screen.findByRole('alert');
      account.transport.mockResolvedValueOnce(missing());
      fireEvent.click(screen.getByRole('button', { name: 'Back to Boards' }));
      expect(screen.queryAllByRole('button', { name: /^Open Board/ })).toHaveLength(0);
      await screen.findByRole('alert');
      expect(screen.queryByText(/Pollen|Fruit/)).toBeNull();
      expect(
        account.transport.mock.calls.filter(([url]) => String(url).endsWith('/mastery')),
      ).toHaveLength(2);
      fireEvent.click(screen.getByRole('button', { name: 'Try again' }));
      expect(await screen.findAllByRole('button', { name: /^Open Board/ })).toHaveLength(2);
    },
  );

  it.each(['clarity', 'correction', 'access'] as const)(
    'clears the saved Board and unsent draft when %s confirms loss of access',
    async (action) => {
      const { account } = await draftSavedBoardReport();
      const button = await screen.findByRole('button', {
        name: action === 'clarity' ? 'Yes, I understand it' : 'Send report',
      });
      const missing = () => Response.json({ error: 'not_found' }, { status: 404 });
      if (action === 'access') {
        account.transport.mockResolvedValueOnce(
          Response.json({ error: 'forbidden' }, { status: 403 }),
        );
      } else {
        account.transport.mockResolvedValueOnce(missing());
        if (action === 'correction') account.transport.mockResolvedValueOnce(missing());
      }
      fireEvent.click(button);
      await waitFor(() => expect(screen.queryByText('The orchard cycle')).toBeNull());
      expect(screen.queryByDisplayValue('Please check the second step.')).toBeNull();
    },
  );

  it('keeps the saved draft when a missing feedback target still has an available Board', async () => {
    const { account, draft } = await draftSavedBoardReport();
    await screen.findByRole('button', { name: 'Yes, I understand it' });
    account.transport.mockResolvedValueOnce(Response.json({ error: 'not_found' }, { status: 404 }));
    fireEvent.click(screen.getByRole('button', { name: 'Send report' }));
    await screen.findByText('Your feedback could not be sent. Please try again.');
    const last = account.transport.mock.calls.at(-1)!;
    expect(last[1]?.method).toBe('GET');
    expect(new URL(String(last[0])).pathname).toBe('/v1/boards/board_one');
    expect(screen.getByDisplayValue('Please check the second step.')).toBe(draft);
  });

  it('offers the same optional clarity and correction actions at zero Chalk without creating study material', async () => {
    const account = studyAccount(0);
    fireEvent.click((await viewSavedBoards())[0]!);
    const yes = await screen.findByRole('button', { name: 'Yes, I understand it' });
    const writes = () =>
      account.transport.mock.calls
        .filter(([, init]) => init?.method !== 'GET')
        .map(([url, init]) => [
          init?.method,
          new URL(String(url)).pathname,
          JSON.parse(String(init?.body)),
        ]);
    expect(writes()).toEqual([]);
    fireEvent.click(yes);
    await screen.findByText('Thanks — your answer was recorded.');
    fireEvent.click(screen.getByRole('button', { name: 'Report' }));
    fireEvent.click(screen.getByRole('button', { name: 'Send report' }));
    await screen.findByText('Thanks — your feedback was recorded.');
    fireEvent.click(screen.getByRole('button', { name: 'Back to Boards' }));
    fireEvent.click(screen.getByRole('button', { name: /^Open Board 1/ }));
    await screen.findByText('Thanks — your answer was recorded.');
    expect(screen.queryByRole('button', { name: 'Yes, I understand it' })).toBeNull();
    expect(writes()).toEqual([
      ['POST', '/v1/boards/board_one/comprehension', { outcome: 'breakthrough' }],
      [
        'POST',
        '/v1/feedback',
        { boardId: 'board_one', category: 'factually_wrong', suppressItem: false },
      ],
    ]);
  });

  it('reads a saved Board with zero Chalk, no questions and no capture through GETs alone', async () => {
    const account = studyAccount(0);
    account.other.recallItemCount = 0;
    account.other.boardCount = 2;
    const actions = await viewSavedBoards();
    expect(actions).toHaveLength(2);
    fireEvent.click(actions[0]!);
    expect(await screen.findByText('The orchard cycle')).toBeTruthy();
    expect(screen.getAllByText('A step in the cycle.').length).toBeGreaterThan(0);
    expect(screen.queryByText('Board it')).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Back to Boards' }));
    expect(screen.getAllByRole('button', { name: /^Open Board/ })).toHaveLength(2);
    expect(
      account.transport.mock.calls
        .map(([url, init]) => [init?.method, new URL(String(url)).pathname].join(' '))
        .sort(),
    ).toEqual([
      'GET /v1/boards/board_one',
      'GET /v1/boards/board_one/comprehension',
      'GET /v1/documents',
      'GET /v1/documents/doc_two/mastery',
      'GET /v1/me/credits',
    ]);
    account.switchUser();
    expect(screen.queryByRole('dialog')).toBeNull();
  });

  it('rejects a mismatched Board and closes the saved list when the document is deleted', async () => {
    const account = studyAccount(0);
    const actions = await viewSavedBoards();
    account.saved.documentId = 'doc_one';
    fireEvent.click(actions[0]!);
    expect(await screen.findByRole('alert')).toBeTruthy();
    expect(screen.queryByText('The orchard cycle')).toBeNull();
    account.saved.documentId = 'doc_two';
    fireEvent.click(screen.getByRole('button', { name: 'Try again' }));
    expect(await screen.findByText('The orchard cycle')).toBeTruthy();
    await act(async () => {
      const storage = {
        ...account.storage,
        setItem: (key: string, newValue: string) => {
          window.dispatchEvent(new StorageEvent('storage', { key: 'current:' + key, newValue }));
        },
      };
      await clearDeletedStudyDocument(
        { revision: 1, storage, isCurrent: () => true },
        account.other,
      );
    });
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(screen.queryByText('The orchard cycle')).toBeNull();
  });

  it('does not promise device-only sign-out or access to the outgoing library', async () => {
    studyAccount();
    expect(await screen.findByText('Sign out and close your private library.')).toBeTruthy();
    expect(screen.queryByText(/Sign out on this device/)).toBeNull();
  });

  it('opens just the chosen document after sign-in with zero Chalk and no saved capture', async () => {
    const account = studyAccount(0);
    const actions = await practiceActions();
    expect(actions).toHaveLength(2);
    expect(account.transport.mock.calls.some(([url]) => String(url).includes('/review/'))).toBe(
      false,
    );
    fireEvent.click(await openPractice(actions[1]!));
    expect(screen.getByText(LEARNINGBORED_PREVIEW_REVIEW_ITEM.recallItem.stem)).toBeTruthy();
    expect(account.storage.getItem).toHaveBeenCalledWith('learningbored.review-grade-outbox.v1');
    const urls = account.transport.mock.calls.map(([url]) => new URL(String(url)));
    expect(urls.map((url) => url.pathname).sort()).toEqual([
      '/v1/documents',
      '/v1/me/credits',
      '/v1/review/next',
    ]);
    expect(urls.find((url) => url.pathname.endsWith('/next'))?.searchParams.get('documentId')).toBe(
      'doc_two',
    );
    fireEvent.click(screen.getByRole('button', { name: 'Close review' }));
    expect(screen.queryByTestId('learningbored-review-panel')).toBeNull();
    expect(screen.getAllByRole('button', { name: /Review deletion/ })).toHaveLength(2);
  });

  it('closes free practice when the matching document is removed in another tab without a saved capture', async () => {
    const account = studyAccount(0);
    const actions = await practiceActions();
    await openPractice(actions[1]!);
    await removeInOtherTab(account);
    expect(screen.queryByTestId('learningbored-review-panel')).toBeNull();
    expect(screen.getByText('The study document was removed.')).toBeTruthy();
    expect(account.deletes()).toHaveLength(0);
  });

  it('rejects a stale account and unmounts active practice on an account change', async () => {
    const account = studyAccount();
    const actions = await practiceActions();
    account.isCurrent.mockReturnValueOnce(false);
    fireEvent.click(actions[1]!);
    expect(screen.queryByRole('dialog')).toBeNull();
    await openPractice(actions[1]!);
    account.switchUser();
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(screen.queryByTestId('learningbored-review-panel')).toBeNull();
    expect(account.deletes()).toHaveLength(0);
  });
});

async function removeInOtherTab(account: ReturnType<typeof studyAccount>) {
  const storage = {
    ...account.storage,
    setItem: (key: string, newValue: string) => {
      window.dispatchEvent(new StorageEvent('storage', { key: 'current:' + key, newValue }));
    },
  };
  await act(async () => {
    await clearDeletedStudyDocument({ revision: 1, storage, isCurrent: () => true }, account.other);
  });
}

describe('Private study document deletion', () => {
  it('removes just the deleted row and closes a pending confirmation across tabs', async () => {
    const account = studyAccount();
    await account.open();
    await removeInOtherTab(account);
    expect(screen.queryByRole('button', { name: 'Delete study document' })).toBeNull();
    expect(screen.queryByText(/4 Boards/)).toBeNull();
    expect(screen.getByText(/2 Boards/)).toBeTruthy();
    expect(account.deletes()).toHaveLength(0);
  });

  it('cannot restore a removed document from a late list response', async () => {
    const account = studyAccount();
    await waitFor(() => expect(account.transport).toHaveBeenCalled());
    let finish!: (response: Response) => void;
    const pending = new Promise<Response>((resolve) => {
      finish = resolve;
    });
    account.transport.mockReturnValueOnce(pending);
    fireEvent.click(screen.getByRole('button', { name: 'Manage study documents' }));
    await waitFor(() => expect(account.transport.mock.results.at(-1)?.value).toBe(pending));
    await removeInOtherTab(account);
    await act(async () => {
      finish(Response.json({ documents: [account.other] }));
      await pending;
    });
    expect(screen.queryByText(/4 Boards/)).toBeNull();
    expect(screen.queryByRole('button', { name: /Review deletion/ })).toBeNull();
  });

  it('stops deletion if a matching removal arrives during the final read', async () => {
    const account = studyAccount();
    await account.open();
    let finish!: (response: Response) => void;
    const pending = new Promise<Response>((resolve) => {
      finish = resolve;
    });
    account.transport.mockReturnValueOnce(pending);
    account.confirm();
    await waitFor(() => expect(account.transport.mock.results.at(-1)?.value).toBe(pending));
    await removeInOtherTab(account);
    await act(async () => {
      finish(Response.json(account.other));
      await pending;
    });
    expect(account.deletes()).toHaveLength(0);
    expect(screen.queryByText(/4 Boards/)).toBeNull();
    expect(screen.getByText(/2 Boards/)).toBeTruthy();
  });

  it('filters a resolved list when another tab removes a row before React displays it', async () => {
    const account = studyAccount();
    const list = await account.client.listDocuments();
    vi.spyOn(account.client, 'listDocuments').mockResolvedValueOnce(list);
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Manage study documents' }));
      await Promise.resolve();
      await removeInOtherTab(account);
    });
    expect(screen.queryByText(/4 Boards/)).toBeNull();
    expect(screen.getByText(/2 Boards/)).toBeTruthy();
  });

  it('requires fresh review if the API rejects a changed document after the last read', async () => {
    const account = studyAccount();
    await account.open();
    account.transport.mockResolvedValueOnce(Response.json(account.other));
    account.transport.mockResolvedValueOnce(
      Response.json({ error: 'document_changed' }, { status: 412 }),
    );
    account.confirm();
    await screen.findByText(/Review the list again/);
    expect(account.deletes()).toHaveLength(1);
    expect(screen.queryByText('Delete study document')).toBeNull();
  });

  it('requires confirmation, distinguishes identical titles and deletes only the selected study document', async () => {
    const account = studyAccount();
    expect(account.transport.mock.calls.some(([url]) => String(url).endsWith('/documents'))).toBe(
      false,
    );
    await account.open();
    expect(screen.getByText(/4 Boards/)).toBeTruthy();
    expect(screen.getByText(/cannot be undone/)).toBeTruthy();
    expect(screen.getByText(/Reader files and account/)).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Cancel' }));
    expect(account.deletes()).toHaveLength(0);
    fireEvent.click(screen.getAllByRole('button', { name: /Review deletion/ })[1]!);
    const confirm = screen.getByRole('button', { name: 'Delete study document' });
    fireEvent.click(confirm);
    fireEvent.click(confirm);
    await screen.findByText(/Study document deleted/);
    expect(account.deletes()).toHaveLength(1);
    expect(account.deletes()[0]![0]).toBe('https://api.example.test/v1/documents/doc_two');
    expect(new Headers(account.deletes()[0]![1]?.headers).get('if-match')).toMatch(
      /^"[a-f0-9]{64}"$/u,
    );
    expect(screen.getAllByRole('button', { name: /Review deletion/ })).toHaveLength(1);
    expect(screen.getByText('Request account deletion')).toBeTruthy();
  });

  it.each([true, false])(
    'keeps a replacement made during DELETE (prior capture %s)',
    async (prior) => {
      const account = studyAccount();
      const key = getLearningBoredReaderSessionStorageKey(account.other.readerBookId);
      const pending = Promise.withResolvers<void>();
      const request = vi
        .spyOn(account.client, 'deleteDocument')
        .mockImplementation(() => pending.promise);
      let value = prior ? JSON.stringify({ captureId: 'original' }) : null;
      account.storage.getItem.mockImplementation((name) => (name === key ? value : null));
      account.storage.removeItem.mockImplementation((name) => {
        if (name === key) value = null;
      });
      await account.open();
      account.confirm();
      await waitFor(() => expect(request).toHaveBeenCalledOnce());
      const replacement = JSON.stringify({ captureId: 'newer' });
      value = replacement;
      pending.resolve();
      await screen.findByText(/Study document deleted\. Storage cleanup/);
      expect(value).toBe(replacement);
      expect(account.storage.removeItem).not.toHaveBeenCalledWith(key);
    },
  );

  it('invalidates an open confirmation on account change and blocks stale dispatch', async () => {
    const account = studyAccount();
    await account.open();
    account.isCurrent.mockReturnValue(false);
    account.confirm();
    account.switchUser();
    expect(account.deletes()).toHaveLength(0);
    expect(screen.queryByText('Delete study document')).toBeNull();
    expect(screen.queryByText('The orchard')).toBeNull();
  });

  it('requires a new review if the selected material changed', async () => {
    const account = studyAccount();
    await account.open();
    account.other.boardCount++;
    account.confirm();
    await screen.findByText(/Review the list again/);
    expect(account.deletes()).toHaveLength(0);
  });

  it('reports an uncertain outcome without retrying, echoing the error or claiming success', async () => {
    const account = studyAccount();
    await account.open();
    account.transport.mockResolvedValueOnce(Response.json(account.other));
    account.transport.mockRejectedValueOnce(new Error('private trace'));
    account.confirm();
    await screen.findByText(/could not confirm deletion/);
    expect(screen.queryByText(/private trace|Study document deleted/)).toBeNull();
    expect(account.deletes()).toHaveLength(1);
    expect(screen.queryByText('Delete study document')).toBeNull();
  });
});

describe('LearningBored account Chalk presentation', () => {
  it('explains the one-time private beta grant while displaying the actual ledger balance', async () => {
    vi.stubEnv('NEXT_PUBLIC_LEARNINGBORED_DEPLOYMENT_PROFILE', 'private_beta');
    renderAccount(vi.fn(async () => CREDITS));
    await screen.findByText('Chalk spent');
    const chalk = screen.getByRole('region', { name: 'Chalk' }).textContent;
    expect(chalk).toContain('Each approved adult receives 10 Chalk once for personal study.');
    expect(chalk).toContain('questions grounded in your passage');
    expect(chalk).toContain('Review is free.');
    expect(chalk).toContain('Study access ends after 28 days');
    expect(chalk).toContain('Unused Chalk does not carry over');
    expect(chalk).toContain('This beta excludes generated illustrations and figure replacement.');
    expect(screen.getByText('12')).toBeTruthy();
  });

  it('applies the shared selected-presentation theme to the account root', () => {
    useThemeStore.setState({ isDarkMode: true });
    const rendered = renderAccount(vi.fn(async () => CREDITS));

    expect(
      rendered.container
        .querySelector('[data-lb-presentation="account"]')
        ?.getAttribute('data-lb-theme'),
    ).toBe('dark');
  });

  it('uses a named main and a polite busy region before showing the checked ledger', async () => {
    let resolveCredits!: (value: LearningBoredCredits) => void;
    const getCredits = vi.fn<LearningBoredClient['getCredits']>(
      () =>
        new Promise((resolve) => {
          resolveCredits = resolve;
        }),
    );

    renderAccount(getCredits);

    expect(screen.getByRole('main', { name: 'Account' })).toBeTruthy();
    const chalkRegion = screen.getByRole('region', { name: 'Chalk' });
    expect(chalkRegion.getAttribute('aria-busy')).toBe('true');
    expect(screen.getByRole('status').textContent).toContain('Loading Chalk balance...');

    resolveCredits(CREDITS);

    await waitFor(() => expect(chalkRegion.getAttribute('aria-busy')).toBe('false'));
    expect(screen.getByText('12')).toBeTruthy();
    expect(screen.getByText('1')).toBeTruthy();
    expect(screen.getByText('Chalk spent')).toBeTruthy();
    expect(screen.getByText('Chalk released')).toBeTruthy();
    expect(screen.getByText('\u22121 Chalk')).toBeTruthy();
    expect(screen.getByText('No net change')).toBeTruthy();
  });

  it('keeps account actions available when Chalk fails and retries in place', async () => {
    const getCredits = vi
      .fn<LearningBoredClient['getCredits']>()
      .mockRejectedValueOnce(new Error('offline'))
      .mockResolvedValueOnce({ ...CREDITS, recent: [] });
    const onResetPassword = vi.fn();

    renderAccount(getCredits, { onResetPassword });

    const failureMessage = await screen.findByText('Chalk is temporarily unavailable.');
    expect(failureMessage.closest('[role="status"]')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Reset password' }));
    expect(onResetPassword).toHaveBeenCalledTimes(1);

    fireEvent.click(screen.getByRole('button', { name: 'Retry' }));
    expect(
      await screen.findByText('No Chalk activity yet. Grants and Board activity will appear here.'),
    ).toBeTruthy();
    expect(getCredits).toHaveBeenCalledTimes(2);
  });

  it('does not describe an empty Chalk balance as ready to use', async () => {
    renderAccount(
      vi.fn(async () => ({
        ...CREDITS,
        availableChalk: 0,
        reservedChalk: 0,
        recent: [],
      })),
    );

    expect(await screen.findByText('No Chalk available')).toBeTruthy();
    expect(screen.queryByText('Chalk ready to use')).toBeNull();
  });

  it('exposes only real private-beta actions and delegates storage without mounting commerce', async () => {
    const onToggleStorage = vi.fn();
    renderAccount(
      vi.fn(async () => CREDITS),
      {
        storageOpen: true,
        storageContent: <p>Canonical storage manager</p>,
        onToggleStorage,
      },
    );

    await screen.findByText('Chalk spent');
    expect(screen.getByText('Canonical storage manager')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Close storage manager' }));
    expect(onToggleStorage).toHaveBeenCalledTimes(1);
    expect(
      screen.getByRole('link', { name: 'Request account deletion' }).getAttribute('href'),
    ).toMatch(/^mailto:support@learningbored\.com/u);
    expect(
      screen.queryByRole('button', { name: /subscribe|purchase|delete account/iu }),
    ).toBeNull();
  });

  it('makes no Chalk request when the default Readest branch is selected', async () => {
    const getCredits = vi.fn(async () => CREDITS);

    render(
      <LearningBoredClientProvider value={clientWithCredits(getCredits)}>
        <SelectedRoutePresentation
          presentation='readest'
          readest={<p>Readest account</p>}
          learningbored={<LearningBoredAccountPresentation {...presentationProps} />}
        />
      </LearningBoredClientProvider>,
    );

    expect(screen.getByText('Readest account')).toBeTruthy();
    await Promise.resolve();
    expect(getCredits).not.toHaveBeenCalled();
  });

  it('adapts the typed SDK credits read without sharing mutable response rows', async () => {
    const sdk = {
      getCredits: vi.fn(async () => CREDITS),
    } as unknown as LearningBoredSdkPort;
    const client = createLearningBoredSdkClient({ sdkClient: sdk });

    const result = await client.getCredits();

    expect(result).toEqual(CREDITS);
    expect(result.recent).not.toBe(CREDITS.recent);
    expect(result.recent[0]).not.toBe(CREDITS.recent[0]);
  });
});
