'use client';

import React, { useCallback, useEffect, useId, useReducer, useRef, useState } from 'react';
import { Check, Ellipsis, Send, Trash2 } from 'lucide-react';

import {
  isLearningBoredTerminalStatus,
  type LearningBoredBoardFigure,
  type LearningBoredBoardKind,
  type LearningBoredBoardResult,
  type LearningBoredClient,
  type LearningBoredFeedbackCategory,
  type LearningBoredFigureRegenerationIssue,
  type LearningBoredFigureRegenerationSnapshot,
  type LearningBoredGenerationSnapshot,
  type LearningBoredGenerationStatus,
  type LearningBoredReaderDocument,
  type LearningBoredSourceSpan,
} from './client';
import { startLearningBoredPoller } from './polling';
import { isLearningBoredPrivateBetaProfile } from './private-beta-policy';
import type { LearningBoredReaderSession } from './session';
import LearningBoredComprehensionPrompt from './LearningBoredComprehensionPrompt';
import {
  type LearningBoredPresentationTheme,
  useLearningBoredPresentationTheme,
  useLearningBoredTranslation,
} from './presentation/context';
import LearningBoredWorkSurfaceShell, {
  learningBoredWorkSurfaceStyles,
} from './work-surface/LearningBoredWorkSurfaceShell';
import LearningBoredGenerationState from './work-surface/LearningBoredGenerationState';
import LearningBoredBoardSurface from './work-surface/LearningBoredBoardSurface';
import {
  isActiveFigureRegeneration,
  LearningBoredFigureReplacementState,
} from './work-surface/LearningBoredFigureSurface';

const REPORT_CATEGORIES: Array<{ value: LearningBoredFeedbackCategory; label: string }> = [
  { value: 'factually_wrong', label: 'Something is wrong' },
  { value: 'not_in_passage', label: 'Not supported by the passage' },
  { value: 'scaffold_wrong', label: 'The added explanation is wrong' },
  { value: 'figure_misleading', label: 'A picture is misleading' },
  { value: 'wrong_board_kind', label: 'This Board shape does not fit' },
  { value: 'unclear_layout', label: 'The layout is unclear' },
];

type PanelOperation = 'creating' | 'cancelling' | 'retrying' | 'rerendering';

interface PanelMachineState {
  generation: LearningBoredGenerationSnapshot | null;
  board: LearningBoredBoardResult | null;
  operation: PanelOperation | null;
  error: string | null;
}

type PanelMachineAction =
  | { type: 'operation_started'; operation: PanelOperation }
  | {
      type: 'snapshot_received';
      snapshot: LearningBoredGenerationSnapshot;
      board?: LearningBoredBoardResult | null;
    }
  | { type: 'board_received'; board: LearningBoredBoardResult }
  | { type: 'operation_failed'; message: string }
  | { type: 'poll_failed'; message: string }
  | { type: 'clear_error' };

function createInitialMachineState(session: LearningBoredReaderSession): PanelMachineState {
  return {
    generation: session.generationId
      ? {
          id: session.generationId,
          status: 'queued',
          boardId: session.boardId,
        }
      : null,
    board: null,
    operation: null,
    error: null,
  };
}

function panelMachineReducer(
  state: PanelMachineState,
  action: PanelMachineAction,
): PanelMachineState {
  switch (action.type) {
    case 'operation_started':
      return { ...state, operation: action.operation, error: null };
    case 'snapshot_received':
      return {
        ...state,
        generation: action.snapshot,
        board: action.board === undefined ? (action.snapshot.board ?? state.board) : action.board,
        operation: null,
        error: null,
      };
    case 'board_received':
      return { ...state, board: action.board, operation: null, error: null };
    case 'operation_failed':
      return { ...state, operation: null, error: action.message };
    case 'poll_failed':
      return { ...state, error: action.message };
    case 'clear_error':
      return { ...state, error: null };
  }
}

export interface LearningBoredCapturePanelProps {
  isOpen: boolean;
  freshCapture: boolean;
  session: LearningBoredReaderSession;
  document: LearningBoredReaderDocument | null;
  client: LearningBoredClient | null;
  onClose: () => void;
  onClear: () => void;
  onStartReview?: (documentId: string) => void;
  onOpenProgress?: (documentId: string) => void;
  onSessionPatch: (
    patch: Partial<
      Pick<LearningBoredReaderSession, 'generationId' | 'boardId' | 'showScaffold' | 'kind'>
    >,
  ) => void;
  onSourceSpanEnter?: (span: LearningBoredSourceSpan) => void;
  onSourceSpanLeave?: () => void;
}

interface LearningBoredClearActionMenuProps {
  target: 'board' | 'passage';
  onClear: () => void;
  translate: (message: string) => string;
}

export function LearningBoredClearActionMenu({
  target,
  onClear,
  translate,
}: LearningBoredClearActionMenuProps) {
  const [step, setStep] = useState<'closed' | 'menu' | 'confirm'>('closed');
  const menuId = useId();
  const confirmationId = useId();
  const confirmationTitleId = useId();
  const confirmationDescriptionId = useId();
  const containerRef = useRef<HTMLDivElement>(null);
  const triggerRef = useRef<HTMLButtonElement>(null);
  const clearActionRef = useRef<HTMLButtonElement>(null);
  const cancelRef = useRef<HTMLButtonElement>(null);

  const isBoard = target === 'board';
  const triggerLabel = isBoard ? translate('Board actions') : translate('Passage actions');
  const clearActionLabel = isBoard
    ? translate('Remove this Board from the reader')
    : translate('Clear captured passage');
  const confirmationTitle = isBoard
    ? translate('Remove this Board?')
    : translate('Clear this captured passage?');
  const confirmationDescription = isBoard
    ? translate('This removes the Board and captured passage from the reader.')
    : translate('This removes the captured passage before a Board is created.');
  const confirmLabel = isBoard ? translate('Remove Board') : translate('Clear passage');

  useEffect(() => {
    if (step === 'menu') clearActionRef.current?.focus();
    if (step === 'confirm') cancelRef.current?.focus();
  }, [step]);

  useEffect(() => {
    if (step !== 'menu') return;

    const closeOnOutsidePointer = (event: PointerEvent) => {
      if (!containerRef.current?.contains(event.target as Node)) setStep('closed');
    };

    document.addEventListener('pointerdown', closeOnOutsidePointer);
    return () => document.removeEventListener('pointerdown', closeOnOutsidePointer);
  }, [step]);

  const closeAndReturnFocus = () => {
    setStep('closed');
    triggerRef.current?.focus();
  };

  const handleContainerKeyDown = (event: React.KeyboardEvent<HTMLDivElement>) => {
    if (event.key === 'Escape' && step !== 'closed') {
      event.preventDefault();
      event.stopPropagation();
      closeAndReturnFocus();
      return;
    }

    if (event.key === 'Enter' || event.key === ' ') event.stopPropagation();
  };

  const handleTriggerKeyDown = (event: React.KeyboardEvent<HTMLButtonElement>) => {
    if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
      event.preventDefault();
      event.stopPropagation();
      setStep('menu');
      return;
    }

    if (event.key === 'Enter' || event.key === ' ') event.stopPropagation();
  };

  const handleMenuKeyDown = (event: React.KeyboardEvent<HTMLDivElement>) => {
    if (['ArrowDown', 'ArrowUp', 'Home', 'End'].includes(event.key)) {
      event.preventDefault();
      event.stopPropagation();
      clearActionRef.current?.focus();
    }
  };

  const handleConfirm = () => {
    setStep('closed');
    onClear();
  };

  return (
    <div
      ref={containerRef}
      className={learningBoredWorkSurfaceStyles['clearAction']}
      onKeyDown={handleContainerKeyDown}
    >
      <div className={learningBoredWorkSurfaceStyles['footerControls']}>
        <button
          ref={triggerRef}
          type='button'
          className={`${learningBoredWorkSurfaceStyles['secondaryButton']} ${learningBoredWorkSurfaceStyles['menuTrigger']}`}
          aria-haspopup='menu'
          aria-expanded={step === 'menu'}
          aria-controls={step === 'menu' ? menuId : undefined}
          onClick={() => setStep((current) => (current === 'menu' ? 'closed' : 'menu'))}
          onKeyDown={handleTriggerKeyDown}
        >
          <Ellipsis aria-hidden='true' />
          <span className={learningBoredWorkSurfaceStyles['actionLabel']}>{triggerLabel}</span>
        </button>
      </div>

      {step === 'menu' ? (
        <div
          id={menuId}
          role='menu'
          aria-label={triggerLabel}
          className={learningBoredWorkSurfaceStyles['actionMenu']}
          onKeyDown={handleMenuKeyDown}
        >
          <button
            ref={clearActionRef}
            type='button'
            role='menuitem'
            className={learningBoredWorkSurfaceStyles['dangerMenuItem']}
            onClick={() => setStep('confirm')}
          >
            <Trash2 aria-hidden='true' />
            <span className={learningBoredWorkSurfaceStyles['actionLabel']}>
              {clearActionLabel}
            </span>
          </button>
        </div>
      ) : null}

      {step === 'confirm' ? (
        <section
          id={confirmationId}
          aria-labelledby={confirmationTitleId}
          aria-describedby={confirmationDescriptionId}
          aria-live='polite'
          className={learningBoredWorkSurfaceStyles['clearConfirmation']}
        >
          <p
            id={confirmationTitleId}
            className={learningBoredWorkSurfaceStyles['confirmationTitle']}
          >
            {confirmationTitle}
          </p>
          <p
            id={confirmationDescriptionId}
            className={learningBoredWorkSurfaceStyles['confirmationDescription']}
          >
            {confirmationDescription}
          </p>
          <div className={learningBoredWorkSurfaceStyles['confirmationActions']}>
            <button
              ref={cancelRef}
              type='button'
              className={learningBoredWorkSurfaceStyles['secondaryButton']}
              onClick={closeAndReturnFocus}
            >
              {translate('Cancel')}
            </button>
            <button
              type='button'
              className={learningBoredWorkSurfaceStyles['dangerButton']}
              onClick={handleConfirm}
            >
              {confirmLabel}
            </button>
          </div>
        </section>
      ) : null}
    </div>
  );
}

function getStageLabel(status: LearningBoredGenerationStatus): string {
  switch (status) {
    case 'queued':
      return 'Waiting to begin';
    case 'extracting':
      return 'Reading the passage';
    case 'composing':
      return 'Drawing the Board and writing questions';
    case 'illustrating':
      return 'Illustrating';
    case 'rendering':
      return 'Finishing the Board';
    case 'completed':
      return 'Board ready';
    case 'failed':
      return 'Board generation failed';
    case 'cancelled':
      return 'Board generation cancelled';
  }
}

function getFailureMessage(reason?: string | null): string {
  switch (reason) {
    case 'insufficient_grounding':
      return 'The passage did not contain enough supported material for a reliable Board.';
    case 'validation_failed':
      return 'The generated explanation did not pass the grounding checks.';
    case 'provider_unavailable':
      return 'The explanation service was temporarily unavailable.';
    case 'generation_timed_out':
      return 'The explanation took too long to finish.';
    default:
      return 'The Board could not be completed safely.';
  }
}

function isActiveGeneration(status: LearningBoredGenerationStatus): boolean {
  return !isLearningBoredTerminalStatus(status);
}

function isRemovedStudyMaterial(error: unknown): boolean {
  // Only an API not_found confirms absence. An HTTP error from a proxy can be transient.
  return (
    typeof error === 'object' &&
    error !== null &&
    'status' in error &&
    error.status === 404 &&
    'code' in error &&
    error.code === 'not_found'
  );
}

interface FigureRegenerationDraft {
  figure: LearningBoredBoardFigure;
  issue: LearningBoredFigureRegenerationIssue;
  clientRequestId: string;
}

function createFigureRegenerationRequestId(): string {
  if (typeof globalThis.crypto?.randomUUID === 'function') {
    return `reader-${globalThis.crypto.randomUUID()}`;
  }
  return `reader-${Date.now()}-${Math.random().toString(36).slice(2)}`;
}

const LearningBoredCapturePanel: React.FC<LearningBoredCapturePanelProps> = ({
  isOpen,
  freshCapture,
  session,
  document,
  client,
  onClose,
  onClear,
  onStartReview,
  onOpenProgress,
  onSessionPatch,
  onSourceSpanEnter,
  onSourceSpanLeave,
}) => {
  const _ = useLearningBoredTranslation();
  const presentationTheme = useLearningBoredPresentationTheme();
  const structuralOnly = isLearningBoredPrivateBetaProfile();
  const [machine, dispatch] = useReducer(panelMachineReducer, session, createInitialMachineState);
  const [reportBoardId, setReportBoardId] = useState<string | null>(null);
  const reportOpen = reportBoardId !== null && reportBoardId === machine.board?.id;
  const [reportCategory, setReportCategory] = useState<LearningBoredFeedbackCategory | ''>(
    'factually_wrong',
  );
  const [reportComment, setReportComment] = useState('');
  const [reportSelection, setReportSelection] = useState<{
    id: string;
    figure?: LearningBoredBoardFigure;
  } | null>(null);
  const reportDescriptionId = useId();
  const [themeRefreshRevision, setThemeRefreshRevision] = useState(0);
  const [themeRefreshError, setThemeRefreshError] = useState<string | null>(null);
  const [figureRegenerationDraft, setFigureRegenerationDraft] =
    useState<FigureRegenerationDraft | null>(null);
  const [figureRegeneration, setFigureRegeneration] =
    useState<LearningBoredFigureRegenerationSnapshot | null>(null);
  const [figureRegenerationError, setFigureRegenerationError] = useState<string | null>(null);
  const [figureHydrationError, setFigureHydrationError] = useState<string | null>(null);
  const [figureRegenerationSubmitting, setFigureRegenerationSubmitting] = useState(false);
  const [feedbackSubmitting, setFeedbackSubmitting] = useState(false);
  const [feedbackError, setFeedbackError] = useState<string | null>(null);
  const [feedbackMessage, setFeedbackMessage] = useState<string | null>(null);
  const [kindRerendering, setKindRerendering] = useState(false);
  const [showScaffold, setShowScaffold] = useState(session.showScaffold);
  const createAttemptRef = useRef<string | null>(null);
  const operationControllerRef = useRef<AbortController | null>(null);
  const projectionControllerRef = useRef<AbortController | null>(null);
  const projectionRequestRef = useRef(0);
  const kindRerenderRequestRef = useRef(0);
  const themeRefreshFailuresRef = useRef({ theme: presentationTheme, count: 0 });
  const feedbackInFlightRef = useRef<symbol | null>(null);
  const figureReplacementTriggerRef = useRef<HTMLButtonElement | null>(null);
  const figureReplacementFocusReturnPendingRef = useRef(false);
  const reportCategoryRef = useRef<HTMLSelectElement>(null);
  const latestSessionRef = useRef(session);
  const renderedThemeRef = useRef(presentationTheme);
  const latestPresentationThemeRef = useRef(presentationTheme);
  latestSessionRef.current = session;
  latestPresentationThemeRef.current = presentationTheme;

  useEffect(() => {
    setShowScaffold(session.showScaffold);
  }, [session.bookId, session.showScaffold]);

  const selectedKind = session.kind ?? machine.board?.kind ?? null;

  const applySnapshot = useCallback(
    async (snapshot: LearningBoredGenerationSnapshot, signal?: AbortSignal): Promise<boolean> => {
      let board = snapshot.board ?? null;
      const boardId = snapshot.boardId ?? board?.id ?? null;

      if (snapshot.status === 'completed' && !board && boardId && client) {
        board = await client.getBoard(
          boardId,
          {
            ...(latestSessionRef.current.kind ? { kind: latestSessionRef.current.kind } : {}),
            includeScaffold: true,
          },
          { signal },
        );
      }

      if (signal?.aborted) return false;
      dispatch({ type: 'snapshot_received', snapshot, board });

      const latestSession = latestSessionRef.current;
      const nextKind = latestSession.kind ?? board?.kind ?? null;
      const patch: Parameters<typeof onSessionPatch>[0] = {};
      if (latestSession.generationId !== snapshot.id) patch.generationId = snapshot.id;
      if (latestSession.boardId !== boardId) patch.boardId = boardId;
      if (latestSession.kind !== nextKind) patch.kind = nextKind;
      if (Object.keys(patch).length > 0) onSessionPatch(patch);

      return isActiveGeneration(snapshot.status);
    },
    [client, onSessionPatch],
  );

  const reloadBoard = useCallback(
    async (
      boardId: string,
      signal?: AbortSignal,
      commit = true,
    ): Promise<LearningBoredBoardResult | null> => {
      const latestSession = latestSessionRef.current;
      const kind = latestSession.kind ?? machine.board?.kind;
      if (!client || !kind) return null;

      const board = await client.rerenderBoard(
        boardId,
        { kind, includeScaffold: true },
        { signal },
      );
      if (commit) {
        dispatch({ type: 'board_received', board });
        onSessionPatch({ boardId: board.id, kind: board.kind });
      }
      return board;
    },
    [client, machine.board?.kind, onSessionPatch],
  );

  const settleNonThemeProjection = useCallback(
    (requestId: number, renderedTheme: LearningBoredPresentationTheme | null) => {
      if (requestId !== projectionRequestRef.current) return;

      if (renderedTheme) {
        renderedThemeRef.current = renderedTheme;
        themeRefreshFailuresRef.current = { theme: renderedTheme, count: 0 };
        setFigureHydrationError(null);
      }

      if (renderedThemeRef.current === latestPresentationThemeRef.current) {
        setThemeRefreshError(null);
      } else {
        setThemeRefreshRevision((revision) => revision + 1);
      }
    },
    [],
  );

  const refreshBoardProjection = useCallback(
    async (boardId: string): Promise<LearningBoredBoardResult | null> => {
      projectionControllerRef.current?.abort();
      const controller = new AbortController();
      projectionControllerRef.current = controller;
      const requestId = ++projectionRequestRef.current;
      const requestedTheme = latestPresentationThemeRef.current;
      let renderedTheme: LearningBoredPresentationTheme | null = null;

      try {
        const board = await reloadBoard(boardId, controller.signal, false);
        if (!board || controller.signal.aborted || requestId !== projectionRequestRef.current) {
          return null;
        }
        dispatch({ type: 'board_received', board });
        onSessionPatch({ boardId: board.id, kind: board.kind });
        renderedTheme = requestedTheme;
        return board;
      } finally {
        if (projectionControllerRef.current === controller) projectionControllerRef.current = null;
        if (!controller.signal.aborted) settleNonThemeProjection(requestId, renderedTheme);
      }
    },
    [onSessionPatch, reloadBoard, settleNonThemeProjection],
  );

  useEffect(() => {
    if (themeRefreshFailuresRef.current.theme !== presentationTheme) {
      themeRefreshFailuresRef.current = { theme: presentationTheme, count: 0 };
    }
    if (renderedThemeRef.current === presentationTheme) {
      setThemeRefreshError(null);
      return;
    }
    if (machine.generation?.status !== 'completed' || !machine.board?.id) {
      return;
    }

    projectionControllerRef.current?.abort();
    const controller = new AbortController();
    projectionControllerRef.current = controller;
    const requestId = ++projectionRequestRef.current;
    const requestedTheme = presentationTheme;
    let retryTimer: ReturnType<typeof globalThis.setTimeout> | undefined;
    void reloadBoard(machine.board.id, controller.signal, false)
      .then((board) => {
        if (board && requestId === projectionRequestRef.current && !controller.signal.aborted) {
          dispatch({ type: 'board_received', board });
          onSessionPatch({ boardId: board.id, kind: board.kind });
          renderedThemeRef.current = requestedTheme;
          themeRefreshFailuresRef.current = { theme: requestedTheme, count: 0 };
          setThemeRefreshError(null);
          setFigureHydrationError(null);
        }
      })
      .catch((error: unknown) => {
        if (controller.signal.aborted || (error instanceof Error && error.name === 'AbortError')) {
          return;
        }
        if (requestId !== projectionRequestRef.current) return;
        if (isRemovedStudyMaterial(error)) return onClear();
        setThemeRefreshError(_('The Board theme could not be refreshed yet.'));
        themeRefreshFailuresRef.current.count += 1;
        if (themeRefreshFailuresRef.current.count === 1) {
          retryTimer = globalThis.setTimeout(
            () => setThemeRefreshRevision((revision) => revision + 1),
            2_000,
          );
        }
      });
    return () => {
      if (retryTimer !== undefined) globalThis.clearTimeout(retryTimer);
      controller.abort();
      if (projectionControllerRef.current === controller) projectionControllerRef.current = null;
    };
  }, [
    _,
    machine.board?.id,
    machine.generation?.status,
    onClear,
    onSessionPatch,
    presentationTheme,
    reloadBoard,
    themeRefreshRevision,
  ]);

  const startGeneration = useCallback(async () => {
    if (!client || !document || !session.passage || machine.operation === 'creating') return;

    operationControllerRef.current?.abort();
    const controller = new AbortController();
    operationControllerRef.current = controller;
    dispatch({ type: 'operation_started', operation: 'creating' });

    try {
      const snapshot = await client.createGeneration(
        {
          document,
          selectedText: session.passage.selectedText,
          surroundingContext: session.passage.surroundingContext,
          contextOffset: session.passage.contextOffset,
          ...(session.passage.chapter ? { chapter: session.passage.chapter } : {}),
          ...(session.passage.location.pageLabel
            ? { pageLabel: session.passage.location.pageLabel }
            : {}),
          location: session.passage.location,
          // session.kind is a free display choice. It must never change the generation fingerprint.
          recallItemTarget: 6,
          allowFigures: !structuralOnly,
          allowScaffold: true,
        },
        { signal: controller.signal },
      );
      if (!controller.signal.aborted) await applySnapshot(snapshot, controller.signal);
    } catch {
      if (!controller.signal.aborted) {
        dispatch({
          type: 'operation_failed',
          message: _('LearningBored could not start. Check your connection and try again.'),
        });
      }
    } finally {
      if (operationControllerRef.current === controller) operationControllerRef.current = null;
    }
  }, [_, applySnapshot, client, document, machine.operation, session.passage, structuralOnly]);

  useEffect(() => {
    if (
      !freshCapture ||
      !isOpen ||
      session.generationId ||
      machine.generation ||
      !client ||
      !document
    )
      return;
    const passage = session.passage;
    if (!passage) return;

    const attemptKey = `${passage.bookId}:${passage.location.cfi}:${passage.selectedText}`;
    if (createAttemptRef.current === attemptKey) return;
    createAttemptRef.current = attemptKey;
    void startGeneration();
  }, [
    client,
    document,
    freshCapture,
    isOpen,
    machine.generation,
    session.generationId,
    session.passage,
    startGeneration,
  ]);

  // A replayed create or retry can return a completed ID without its Board.
  // Keep the ID in the session while resolving it so a failed read only needs a GET.
  const completedId =
    machine.generation?.status === 'completed' && !machine.board && !machine.error
      ? machine.generation.id
      : null;
  useEffect(() => {
    if (!client || !completedId) return;
    const controller = new AbortController();
    const { signal } = controller;
    const load = async () => {
      try {
        const snapshot = await client.getGeneration(completedId, { signal });
        if (signal.aborted) return;
        if (
          snapshot.id !== completedId ||
          snapshot.status !== 'completed' ||
          !(snapshot.boardId || snapshot.board)
        ) {
          throw new Error('Expected the completed Board.');
        }
        await applySnapshot(snapshot, signal);
      } catch (error) {
        if (signal.aborted) return;
        if (isRemovedStudyMaterial(error)) onClear();
        else dispatch({ type: 'operation_failed', message: _('The Board could not be loaded.') });
      }
    };
    void load();
    return () => controller.abort();
  }, [_, applySnapshot, client, completedId, onClear]);

  useEffect(() => {
    const generation = machine.generation;
    if (
      !client ||
      !generation ||
      !isActiveGeneration(generation.status) ||
      machine.operation === 'cancelling' ||
      machine.operation === 'retrying'
    ) {
      return;
    }

    const poller = startLearningBoredPoller({
      request: (signal) => client.getGeneration(generation.id, { signal }),
      onResult: (snapshot, signal) => applySnapshot(snapshot, signal),
      onError: (error) => {
        if (isRemovedStudyMaterial(error)) {
          poller.stop();
          onClear();
          return;
        }
        dispatch({
          type: 'poll_failed',
          message: _('The latest status could not be loaded. LearningBored will keep trying.'),
        });
      },
    });
    return poller.stop;
  }, [
    _,
    applySnapshot,
    client,
    machine.generation?.id,
    machine.generation?.status,
    machine.operation,
    onClear,
  ]);

  const figureRegenerationActive = isActiveFigureRegeneration(figureRegeneration);
  const figureReplacementDisabled =
    !client || figureRegenerationActive || figureRegenerationSubmitting;
  useEffect(() => {
    if (
      !figureReplacementFocusReturnPendingRef.current ||
      figureRegenerationDraft ||
      figureRegenerationSubmitting ||
      figureRegenerationActive
    ) {
      return;
    }

    figureReplacementFocusReturnPendingRef.current = false;
    const trigger = figureReplacementTriggerRef.current;
    if (trigger?.isConnected && !trigger.disabled) trigger.focus();
  }, [figureRegenerationActive, figureRegenerationDraft, figureRegenerationSubmitting]);
  useEffect(() => {
    if (!client || !figureRegeneration?.id || !figureRegenerationActive) return;

    const poller = startLearningBoredPoller({
      request: (signal) => client.getFigureRegeneration(figureRegeneration.id, { signal }),
      onResult: async (snapshot) => {
        setFigureRegeneration(snapshot);
        setFigureRegenerationError(null);
        if (snapshot.status === 'completed') {
          try {
            // The terminal status update stops its poller and aborts the status request; Board
            // hydration owns a separate sequenced controller so cleanup cannot cancel its result.
            await refreshBoardProjection(snapshot.boardId);
          } catch {
            setFigureHydrationError(
              _('The new figure is ready, but the Board could not be refreshed yet.'),
            );
          }
        }
        return isActiveFigureRegeneration(snapshot);
      },
      onError: () =>
        setFigureRegenerationError(
          _('The replacement status could not be loaded. LearningBored will keep trying.'),
        ),
    });
    return poller.stop;
  }, [_, client, figureRegeneration?.id, figureRegenerationActive, refreshBoardProjection]);

  useEffect(
    () => () => {
      operationControllerRef.current?.abort();
      projectionControllerRef.current?.abort();
      operationControllerRef.current = null;
      projectionControllerRef.current = null;
      createAttemptRef.current = null;
    },
    [],
  );

  useEffect(() => () => onSourceSpanLeave?.(), [onSourceSpanLeave]);

  useEffect(() => {
    if (reportOpen) reportCategoryRef.current?.focus();
  }, [reportOpen]);

  useEffect(() => {
    // Node IDs are local to a Board. Retire the draft and any late response together.
    feedbackInFlightRef.current = null;
    setFeedbackSubmitting(false);
    setFeedbackMessage(null);
    setFeedbackError(null);
    setReportBoardId(null);
    setReportComment('');
    setReportSelection(null);
    setReportCategory('factually_wrong');
  }, [machine.board?.id, machine.generation?.id]);

  // Only content and figure entries have canonical Board node IDs.
  const visibleTargets =
    machine.board?.outline.filter(
      (item) =>
        (item.kind === 'content' || item.kind === 'figure') &&
        (showScaffold || item.provenance !== 'scaffold'),
    ) ?? [];
  // Structural fallbacks retain a figure node for its description. A picture
  // report needs the actual image from the same visible Board projection.
  const pictures = new Map<string, LearningBoredBoardFigure>();
  for (const figure of machine.board?.figures ?? []) {
    if (figure.failed || !figure.imageUrl || !figure.id) continue;
    const node = visibleTargets.find((item) => item.id === figure.nodeId);
    if (node?.kind === 'figure' && !node.figureFailed && node.provenance === figure.provenance) {
      pictures.set(node.id, figure);
    }
  }
  const pictureReport = reportCategory === 'figure_misleading';
  const reportTargets = pictureReport
    ? visibleTargets.filter((item) => pictures.has(item.id))
    : visibleTargets;
  // Regeneration can replace the bytes in place without changing the figure ID.
  const selectedPicture = reportSelection && pictures.get(reportSelection.id);
  const samePicture =
    selectedPicture &&
    selectedPicture.id === reportSelection?.figure?.id &&
    selectedPicture.imageUrl === reportSelection.figure.imageUrl;
  const reportTarget = reportTargets.find(
    (item) => item.id === reportSelection?.id && (!pictureReport || samePicture),
  );
  const canSendReport =
    !!reportCategory && (!!reportTarget || (!pictureReport && !reportSelection));
  useEffect(() => {
    if (reportSelection && !reportTarget) setReportSelection(null);
    // A redraw or hiding Added help must not turn a picture report into a
    // whole-Board correction or silently target a replacement picture.
    if (pictureReport && !pictures.size) setReportCategory('');
  }, [reportSelection, reportTarget, pictureReport, pictures.size]);

  const handleCancel = async () => {
    const generationId = machine.generation?.id;
    if (!client || !generationId) return;
    dispatch({ type: 'operation_started', operation: 'cancelling' });
    try {
      const snapshot = await client.cancelGeneration(generationId);
      await applySnapshot(snapshot);
    } catch {
      dispatch({
        type: 'operation_failed',
        message: _('The generation could not be cancelled. Check its status and try again.'),
      });
    }
  };

  const handleRetry = async () => {
    const generationId = machine.generation?.id;
    if (!client) return;
    if (!generationId) {
      // The click retries directly. Re-arming the mount effect would also send a second request.
      dispatch({ type: 'clear_error' });
      await startGeneration();
      return;
    }

    dispatch({ type: 'operation_started', operation: 'retrying' });
    try {
      const snapshot = await client.retryGeneration(generationId);
      await applySnapshot(snapshot);
    } catch {
      dispatch({
        type: 'operation_failed',
        message: _('The retry could not be started. Check your connection and try again.'),
      });
    }
  };

  const handleKindChange = async (kind: LearningBoredBoardKind) => {
    const committedKind = machine.board?.kind ?? session.kind;
    onSessionPatch({ kind });
    const boardId = machine.generation?.boardId ?? machine.board?.id ?? session.boardId;
    if (!client || !boardId || !machine.board) return;

    projectionControllerRef.current?.abort();
    const controller = new AbortController();
    projectionControllerRef.current = controller;
    const requestId = ++projectionRequestRef.current;
    const kindRequestId = ++kindRerenderRequestRef.current;
    const requestedTheme = latestPresentationThemeRef.current;
    let renderedTheme: LearningBoredPresentationTheme | null = null;
    setKindRerendering(true);
    dispatch({ type: 'operation_started', operation: 'rerendering' });
    try {
      const board = await client.rerenderBoard(
        boardId,
        { kind, includeScaffold: true },
        { signal: controller.signal },
      );
      if (controller.signal.aborted || requestId !== projectionRequestRef.current) return;
      dispatch({ type: 'board_received', board });
      onSessionPatch({ boardId: board.id, kind: board.kind });
      renderedTheme = requestedTheme;
    } catch (error: unknown) {
      if (controller.signal.aborted || (error instanceof Error && error.name === 'AbortError'))
        return;
      if (requestId !== projectionRequestRef.current) return;
      if (isRemovedStudyMaterial(error)) return onClear();
      if (committedKind) {
        latestSessionRef.current = { ...latestSessionRef.current, kind: committedKind };
        onSessionPatch({ kind: committedKind });
      }
      dispatch({
        type: 'operation_failed',
        message: _('That Board shape could not be rendered. Your current Board is unchanged.'),
      });
    } finally {
      if (kindRequestId === kindRerenderRequestRef.current) setKindRerendering(false);
      if (projectionControllerRef.current === controller) projectionControllerRef.current = null;
      if (!controller.signal.aborted) settleNonThemeProjection(requestId, renderedTheme);
    }
  };

  const handleScaffoldChange = (includeScaffold: boolean) => {
    setShowScaffold(includeScaffold);
    onSessionPatch({ showScaffold: includeScaffold });
  };

  const openFigureRegeneration = (figure: LearningBoredBoardFigure, trigger: HTMLButtonElement) => {
    figureReplacementTriggerRef.current = trigger;
    figureReplacementFocusReturnPendingRef.current = true;
    setFigureRegenerationDraft({
      figure,
      issue: 'unclear',
      clientRequestId: createFigureRegenerationRequestId(),
    });
    setFigureRegenerationError(null);
    setFigureHydrationError(null);
  };

  const confirmFigureRegeneration = async () => {
    const draft = figureRegenerationDraft;
    const boardId = machine.board?.id ?? session.boardId;
    if (structuralOnly || !client || !draft || !boardId || figureRegenerationSubmitting) return;

    setFigureRegenerationSubmitting(true);
    setFigureRegenerationError(null);
    setFigureHydrationError(null);
    try {
      const snapshot = await client.requestFigureRegeneration(boardId, draft.figure.nodeId, {
        issue: draft.issue,
        clientRequestId: draft.clientRequestId,
      });
      setFigureRegeneration(snapshot);
      setFigureRegenerationDraft(null);
      if (snapshot.status === 'completed') {
        try {
          await refreshBoardProjection(snapshot.boardId);
        } catch {
          setFigureHydrationError(
            _('The new figure is ready, but the Board could not be refreshed yet.'),
          );
        }
      }
    } catch {
      setFigureRegenerationError(
        _('The figure replacement could not be started. No new request will be made if you retry.'),
      );
    } finally {
      setFigureRegenerationSubmitting(false);
    }
  };

  const sendFeedback = async () => {
    if (!client || !machine.generation?.id || !machine.board || feedbackInFlightRef.current) return;
    if (!reportCategory || !canSendReport) return;
    const request = Symbol();
    feedbackInFlightRef.current = request;
    setFeedbackSubmitting(true);
    setFeedbackError(null);
    setFeedbackMessage(null);
    try {
      await client.submitFeedback({
        generationId: machine.generation.id,
        boardId: machine.board.id,
        ...(reportTarget ? { nodeId: reportTarget.id } : {}),
        ...(pictureReport && selectedPicture ? { figureId: selectedPicture.id } : {}),
        category: reportCategory,
        ...(reportComment.trim() ? { comment: reportComment.trim() } : {}),
      });
      if (feedbackInFlightRef.current !== request) return;
      setFeedbackMessage(_('Thanks — your feedback was recorded.'));
      setReportBoardId(null);
      setReportComment('');
      setReportSelection(null);
    } catch {
      if (feedbackInFlightRef.current !== request) return;
      setFeedbackError(_('Your feedback could not be sent. Please try again.'));
    } finally {
      if (feedbackInFlightRef.current === request) {
        feedbackInFlightRef.current = null;
        setFeedbackSubmitting(false);
      }
    }
  };

  if (!isOpen) return null;

  const status = machine.generation?.status;

  return (
    <LearningBoredWorkSurfaceShell
      stageLabel={status ? getStageLabel(status) : 'Passage ready'}
      theme={presentationTheme}
      passage={session.passage}
      passageOpen={!machine.board}
      onClose={onClose}
      translate={_}
      footer={
        !status || isLearningBoredTerminalStatus(status) ? (
          <footer className={learningBoredWorkSurfaceStyles['footer']}>
            <LearningBoredClearActionMenu
              target={status === 'completed' ? 'board' : 'passage'}
              onClear={onClear}
              translate={_}
            />
          </footer>
        ) : null
      }
    >
      {!machine.generation && machine.operation !== 'creating' ? (
        <LearningBoredGenerationState
          state={{
            kind: 'ready',
            connected: Boolean(client && document),
            resubmission: !freshCapture || Boolean(machine.error),
            error: machine.error,
          }}
          onStart={() => void handleRetry()}
          translate={_}
        />
      ) : null}

      {machine.operation === 'creating' || (status && isActiveGeneration(status)) ? (
        <LearningBoredGenerationState
          state={{
            kind: 'active',
            label:
              machine.operation === 'creating' ? 'Starting your Board' : getStageLabel(status!),
            error: machine.error,
            canCancel: Boolean(machine.generation),
            cancelling: machine.operation === 'cancelling',
          }}
          onCancel={() => void handleCancel()}
          translate={_}
        />
      ) : null}

      {status === 'failed' ? (
        <LearningBoredGenerationState
          state={{
            kind: 'failed',
            message: getFailureMessage(machine.generation?.failureReason),
            error: machine.error,
            retrying: machine.operation === 'retrying',
          }}
          onRetry={() => void handleRetry()}
          translate={_}
        />
      ) : null}

      {status === 'cancelled' ? (
        <LearningBoredGenerationState
          state={{
            kind: 'cancelled',
            error: machine.error,
            retrying: machine.operation === 'retrying',
          }}
          onRetry={() => void handleRetry()}
          translate={_}
        />
      ) : null}

      {status === 'completed' && machine.board ? (
        <>
          <LearningBoredBoardSurface
            key={machine.board.id}
            board={machine.board}
            passageText={session.passage?.selectedText}
            selectedKind={selectedKind ?? machine.board.kind}
            showScaffold={showScaffold}
            rerendering={kindRerendering}
            droppedClaimCount={machine.generation?.droppedClaimCount}
            replaceDisabled={figureReplacementDisabled}
            onKindChange={client ? (kind) => void handleKindChange(kind) : undefined}
            onScaffoldChange={handleScaffoldChange}
            onReplaceFigure={structuralOnly ? undefined : openFigureRegeneration}
            onStartReview={client ? onStartReview : undefined}
            onOpenProgress={client ? onOpenProgress : undefined}
            onReport={
              client
                ? () => setReportBoardId(reportOpen ? null : (machine.board?.id ?? null))
                : undefined
            }
            reportOpen={reportOpen}
            reportControlsId='learningbored-report-form'
            figureReplacement={
              <LearningBoredFigureReplacementState
                draft={figureRegenerationDraft}
                regeneration={figureRegeneration}
                error={figureRegenerationError ?? figureHydrationError}
                submitting={figureRegenerationSubmitting}
                onIssueChange={(issue) =>
                  setFigureRegenerationDraft((current) => (current ? { ...current, issue } : null))
                }
                onConfirm={() => void confirmFigureRegeneration()}
                onDismiss={() => setFigureRegenerationDraft(null)}
                translate={_}
              />
            }
            comprehension={(onChooseShape) =>
              client && machine.board ? (
                <LearningBoredComprehensionPrompt
                  boardId={machine.board.id}
                  client={client}
                  onChooseShape={onChooseShape}
                />
              ) : null
            }
            reportForm={
              reportOpen ? (
                <form
                  id='learningbored-report-form'
                  className={learningBoredWorkSurfaceStyles['reportForm']}
                  onSubmit={(event) => {
                    event.preventDefault();
                    void sendFeedback();
                  }}
                >
                  <label className={learningBoredWorkSurfaceStyles['field']}>
                    {_('What needs attention?')}
                    <select
                      ref={reportCategoryRef}
                      disabled={feedbackSubmitting}
                      className={learningBoredWorkSurfaceStyles['select']}
                      value={reportCategory}
                      onChange={(event) =>
                        setReportCategory(event.target.value as LearningBoredFeedbackCategory)
                      }
                    >
                      {!reportCategory && (
                        <option value='' disabled>
                          {_('Choose a reason')}
                        </option>
                      )}
                      {REPORT_CATEGORIES.filter(
                        (category) => category.value !== 'figure_misleading' || pictures.size > 0,
                      ).map((category) => (
                        <option key={category.value} value={category.value}>
                          {_(category.label)}
                        </option>
                      ))}
                    </select>
                  </label>
                  {reportTargets?.length ? (
                    <label className={learningBoredWorkSurfaceStyles['field']}>
                      {_('Which part of the Board?')}
                      <select
                        className={learningBoredWorkSurfaceStyles['select']}
                        value={reportTarget?.id ?? ''}
                        disabled={feedbackSubmitting}
                        aria-describedby={reportTarget ? reportDescriptionId : undefined}
                        required={pictureReport}
                        onChange={(event) => {
                          const id = event.target.value;
                          setReportSelection(id ? { id, figure: pictures.get(id) } : null);
                        }}
                      >
                        <option value='' disabled={pictureReport}>
                          {pictureReport ? _('Choose a picture') : _('Whole Board')}
                        </option>
                        {reportTargets.map((item, index) => (
                          <option key={item.id} value={item.id}>
                            {index + 1}.{' '}
                            {item.provenance === 'scaffold'
                              ? _('Added help')
                              : _('From your passage')}{' '}
                            — {item.label}
                          </option>
                        ))}
                      </select>
                    </label>
                  ) : null}
                  {reportTarget ? (
                    <div
                      id={reportDescriptionId}
                      className={learningBoredWorkSurfaceStyles['outlineItem']}
                      data-provenance={reportTarget.provenance}
                      aria-live='polite'
                    >
                      <strong>{reportTarget.label}</strong>
                      {reportTarget.provenance === 'scaffold' ? (
                        <span className={learningBoredWorkSurfaceStyles['scaffoldMarker']}>
                          {_('Added to help — not from your document')}
                        </span>
                      ) : null}
                      <span className={learningBoredWorkSurfaceStyles['outlineDescription']}>
                        {reportTarget.description}
                      </span>
                    </div>
                  ) : null}
                  <label className={learningBoredWorkSurfaceStyles['field']}>
                    {_('Details (optional)')}
                    <textarea
                      className={learningBoredWorkSurfaceStyles['textarea']}
                      disabled={feedbackSubmitting}
                      maxLength={4_000}
                      value={reportComment}
                      onChange={(event) => setReportComment(event.target.value)}
                    />
                  </label>
                  <button
                    type='submit'
                    className={`${learningBoredWorkSurfaceStyles['primaryButton']} ${learningBoredWorkSurfaceStyles['fullWidth']}`}
                    disabled={feedbackSubmitting || !canSendReport}
                  >
                    <Send aria-hidden='true' />
                    {_('Send report')}
                  </button>
                </form>
              ) : null
            }
            onSourceSpanEnter={onSourceSpanEnter}
            onSourceSpanLeave={onSourceSpanLeave}
            translate={_}
          />

          {feedbackMessage ? (
            <p
              className={`${learningBoredWorkSurfaceStyles['success']} ${learningBoredWorkSurfaceStyles['inlineStatus']}`}
              role='status'
            >
              <Check aria-hidden='true' />
              {feedbackMessage}
            </p>
          ) : null}
          {feedbackError ? (
            <p className={learningBoredWorkSurfaceStyles['error']} role='alert'>
              {feedbackError}
            </p>
          ) : null}
          {themeRefreshError ? (
            <p className={learningBoredWorkSurfaceStyles['error']} role='alert'>
              {themeRefreshError}
            </p>
          ) : null}
          {machine.error ? (
            <p className={learningBoredWorkSurfaceStyles['error']} role='alert'>
              {machine.error}
            </p>
          ) : null}
        </>
      ) : null}

      {status === 'completed' && !machine.board ? (
        completedId && client ? (
          <p role='status'>{_('Loading Board…')}</p>
        ) : (
          <LearningBoredGenerationState
            state={{ kind: 'unavailable', error: machine.error }}
            onRetry={client ? () => dispatch({ type: 'clear_error' }) : undefined}
            translate={_}
          />
        )
      ) : null}
    </LearningBoredWorkSurfaceShell>
  );
};

export default LearningBoredCapturePanel;
