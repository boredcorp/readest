'use client';

import React, { useCallback, useEffect, useId, useReducer, useRef, useState } from 'react';
import { Ellipsis, Trash2 } from 'lucide-react';

import {
  isLearningBoredTerminalStatus,
  type LearningBoredBoardFigure,
  type LearningBoredBoardKind,
  type LearningBoredBoardResult,
  type LearningBoredClient,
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
import LearningBoredBoardWithFeedback from './LearningBoredBoardWithFeedback';
import {
  type LearningBoredPresentationTheme,
  type LearningBoredTranslationFunc,
  useLearningBoredPresentationTheme,
  useLearningBoredTranslation,
} from './presentation/context';
import LearningBoredWorkSurfaceShell, {
  learningBoredWorkSurfaceStyles,
} from './work-surface/LearningBoredWorkSurfaceShell';
import LearningBoredGenerationState from './work-surface/LearningBoredGenerationState';
import {
  isActiveFigureRegeneration,
  LearningBoredFigureReplacementState,
} from './work-surface/LearningBoredFigureSurface';

type PanelOperation = 'creating' | 'cancelling' | 'retrying' | 'rerendering';

function chalkRefusal(error: unknown, _: LearningBoredTranslationFunc) {
  if (!error || typeof error !== 'object' || !('status' in error) || !('code' in error)) return;
  const details =
    'details' in error && error.details && typeof error.details === 'object' ? error.details : {};
  const free = _('Saved Boards and practice are still free.');
  if (error.status === 409 && error.code === 'insufficient_chalk') {
    const balance = 'availableChalk' in details ? details.availableChalk : undefined;
    const required = 'requiredChalk' in details ? details.requiredChalk : undefined;
    const reason =
      typeof balance === 'number' &&
      Number.isSafeInteger(balance) &&
      balance >= 0 &&
      typeof required === 'number' &&
      Number.isSafeInteger(required) &&
      required > 0
        ? _('This Board needs {{required}} Chalk. Your balance is {{balance}} Chalk.', {
            required,
            balance,
          })
        : _('You do not have enough Chalk for this Board. Check your balance in Account.');
    return `${reason} ${free}`;
  }
  if (error.status === 429 && error.code === 'daily_chalk_limit_reached') {
    const reset =
      'resetsAt' in details && typeof details.resetsAt === 'string'
        ? Date.parse(details.resetsAt)
        : NaN;
    const reason = Number.isFinite(reset)
      ? _('You reached the daily Chalk limit. Try again after {{reset}} UTC.', {
          reset: new Date(reset).toISOString().slice(0, 16).replace('T', ' '),
        })
      : _('You reached the daily Chalk limit. Try again after the UTC reset.');
    return `${reason} ${free}`;
  }
  return undefined;
}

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
  recoveryUnavailable?: boolean;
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
    ? translate(
        'This removes the Board and passage from this panel. Your saved study material stays in your account.',
      )
    : translate(
        'This only clears the passage from this panel. It does not cancel submitted work or delete saved study material.',
      );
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
  recoveryUnavailable = false,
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
  const [themeRefreshRevision, setThemeRefreshRevision] = useState(0);
  const [themeRefreshError, setThemeRefreshError] = useState<string | null>(null);
  const [figureRegenerationDraft, setFigureRegenerationDraft] =
    useState<FigureRegenerationDraft | null>(null);
  const [figureRegeneration, setFigureRegeneration] =
    useState<LearningBoredFigureRegenerationSnapshot | null>(null);
  const [figureRegenerationError, setFigureRegenerationError] = useState<string | null>(null);
  const [figureHydrationError, setFigureHydrationError] = useState<string | null>(null);
  const [figureRegenerationSubmitting, setFigureRegenerationSubmitting] = useState(false);
  const [kindRerendering, setKindRerendering] = useState(false);
  const [showScaffold, setShowScaffold] = useState(session.showScaffold);
  const createAttemptRef = useRef<string | null>(null);
  const operationControllerRef = useRef<AbortController | null>(null);
  const projectionControllerRef = useRef<AbortController | null>(null);
  const projectionRequestRef = useRef(0);
  const kindRerenderRequestRef = useRef(0);
  const themeRefreshFailuresRef = useRef({ theme: presentationTheme, count: 0 });
  const figureReplacementTriggerRef = useRef<HTMLButtonElement | null>(null);
  const figureReplacementFocusReturnPendingRef = useRef(false);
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
    } catch (error) {
      if (!controller.signal.aborted) {
        dispatch({
          type: 'operation_failed',
          message:
            chalkRefusal(error, _) ??
            _(
              'We could not confirm the request. Your Board may still finish and use 1 Chalk. Check your connection and try again.',
            ),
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
    } catch (error) {
      dispatch({
        type: 'operation_failed',
        message:
          chalkRefusal(error, _) ??
          _(
            'We could not confirm the retry. Your Board may still finish and use 1 Chalk. Check your connection and try again.',
          ),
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
        machine.operation !== 'creating' &&
        machine.operation !== 'retrying' &&
        (!status || isLearningBoredTerminalStatus(status)) ? (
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
      {recoveryUnavailable ? (
        <p className={learningBoredWorkSurfaceStyles['warning']} role='alert'>
          {status === 'completed'
            ? _(
                'This panel could not be saved on this device. Open your saved Board from your account.',
              )
            : _(
                'This panel could not be saved on this device. Keep it open until the Board finishes. A submitted request can still use Chalk.',
              )}
        </p>
      ) : null}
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
            recoveryUnavailable,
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
          <LearningBoredBoardWithFeedback
            key={machine.board.id}
            client={client}
            generationId={machine.generation?.id}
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
            onSourceSpanEnter={onSourceSpanEnter}
            onSourceSpanLeave={onSourceSpanLeave}
            translate={_}
          />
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
