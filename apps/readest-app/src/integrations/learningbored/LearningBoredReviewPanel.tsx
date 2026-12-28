'use client';

import React, { useCallback, useContext, useEffect, useMemo, useRef, useState } from 'react';
import { BarChart3, BookOpenText, Check, Flag, LoaderCircle, RefreshCw } from 'lucide-react';

import {
  LEARNINGBORED_REVIEW_GRADES,
  type LearningBoredClient,
  type LearningBoredDueReviewItem,
  type LearningBoredFeedbackCategory,
  type LearningBoredReviewAnswer,
  type LearningBoredReviewGrade,
  type LearningBoredReviewQueueSummary,
  type LearningBoredSubmitReviewGradeInput,
} from './client';
import {
  clearLearningBoredReviewGradeOutbox,
  createAccountGradeOutbox,
  createLearningBoredReviewGradeOutboxEntry,
  readLearningBoredReviewGradeOutbox,
  writeLearningBoredReviewGradeOutbox,
  type LearningBoredReviewGradeOutboxClearResult,
  type LearningBoredReviewGradeOutboxEntry,
  type LearningBoredReviewGradeOutboxReadResult,
  type LearningBoredReviewGradeOutboxWriteResult,
} from './review-grade-outbox';
import { StudyAccountContext } from './study-storage';
import { isMissingStudyTarget } from './study-access';
import { subscribeToStudyDocumentRemoval } from './study-document-removal';
import {
  formatLearningBoredCopy,
  type LearningBoredTranslationFunc,
  useLearningBoredTranslation,
} from './presentation/context';
import LearningBoredReviewSurfaceShell, {
  learningBoredReviewSurfaceStyles as styles,
} from './work-surface/LearningBoredReviewSurfaceShell';

const GRADE_LABELS: Record<LearningBoredReviewGrade, string> = {
  again: 'Again',
  hard: 'Hard',
  good: 'Good',
  easy: 'Easy',
};

type PendingAction = 'reveal' | 'grade' | 'suppress' | null;
type GradeRecovery = 'persist' | 'retry' | 'reload' | null;
type GradeSubmissionMode = 'initial' | 'retry-storage' | 'reconcile';
// The outbox is shared by the learner. Only a request from this review can advance its count.
type GradeOrigin = 'current' | 'previous' | 'blocking-unsent';
const REVIEW_PAGE_SIZE = 20;
const MAX_QUEUE_LIMIT = 100;

export interface LearningBoredReviewPanelProps {
  client: LearningBoredClient;
  returnLabel?: string;
  documentId?: string;
  conceptId?: string;
  onClose: () => void;
  onOpenProgress?: (documentId: string) => void;
  outboxStore?: LearningBoredReviewOutboxStore;
}

export interface LearningBoredReviewOutboxStore {
  read: () => LearningBoredReviewGradeOutboxReadResult;
  write: (entry: LearningBoredReviewGradeOutboxEntry) => LearningBoredReviewGradeOutboxWriteResult;
  clear: (clientRequestId: string) => LearningBoredReviewGradeOutboxClearResult;
}

const defaultLearningBoredReviewOutboxStore: LearningBoredReviewOutboxStore = {
  read: readLearningBoredReviewGradeOutbox,
  write: writeLearningBoredReviewGradeOutbox,
  clear: clearLearningBoredReviewGradeOutbox,
};

export type LearningBoredReviewVisualState =
  | 'loading'
  | 'load-error'
  | 'start'
  | 'question'
  | 'selected-choice'
  | 'reveal-request'
  | 'revealed-answer'
  | 'grading'
  | 'pending-outbox'
  | 'rejection-recovery'
  | 'suppression'
  | 'continuation'
  | 'empty'
  | 'completion';

export interface LearningBoredReviewRecoveryView {
  message: string;
  action: 'retry-grade' | 'reload-review' | null;
  actionDisabled: boolean;
}

interface LearningBoredReviewScreenBase {
  recovery: LearningBoredReviewRecoveryView | null;
}

export type LearningBoredReviewScreen =
  | ({ kind: 'loading' } & LearningBoredReviewScreenBase)
  | ({ kind: 'retired' } & LearningBoredReviewScreenBase)
  | ({ kind: 'load-error'; message: string } & LearningBoredReviewScreenBase)
  | ({
      kind: 'start';
      remainingCount: number;
      reviewedToday: number;
      dailyTarget: number;
      hasItems: boolean;
      continuationExhausted: boolean;
      beginBlocked: boolean;
    } & LearningBoredReviewScreenBase)
  | ({
      kind: 'summary';
      mode: 'continuation' | 'empty' | 'completion';
      remainingCount: number;
      reviewedCount: number;
      removedCount: number;
      documentId?: string;
      canOpenProgress: boolean;
    } & LearningBoredReviewScreenBase)
  | ({
      kind: 'question';
      item: LearningBoredDueReviewItem;
      questionNumber: number;
      totalQuestions: number;
      selectedOptionId: string | null;
      controlsDisabled: boolean;
      answer?: never;
    } & LearningBoredReviewScreenBase)
  | ({
      kind: 'revealed';
      item: LearningBoredDueReviewItem;
      questionNumber: number;
      totalQuestions: number;
      selectedOptionId: string | null;
      controlsDisabled: boolean;
      answer: LearningBoredReviewAnswer;
    } & LearningBoredReviewScreenBase);

export interface LearningBoredReviewViewState {
  subtitle: string;
  visualState: LearningBoredReviewVisualState;
  statusMessage: string;
  screen: LearningBoredReviewScreen;
}

export interface LearningBoredReviewPresentationActions {
  onBegin: () => void;
  onTryAgain: () => void;
  onContinue: () => void;
  onReveal: () => void;
  onSelectOption: (optionId: string) => void;
  onGrade: (grade: LearningBoredReviewGrade) => void;
  onSuppress: (
    category: Extract<LearningBoredFeedbackCategory, 'ambiguous_question' | 'bad_distractor'>,
  ) => void;
  onRetryGrade: () => void;
  onReloadReview: () => void;
  onClose: () => void;
  onOpenProgress?: (documentId: string) => void;
}

export interface LearningBoredReviewPresentationProps {
  viewState: LearningBoredReviewViewState;
  returnLabel?: string;
  actions: LearningBoredReviewPresentationActions;
  translate?: LearningBoredTranslationFunc;
  questionRef?: React.RefObject<HTMLHeadingElement | null>;
  answerRef?: React.RefObject<HTMLElement | null>;
}

function formatInterval(seconds: number, days: number): string {
  if (seconds < 60) return `${seconds} sec`;
  if (seconds < 3_600) return `${Math.max(1, Math.round(seconds / 60))} min`;
  if (seconds < 86_400) return `${Math.max(1, Math.round(seconds / 3_600))} hr`;
  if (days < 365) return `${Math.max(1, days)} ${days === 1 ? 'day' : 'days'}`;
  const years = Math.max(1, Math.round(days / 365));
  return `${years} ${years === 1 ? 'year' : 'years'}`;
}

function sourceLocation(item: LearningBoredDueReviewItem): string {
  return [item.source.documentTitle, item.source.chapter, item.source.pageLabel]
    .filter((part): part is string => Boolean(part?.trim()))
    .join(' · ');
}

function createReviewRequestId(): string {
  if (typeof globalThis.crypto?.randomUUID === 'function') {
    return globalThis.crypto.randomUUID();
  }
  return `reader-review-${Date.now()}-${Math.random().toString(36).slice(2)}`;
}

function reviewRejection(error: unknown): 'removed' | 'invalid' | null {
  // A session challenge or a proxy error cannot settle the original request.
  if (isMissingStudyTarget(error)) return 'removed';
  if (!error || typeof error !== 'object' || !('status' in error) || !('code' in error))
    return null;
  return error.status === 400 && error.code === 'invalid_request' ? 'invalid' : null;
}

const REVIEW_STATE_LABELS: Record<LearningBoredReviewVisualState, string> = {
  loading: 'Loading review',
  'load-error': 'Review unavailable',
  start: 'Review ready',
  question: 'Question',
  'selected-choice': 'Choice selected',
  'reveal-request': 'Revealing answer',
  'revealed-answer': 'Answer revealed',
  grading: 'Saving grade',
  'pending-outbox': 'Grade awaiting confirmation',
  'rejection-recovery': 'Action needed',
  suppression: 'Removing question',
  continuation: 'More questions',
  empty: 'No validated questions',
  completion: 'Review complete',
};

function ReviewRecoveryNotice({
  recovery,
  actions,
  translate,
}: {
  recovery: LearningBoredReviewRecoveryView | null;
  actions: LearningBoredReviewPresentationActions;
  translate: LearningBoredTranslationFunc;
}) {
  if (!recovery) return null;

  return (
    <div className={styles['recovery']} role='alert'>
      <p>{recovery.message}</p>
      {recovery.action === 'retry-grade' ? (
        <button
          type='button'
          className={`${styles['secondaryButton']} ${styles['recoveryAction']}`}
          disabled={recovery.actionDisabled}
          onClick={actions.onRetryGrade}
        >
          <RefreshCw className={styles['buttonIcon']} aria-hidden='true' />
          {translate('Retry grade')}
        </button>
      ) : null}
      {recovery.action === 'reload-review' ? (
        <button
          type='button'
          className={`${styles['secondaryButton']} ${styles['recoveryAction']}`}
          disabled={recovery.actionDisabled}
          onClick={actions.onReloadReview}
        >
          <RefreshCw className={styles['buttonIcon']} aria-hidden='true' />
          {translate('Reload review')}
        </button>
      ) : null}
    </div>
  );
}

/**
 * Data-only production Review surface. The discriminated screen union makes answer data impossible
 * to supply for the pre-reveal `question` screen, so deterministic previews can mount real states
 * without weakening the controller's deliberate-reveal boundary.
 */
export function LearningBoredReviewPresentation({
  viewState,
  returnLabel,
  actions,
  translate = formatLearningBoredCopy,
  questionRef,
  answerRef,
}: LearningBoredReviewPresentationProps) {
  const { screen, visualState } = viewState;
  const stateLabel = translate(REVIEW_STATE_LABELS[visualState]);
  const busy =
    visualState === 'loading' ||
    visualState === 'reveal-request' ||
    visualState === 'grading' ||
    visualState === 'suppression';

  let content: React.ReactNode;
  if (screen.kind === 'loading') {
    content = (
      <div className={styles['centerState']} role='status'>
        <LoaderCircle className={styles['spinner']} aria-hidden='true' />
        <p className={styles['description']}>{translate('Loading your review queue…')}</p>
      </div>
    );
  } else if (screen.kind === 'retired') {
    content = (
      <section className={styles['centerState']}>
        <ReviewRecoveryNotice recovery={screen.recovery} actions={actions} translate={translate} />
      </section>
    );
  } else if (screen.kind === 'load-error') {
    content = (
      <section className={styles['centerState']}>
        <span className={styles['stateMarker']}>{stateLabel}</span>
        <p className={styles['description']} role='alert'>
          {screen.message}
        </p>
        <ReviewRecoveryNotice recovery={screen.recovery} actions={actions} translate={translate} />
        <button
          type='button'
          className={`${styles['secondaryButton']} ${styles['startAction']}`}
          disabled={busy}
          onClick={actions.onTryAgain}
        >
          <RefreshCw className={styles['buttonIcon']} aria-hidden='true' />
          {translate('Try again')}
        </button>
      </section>
    );
  } else if (screen.kind === 'start') {
    content = (
      <section className={styles['startState']}>
        <div>
          <span className={styles['stateMarker']}>{stateLabel}</span>
          <h2 className={styles['title']}>
            {screen.remainingCount === 1
              ? translate('1 question is due now.')
              : translate('{{count}} questions are due now.', { count: screen.remainingCount })}
          </h2>
          <p className={styles['description']}>
            {translate(
              'Try to answer from memory. Then reveal the answer, check the passage and decide how well you remembered it.',
            )}
          </p>
          <div className={styles['metrics']}>
            <div className={styles['metric']}>
              <strong className={styles['metricValue']}>{screen.reviewedToday}</strong>
              <span className={styles['metricLabel']}>{translate('Reviewed today')}</span>
            </div>
            <div className={styles['metric']}>
              <strong className={styles['metricValue']}>{screen.dailyTarget}</strong>
              <span className={styles['metricLabel']}>{translate('Daily target')}</span>
            </div>
          </div>
          {screen.continuationExhausted && !screen.hasItems ? (
            <p className={styles['description']}>
              {translate(
                'No validated questions are available from the remaining queue right now.',
              )}
            </p>
          ) : null}
          <ReviewRecoveryNotice
            recovery={screen.recovery}
            actions={actions}
            translate={translate}
          />
        </div>
        <button
          type='button'
          className={`${styles['primaryButton']} ${styles['fullWidth']} ${styles['startAction']}`}
          disabled={screen.beginBlocked}
          onClick={actions.onBegin}
        >
          {screen.beginBlocked && screen.hasItems
            ? translate('Confirm the pending grade first')
            : screen.hasItems
              ? translate('Begin review')
              : translate('Nothing available right now')}
        </button>
      </section>
    );
  } else if (screen.kind === 'summary') {
    const continuing = screen.mode === 'continuation';
    const unavailable = screen.mode === 'empty';
    content = (
      <section className={styles['centerState']}>
        {continuing ? (
          <RefreshCw className={styles['stateIcon']} aria-hidden='true' />
        ) : (
          <Check className={styles['stateIcon']} aria-hidden='true' />
        )}
        <span className={styles['stateMarker']}>{stateLabel}</span>
        <h2 className={styles['title']}>
          {continuing
            ? translate('More questions are available')
            : unavailable
              ? translate('No validated questions are due')
              : translate('Review complete')}
        </h2>
        <p className={styles['description']}>
          {unavailable
            ? translate(
                `${screen.reviewedCount} reviewed. No more validated questions are available from the remaining queue right now.`,
              )
            : translate(
                `${screen.reviewedCount} reviewed${screen.removedCount > 0 ? `, ${screen.removedCount} removed` : ''}. ${screen.remainingCount} remain.`,
              )}
        </p>
        <ReviewRecoveryNotice recovery={screen.recovery} actions={actions} translate={translate} />
        {continuing ? (
          <button
            type='button'
            className={`${styles['primaryButton']} ${styles['startAction']}`}
            disabled={
              busy || visualState === 'pending-outbox' || visualState === 'rejection-recovery'
            }
            onClick={actions.onContinue}
          >
            {translate(`Continue review — ${screen.remainingCount} remaining`)}
          </button>
        ) : (
          <div className={styles['buttonRow']}>
            {screen.documentId && screen.canOpenProgress && actions.onOpenProgress ? (
              <button
                type='button'
                className={styles['secondaryButton']}
                onClick={() => actions.onOpenProgress?.(screen.documentId!)}
              >
                <BarChart3 className={styles['buttonIcon']} aria-hidden='true' />
                {translate('View progress')}
              </button>
            ) : null}
            <button type='button' className={styles['primaryButton']} onClick={actions.onClose}>
              {returnLabel ?? translate('Return to reading')}
            </button>
          </div>
        )}
      </section>
    );
  } else {
    const answer = screen.kind === 'revealed' ? screen.answer : null;
    const source = sourceLocation(screen.item);
    content = (
      <>
        <div
          aria-label={translate('Review question and answer')}
          className={styles['questionScroll']}
          role='region'
          tabIndex={0}
        >
          <div className={styles['questionMeta']}>
            <span>
              {translate(`Question ${screen.questionNumber} of ${screen.totalQuestions}`)}
            </span>
            <span className={styles['questionState']}>{stateLabel}</span>
            <span className={styles['sourceLocation']}>{source}</span>
          </div>

          <article className={styles['questionPlane']}>
            <h2 ref={questionRef} tabIndex={-1} className={styles['questionHeading']}>
              {screen.item.recallItem.stem}
            </h2>

            {screen.item.recallItem.options ? (
              <fieldset
                className={styles['choices']}
                disabled={answer !== null || screen.controlsDisabled}
              >
                <legend className='sr-only'>{translate('Choose an answer')}</legend>
                {screen.item.recallItem.options.map((option) => (
                  <label key={option.id} className={styles['choice']}>
                    <input
                      type='radio'
                      name={`review-answer-${screen.item.recallItem.id}`}
                      value={option.id}
                      checked={screen.selectedOptionId === option.id}
                      onChange={() => actions.onSelectOption(option.id)}
                    />
                    <span>{option.text}</span>
                  </label>
                ))}
              </fieldset>
            ) : null}
          </article>

          {!answer ? (
            <button
              type='button'
              data-review-reveal
              aria-keyshortcuts='Space'
              className={`${styles['primaryButton']} ${styles['fullWidth']} ${styles['revealButton']}`}
              disabled={screen.controlsDisabled}
              onClick={actions.onReveal}
            >
              {visualState === 'reveal-request'
                ? translate('Revealing…')
                : translate('Reveal answer')}
              <span className={styles['shortcut']}>{translate('Space')}</span>
            </button>
          ) : (
            <div className={styles['revealedStack']}>
              <section ref={answerRef} tabIndex={-1} className={styles['answerSection']}>
                <p className={styles['answerLabel']}>{translate('Answer')}</p>
                <p className={styles['answerText']}>{answer.answer}</p>
                <p className={styles['answerExplanation']}>{answer.explanation}</p>
              </section>

              <section className={styles['sourceAnchor']}>
                <h3 className={styles['sourceHeading']}>
                  <BookOpenText className={styles['sourceIcon']} aria-hidden='true' />
                  {translate('Source anchor')}
                </h3>
                <p className={styles['sourceMeta']}>
                  {[answer.anchor.title, answer.anchor.chapter, answer.anchor.pageLabel]
                    .filter((part): part is string => Boolean(part?.trim()))
                    .join(' · ')}
                </p>
                <blockquote className={styles['sourceQuote']}>
                  {answer.anchor.sourceText}
                </blockquote>
              </section>

              {answer.optionRationales.length > 0 ? (
                <section aria-labelledby='review-rationales-heading'>
                  <h3 id='review-rationales-heading' className={styles['sectionHeading']}>
                    {translate('Why each choice works or does not')}
                  </h3>
                  <ul className={styles['rationaleList']}>
                    {answer.optionRationales.map((option) => (
                      <li key={option.id} className={styles['rationaleItem']}>
                        <p className={styles['rationaleTitle']}>
                          {option.text}{' '}
                          {screen.selectedOptionId === option.id ? translate('— your choice') : ''}
                        </p>
                        <p className={styles['rationaleCopy']}>
                          <span className={styles['rationaleResult']}>
                            {option.isCorrect ? translate('Correct.') : translate('Not correct.')}
                          </span>{' '}
                          {option.rationale}
                        </p>
                      </li>
                    ))}
                  </ul>
                </section>
              ) : null}

              {answer.rubric ? (
                <section aria-labelledby='review-rubric-heading'>
                  <h3 id='review-rubric-heading' className={styles['sectionHeading']}>
                    {translate('A complete answer includes')}
                  </h3>
                  <ul className={styles['rubricList']}>
                    {answer.rubric.map((point) => (
                      <li key={point}>{point}</li>
                    ))}
                  </ul>
                </section>
              ) : null}
            </div>
          )}

          <div className={styles['removeRow']}>
            <span className={styles['removeLabel']}>
              <Flag className={styles['flagIcon']} aria-hidden='true' />
              {translate('Remove this question:')}
            </span>
            <button
              type='button'
              className={styles['textButton']}
              disabled={screen.controlsDisabled}
              onClick={() => actions.onSuppress('ambiguous_question')}
            >
              {translate('Ambiguous')}
            </button>
            {screen.item.recallItem.kind === 'multiple_choice' ? (
              <button
                type='button'
                className={styles['textButton']}
                disabled={screen.controlsDisabled}
                onClick={() => actions.onSuppress('bad_distractor')}
              >
                {translate('Bad choice')}
              </button>
            ) : null}
          </div>

          <ReviewRecoveryNotice
            recovery={screen.recovery}
            actions={actions}
            translate={translate}
          />
        </div>

        {answer ? (
          <footer className={styles['gradeFooter']}>
            <p className={styles['gradePrompt']}>
              {translate('How well did you recall it? Use keys 1–4.')}
            </p>
            <fieldset className={styles['gradeGrid']}>
              <legend className='sr-only'>{translate('Recall grade')}</legend>
              {LEARNINGBORED_REVIEW_GRADES.map((value, index) => {
                const preview = screen.item.intervalPreviews[value];
                const interval = formatInterval(preview.intervalSeconds, preview.intervalDays);
                return (
                  <button
                    key={value}
                    type='button'
                    aria-keyshortcuts={String(index + 1)}
                    aria-label={translate(`${GRADE_LABELS[value]}, next review ${interval}`)}
                    className={styles['gradeButton']}
                    disabled={screen.controlsDisabled}
                    onClick={() => actions.onGrade(value)}
                  >
                    <span className={styles['gradeName']}>
                      {translate(GRADE_LABELS[value])}
                      <kbd className={styles['key']}>{index + 1}</kbd>
                    </span>
                    <span className={styles['interval']}>{interval}</span>
                  </button>
                );
              })}
            </fieldset>
          </footer>
        ) : null}
      </>
    );
  }

  return (
    <LearningBoredReviewSurfaceShell
      subtitle={viewState.subtitle}
      state={visualState}
      busy={busy}
      statusMessage={viewState.statusMessage}
      onClose={actions.onClose}
      translate={translate}
    >
      {content}
    </LearningBoredReviewSurfaceShell>
  );
}

const LearningBoredReviewPanel: React.FC<LearningBoredReviewPanelProps> = ({
  client,
  returnLabel,
  documentId,
  conceptId,
  onClose,
  onOpenProgress,
  outboxStore: suppliedStore,
}) => {
  const _ = useLearningBoredTranslation();
  const account = useContext(StudyAccountContext);
  const pendingGradeRef = useRef<LearningBoredReviewGradeOutboxEntry | null>(null);
  // Both entry points must reconcile exactly the same learner's saved grade.
  const outboxStore = useMemo(() => {
    if (suppliedStore) return suppliedStore;
    if (!account) return defaultLearningBoredReviewOutboxStore;
    return createAccountGradeOutbox(account.storage, (entry) => pendingGradeRef.current === entry);
  }, [account, suppliedStore]);
  const [items, setItems] = useState<LearningBoredDueReviewItem[]>([]);
  const [queue, setQueue] = useState<LearningBoredReviewQueueSummary | null>(null);
  const [sessionPlannedCount, setSessionPlannedCount] = useState(0);
  const [reviewedCount, setReviewedCount] = useState(0);
  const [removedCount, setRemovedCount] = useState(0);
  const [continuationExhausted, setContinuationExhausted] = useState(false);
  const [loading, setLoading] = useState(true);
  const [started, setStarted] = useState(false);
  const [answer, setAnswer] = useState<LearningBoredReviewAnswer | null>(null);
  const [selectedOptionId, setSelectedOptionId] = useState<string | null>(null);
  const [pendingAction, setPendingAction] = useState<PendingAction>(null);
  const [pendingGrade, setPendingGrade] = useState<LearningBoredReviewGradeOutboxEntry | null>(
    null,
  );
  const [gradeRecovery, setGradeRecovery] = useState<GradeRecovery>(null);
  const [error, setError] = useState<string | null>(null);
  const [statusMessage, setStatusMessage] = useState('');
  const translateRef = useRef(_);
  translateRef.current = _;
  const pendingActionRef = useRef<PendingAction>(null);
  const reviewSignal = useRef<AbortSignal | null>(null);
  const excludedQuestions = useRef(new Set<string>());
  const gradeOrigin = useRef<GradeOrigin>('previous');
  const shownAtRef = useRef(Date.now());
  const questionRef = useRef<HTMLHeadingElement>(null);
  const answerRef = useRef<HTMLElement>(null);

  const current = items[0] ?? null;

  const startAction = useCallback((action: Exclude<PendingAction, null>): boolean => {
    if (pendingActionRef.current !== null) return false;
    pendingActionRef.current = action;
    setPendingAction(action);
    return true;
  }, []);

  const finishAction = useCallback(() => {
    pendingActionRef.current = null;
    setPendingAction(null);
  }, []);

  const holdPendingGrade = useCallback(
    (entry: LearningBoredReviewGradeOutboxEntry, origin: GradeOrigin) => {
      pendingGradeRef.current = entry;
      gradeOrigin.current = origin;
      setPendingGrade(entry);
    },
    [],
  );

  const releasePendingGrade = useCallback(() => {
    pendingGradeRef.current = null;
    setPendingGrade(null);
  }, []);

  const gradeIsCurrent = useCallback(
    (entry: LearningBoredReviewGradeOutboxEntry, signal: AbortSignal | null) =>
      !signal?.aborted && pendingGradeRef.current === entry && (!account || account.isCurrent()),
    [account],
  );

  const forgetRetiredGrade = useCallback(() => {
    releasePendingGrade();
    setGradeRecovery(null);
    setError(null);
  }, [releasePendingGrade]);

  useEffect(() => {
    if (!account) return;
    return subscribeToStudyDocumentRemoval(account, (matches) => {
      // The visible book and the owner of the saved grade can be different.
      const entry = pendingGradeRef.current;
      if (entry && matches('', entry.occurrence.documentId)) forgetRetiredGrade();
    });
  }, [account, forgetRetiredGrade]);

  const holdConflictingGrade = useCallback(
    (entry: LearningBoredReviewGradeOutboxEntry, blocked = false) => {
      holdPendingGrade(entry, blocked ? 'blocking-unsent' : 'previous');
      setGradeRecovery('retry');
      setError(
        blocked
          ? translateRef.current(
              'This grade was not sent. Retry the previous grade before grading this question.',
            )
          : translateRef.current(
              'A previous grade is still awaiting confirmation. Confirm it before grading another question.',
            ),
      );
    },
    [holdPendingGrade],
  );

  const loadQueue = useCallback(
    async (options: { resetProgress?: boolean } = {}) => {
      const signal = reviewSignal.current ?? undefined;
      setLoading(true);
      // Reconciliation can advance the current occurrence. Retire it before
      // fetching so a failed refresh cannot expose it again via shortcuts.
      setItems([]);
      try {
        const result = await client.getNextReviewItems(
          {
            // A failed report may leave every disputed item at the front of the queue.
            limit: Math.min(MAX_QUEUE_LIMIT, REVIEW_PAGE_SIZE + excludedQuestions.current.size),
            ...(documentId ? { documentId } : {}),
            ...(conceptId ? { conceptId } : {}),
          },
          { signal },
        );
        if (signal?.aborted) return;
        const summary = { ...result.queue };
        const available = result.items.filter((item) => {
          if (!excludedQuestions.current.has(item.recallItem.id)) return true;
          // Subtract only exclusions still present in this response. The API
          // already discounts successfully suppressed items from its totals.
          if (item.reviewState.state === 'new' && item.reviewState.dueAt === null) {
            summary.newAvailable = Math.max(0, summary.newAvailable - 1);
          } else {
            summary.dueNow = Math.max(0, summary.dueNow - 1);
            summary.dueToday = Math.max(0, summary.dueToday - 1);
          }
          return false;
        });
        const page = available.slice(0, REVIEW_PAGE_SIZE);
        setItems(page);
        setQueue(summary);
        const potentialCount = summary.dueNow + summary.newAvailable;
        setContinuationExhausted(page.length === 0 && potentialCount > 0);
        if (options.resetProgress) {
          setReviewedCount(0);
          setRemovedCount(0);
          setSessionPlannedCount(Math.max(page.length, potentialCount));
        } else {
          setSessionPlannedCount((count) => Math.max(count, page.length));
        }
      } catch {
        // A queue failure is independent of any pending grade recovery.
        if (!signal?.aborted) setQueue(null);
      } finally {
        if (!signal?.aborted) setLoading(false);
      }
    },
    [client, conceptId, documentId],
  );

  useEffect(() => {
    if (!started || !current || answer) return;
    shownAtRef.current = Date.now();
    requestAnimationFrame(() => questionRef.current?.focus());
  }, [answer, current, started]);

  useEffect(() => {
    if (!answer) return;
    const frame = requestAnimationFrame(() => answerRef.current?.focus());
    return () => cancelAnimationFrame(frame);
  }, [answer]);

  const advancePast = useCallback((recallItemId: string) => {
    setItems((currentItems) => currentItems.filter((item) => item.recallItem.id !== recallItemId));
    setAnswer(null);
    setSelectedOptionId(null);
    setGradeRecovery(null);
  }, []);

  const retireQuestion = useCallback((recallItemId: string) => {
    // The entire document may have been deleted. Discard its cached page
    // before waiting for storage or allowing another keyboard action.
    excludedQuestions.current.add(recallItemId);
    setItems([]);
    setAnswer(null);
    setSelectedOptionId(null);
    setStatusMessage('');
    setGradeRecovery('reload');
    setError(
      translateRef.current(
        'This question is no longer available. Reload the queue before continuing.',
      ),
    );
  }, []);

  const reveal = useCallback(async () => {
    if (!current || answer || pendingGradeRef.current || !startAction('reveal')) return;
    const recallItemId = current.recallItem.id;
    setError(null);
    try {
      const revealed = await client.revealReviewItem(recallItemId);
      if (revealed.recallItemId !== recallItemId) {
        throw new Error('The revealed answer did not match the current recall item.');
      }
      setAnswer(revealed.answer);
      setStatusMessage(_('Answer revealed. Choose a grade from 1 to 4.'));
    } catch (error) {
      if (isMissingStudyTarget(error)) retireQuestion(recallItemId);
      else setError(_('The answer could not be revealed. Please try again.'));
    } finally {
      finishAction();
    }
  }, [_, answer, client, current, finishAction, retireQuestion, startAction]);

  const submitGrade = useCallback(
    async (entry: LearningBoredReviewGradeOutboxEntry, mode: GradeSubmissionMode) => {
      if (!startAction('grade')) return;
      const signal = reviewSignal.current;
      const origin = gradeOrigin.current;
      const keepAnswer =
        origin === 'blocking-unsent' && current?.recallItem.id !== entry.request.recallItemId;
      setError(null);
      setGradeRecovery(null);
      try {
        // Delivery describes this attempt. Never persist it in the retry-stable grade.
        const result = await client.submitReviewGrade({
          ...entry.request,
          delivery: mode === 'initial' ? 'interactive' : 'recovered',
        });
        if (
          result.clientRequestId !== entry.request.clientRequestId ||
          result.recallItemId !== entry.request.recallItemId ||
          result.grade !== entry.request.grade
        ) {
          throw new Error('The grade response did not match the submitted request.');
        }
        const cleared = await outboxStore.clear(entry.request.clientRequestId);
        if (!gradeIsCurrent(entry, signal)) return;
        if (cleared.status === 'unavailable') {
          setGradeRecovery('retry');
          setError(
            _(
              'Your grade was saved, but its local safety record could not be cleared. Retry before grading another question.',
            ),
          );
          return;
        }

        // A different tab can reserve its next grade before this receipt is
        // cleared. Count our confirmed request once and leave theirs intact.
        if (origin !== 'current') {
          if (cleared.status === 'conflict') return holdConflictingGrade(cleared.entry, keepAnswer);
          releasePendingGrade();
          // A different question was waiting for this reservation. Its answer and
          // choice are still valid. The learner must submit their own grade again.
          if (keepAnswer) {
            setStatusMessage(_('Your previous grade was confirmed. Grade this question again.'));
            return;
          }
          // The previous request may have advanced this same question.
          setStatusMessage(_('Your previous grade was confirmed.'));
          setAnswer(null);
          setSelectedOptionId(null);
          await loadQueue();
          return;
        }
        if (cleared.status === 'cleared') releasePendingGrade();
        setReviewedCount((count) => count + 1);
        const wasNew = entry.occurrence.state === 'new' && entry.occurrence.dueAt === null;
        const dueNowAfter = Math.max(0, (queue?.dueNow ?? 0) - (wasNew ? 0 : 1));
        const newAvailableAfter = Math.max(0, (queue?.newAvailable ?? 0) - (wasNew ? 1 : 0));
        const remainingAfter = dueNowAfter + newAvailableAfter;
        const gradeLabel = GRADE_LABELS[entry.request.grade];
        setStatusMessage(
          _(
            items.length > 1
              ? `${gradeLabel} recorded. Next question.`
              : remainingAfter > 0
                ? `${gradeLabel} recorded. More questions are ready.`
                : `${gradeLabel} recorded. Review complete.`,
          ),
        );
        if (mode === 'reconcile' && cleared.status === 'cleared') {
          setAnswer(null);
          setSelectedOptionId(null);
          await loadQueue();
          return;
        }

        setQueue((currentQueue) => {
          if (!currentQueue) return currentQueue;
          return {
            ...currentQueue,
            dueNow: Math.max(0, currentQueue.dueNow - (wasNew ? 0 : 1)),
            dueToday: Math.max(0, currentQueue.dueToday - (wasNew ? 0 : 1)),
            newAvailable: Math.max(0, currentQueue.newAvailable - (wasNew ? 1 : 0)),
            reviewedToday: currentQueue.reviewedToday + 1,
          };
        });
        advancePast(entry.request.recallItemId);
        if (cleared.status === 'conflict') holdConflictingGrade(cleared.entry);
      } catch (gradeError) {
        if (!gradeIsCurrent(entry, signal)) return;
        if (gradeError instanceof Error && gradeError.name === 'AbortError') return;
        const rejection = reviewRejection(gradeError);
        if (rejection) {
          const removed =
            rejection === 'removed' && current?.recallItem.id === entry.request.recallItemId;
          if (removed) retireQuestion(entry.request.recallItemId);
          const cleared = await outboxStore.clear(entry.request.clientRequestId);
          if (!gradeIsCurrent(entry, signal)) return;
          if (cleared.status === 'conflict') return holdConflictingGrade(cleared.entry, keepAnswer);
          if (cleared.status === 'cleared') {
            releasePendingGrade();
            if (keepAnswer) {
              setError(_('Your previous grade could not be applied. Grade this question again.'));
              return;
            }
          }
          if (removed) return;
          setGradeRecovery('reload');
          setError(
            _(
              'This question changed or is no longer available. Reload the queue before continuing.',
            ),
          );
        } else {
          setGradeRecovery('retry');
          setError(
            _(
              'That grade may not have reached LearningBored. Retry uses the same request so it cannot be counted twice.',
            ),
          );
        }
      } finally {
        finishAction();
      }
    },
    [
      _,
      advancePast,
      client,
      current?.recallItem.id,
      finishAction,
      gradeIsCurrent,
      holdConflictingGrade,
      items.length,
      loadQueue,
      outboxStore,
      queue?.dueNow,
      queue?.newAvailable,
      releasePendingGrade,
      retireQuestion,
      startAction,
    ],
  );

  const grade = useCallback(
    async (value: LearningBoredReviewGrade) => {
      if (
        !current ||
        !answer ||
        pendingActionRef.current !== null ||
        pendingGradeRef.current ||
        gradeRecovery !== null
      ) {
        return;
      }
      const input: LearningBoredSubmitReviewGradeInput = {
        clientRequestId: createReviewRequestId(),
        recallItemId: current.recallItem.id,
        reviewOccurrence: {
          state: current.reviewState.state,
          dueAt: current.reviewState.dueAt,
          reps: current.reviewState.reps,
          lapses: current.reviewState.lapses,
        },
        grade: value,
        elapsedMs: Math.min(86_400_000, Math.max(0, Date.now() - shownAtRef.current)),
        ...(selectedOptionId ? { answeredOptionId: selectedOptionId } : {}),
      };
      const entry = createLearningBoredReviewGradeOutboxEntry(current, documentId, input);
      holdPendingGrade(entry, 'current');
      const signal = reviewSignal.current;
      const reservation = outboxStore.write(entry);
      const stored = reservation instanceof Promise ? await reservation : reservation;
      if (!gradeIsCurrent(entry, signal)) return;
      if (stored.status === 'stored') {
        void submitGrade(entry, 'initial');
        return;
      }
      if (stored.status === 'conflict') {
        return holdConflictingGrade(stored.entry, true);
      }
      setGradeRecovery('persist');
      setError(
        _(
          'This grade was not sent because its retry-safe local record could not be saved. Retry when local storage is available.',
        ),
      );
    },
    [
      _,
      answer,
      current,
      documentId,
      gradeIsCurrent,
      gradeRecovery,
      holdConflictingGrade,
      holdPendingGrade,
      outboxStore,
      selectedOptionId,
      submitGrade,
    ],
  );

  const suppress = useCallback(
    (category: Extract<LearningBoredFeedbackCategory, 'ambiguous_question' | 'bad_distractor'>) => {
      if (
        !current ||
        pendingGradeRef.current ||
        gradeRecovery !== null ||
        !startAction('suppress')
      ) {
        return;
      }
      const recallItemId = current.recallItem.id;
      excludedQuestions.current.add(recallItemId);
      const wasNew = current.reviewState.state === 'new' && current.reviewState.dueAt === null;
      const dueNowAfter = Math.max(0, (queue?.dueNow ?? 0) - (wasNew ? 0 : 1));
      const newAvailableAfter = Math.max(0, (queue?.newAvailable ?? 0) - (wasNew ? 1 : 0));
      const remainingAfter = dueNowAfter + newAvailableAfter;
      setError(null);
      setQueue((currentQueue) =>
        currentQueue
          ? {
              ...currentQueue,
              dueNow: Math.max(0, currentQueue.dueNow - (wasNew ? 0 : 1)),
              dueToday: Math.max(0, currentQueue.dueToday - (wasNew ? 0 : 1)),
              newAvailable: Math.max(0, currentQueue.newAvailable - (wasNew ? 1 : 0)),
            }
          : currentQueue,
      );
      setRemovedCount((count) => count + 1);
      setStatusMessage(
        _(
          items.length > 1
            ? 'Question removed. Next question.'
            : remainingAfter > 0
              ? 'Question removed. More questions are ready.'
              : 'Question removed. Review complete.',
        ),
      );
      advancePast(recallItemId);
      void client
        .submitFeedback({ recallItemId, category, suppressItem: true })
        .catch(() =>
          setError(
            _(
              'The question was removed from this session, but LearningBored could not confirm suppression.',
            ),
          ),
        )
        .finally(finishAction);
    },
    [
      _,
      advancePast,
      client,
      current,
      finishAction,
      gradeRecovery,
      items.length,
      queue?.dueNow,
      queue?.newAvailable,
      startAction,
    ],
  );

  useEffect(() => {
    if (!started || !current) return;
    const handleShortcut = (event: KeyboardEvent) => {
      if (
        event.repeat ||
        event.altKey ||
        event.ctrlKey ||
        event.metaKey ||
        pendingAction !== null
      ) {
        return;
      }
      const target = event.target instanceof HTMLElement ? event.target : null;
      if (target?.matches('input, select, textarea, [contenteditable="true"]')) return;

      if (!answer && event.code === 'Space') {
        if (target?.closest('button:not([data-review-reveal])')) return;
        event.preventDefault();
        void reveal();
        return;
      }

      if (answer && /^[1-4]$/u.test(event.key)) {
        event.preventDefault();
        const value = LEARNINGBORED_REVIEW_GRADES[Number(event.key) - 1];
        if (value) grade(value);
      }
    };
    window.addEventListener('keydown', handleShortcut);
    return () => window.removeEventListener('keydown', handleShortcut);
  }, [answer, current, grade, pendingAction, reveal, started]);

  const completedCount = reviewedCount + removedCount;
  const remainingCount = Math.max(0, (queue?.dueNow ?? 0) + (queue?.newAvailable ?? 0));

  const retryPendingGrade = useCallback(async () => {
    const entry = pendingGradeRef.current;
    if (!entry || !startAction('grade')) return;
    const signal = reviewSignal.current;
    if (entry.expiresAt <= Date.now()) {
      const cleared = await outboxStore.clear(entry.request.clientRequestId);
      finishAction();
      if (!gradeIsCurrent(entry, signal)) return;
      if (cleared.status === 'conflict') {
        return holdConflictingGrade(cleared.entry);
      }
      if (cleared.status === 'unavailable') {
        setError(
          _(
            'The expired local grade safety record could not be cleared. Try again before continuing.',
          ),
        );
        return;
      }
      releasePendingGrade();
      setGradeRecovery('reload');
      setError(_('The pending grade expired. Reload the queue before continuing.'));
      return;
    }

    const reservation =
      gradeRecovery !== 'persist' && 'confirm' in outboxStore
        ? outboxStore.confirm(entry)
        : outboxStore.write(entry);
    const stored = reservation instanceof Promise ? await reservation : reservation;
    finishAction();
    if (!gradeIsCurrent(entry, signal)) return;
    if (stored.status === 'cleared') {
      forgetRetiredGrade();
      if (!documentId || documentId === entry.occurrence.documentId) {
        setAnswer(null);
        setSelectedOptionId(null);
        await loadQueue();
      }
      return;
    }
    if (stored.status === 'unavailable') {
      setError(
        _(
          'This grade was not sent because its retry-safe local record could not be confirmed. Retry when local storage is available.',
        ),
      );
      return;
    }
    if (stored.status === 'conflict') {
      return holdConflictingGrade(
        stored.entry,
        gradeRecovery === 'persist' || gradeOrigin.current === 'blocking-unsent',
      );
    }
    void submitGrade(entry, gradeRecovery === 'persist' ? 'retry-storage' : 'reconcile');
  }, [
    _,
    finishAction,
    gradeIsCurrent,
    gradeRecovery,
    holdConflictingGrade,
    documentId,
    forgetRetiredGrade,
    loadQueue,
    outboxStore,
    releasePendingGrade,
    startAction,
    submitGrade,
  ]);

  const reloadQueue = useCallback(async () => {
    const entry = pendingGradeRef.current;
    if (entry) {
      if (!startAction('grade')) return;
      const signal = reviewSignal.current;
      const cleared = await outboxStore.clear(entry.request.clientRequestId);
      finishAction();
      if (!gradeIsCurrent(entry, signal)) return;
      if (cleared.status === 'conflict') return holdConflictingGrade(cleared.entry);
      if (cleared.status !== 'cleared') {
        setGradeRecovery('reload');
        setError(
          _(
            'The local grade safety record could not be cleared. Try again before starting another grade.',
          ),
        );
        return;
      }
      releasePendingGrade();
    }
    setStarted(false);
    setSessionPlannedCount(0);
    setReviewedCount(0);
    setRemovedCount(0);
    setContinuationExhausted(false);
    setAnswer(null);
    setSelectedOptionId(null);
    setGradeRecovery(null);
    setError(null);
    setStatusMessage(_('Reloading the review queue.'));
    void loadQueue({ resetProgress: true });
  }, [
    _,
    finishAction,
    gradeIsCurrent,
    holdConflictingGrade,
    loadQueue,
    outboxStore,
    releasePendingGrade,
    startAction,
  ]);

  const continueQueue = useCallback(() => {
    if (pendingGradeRef.current || pendingActionRef.current || gradeRecovery !== null) return;
    setAnswer(null);
    setSelectedOptionId(null);
    setError(null);
    setStatusMessage(_('Loading the next review questions.'));
    void loadQueue();
  }, [_, gradeRecovery, loadQueue]);

  useEffect(() => {
    const controller = new AbortController();
    reviewSignal.current = controller.signal;
    const initialize = async () => {
      setError(null);
      const result = outboxStore.read();
      const stored = result instanceof Promise ? await result : result;
      if (controller.signal.aborted || (account && !account.isCurrent())) return;
      if (stored.status === 'unavailable') {
        setError(
          translateRef.current(
            'Retry-safe grade storage is unavailable. Questions remain readable, but a grade will not be sent unless its safety record can be saved.',
          ),
        );
      } else if (stored.status === 'available') {
        const entry = stored.entry;
        holdPendingGrade(entry, 'previous');
        setGradeRecovery('retry');
        try {
          const result = await client.submitReviewGrade(
            { ...entry.request, delivery: 'recovered' },
            { signal: controller.signal },
          );
          if (
            result.clientRequestId !== entry.request.clientRequestId ||
            result.recallItemId !== entry.request.recallItemId ||
            result.grade !== entry.request.grade
          ) {
            throw new Error('The grade response did not match the submitted request.');
          }
          const cleared = await outboxStore.clear(entry.request.clientRequestId);
          if (!gradeIsCurrent(entry, controller.signal)) return;
          if (cleared.status === 'cleared') {
            releasePendingGrade();
            setGradeRecovery(null);
            setStatusMessage(translateRef.current('Your previous grade was confirmed.'));
          } else if (cleared.status === 'conflict') {
            holdConflictingGrade(cleared.entry);
          } else {
            setError(
              translateRef.current(
                'Your previous grade was saved, but its local safety record could not be cleared. Retry before grading another question.',
              ),
            );
          }
        } catch (gradeError) {
          if (gradeError instanceof Error && gradeError.name === 'AbortError') return;
          if (!gradeIsCurrent(entry, controller.signal)) return;
          if (reviewRejection(gradeError)) {
            const cleared = await outboxStore.clear(entry.request.clientRequestId);
            if (!gradeIsCurrent(entry, controller.signal)) return;
            if (cleared.status === 'conflict') {
              holdConflictingGrade(cleared.entry);
            } else {
              if (cleared.status === 'cleared') releasePendingGrade();
              setGradeRecovery('reload');
              setError(
                translateRef.current(
                  'A previously pending question changed or is no longer available. Reload the queue before continuing.',
                ),
              );
            }
          } else {
            setGradeRecovery('retry');
            setError(
              translateRef.current(
                'A previous grade is still awaiting confirmation. Retry uses its original request so it cannot be counted twice.',
              ),
            );
          }
        } finally {
          // A removal can retire the saved request while its response is in flight.
          // The current document still needs its own queue.
          if (!controller.signal.aborted && (!account || account.isCurrent()))
            await loadQueue({ resetProgress: true });
        }
        return;
      }
      await loadQueue({ resetProgress: true });
    };
    void initialize();
    return () => controller.abort();
  }, [
    account,
    client,
    gradeIsCurrent,
    holdConflictingGrade,
    holdPendingGrade,
    loadQueue,
    outboxStore,
    releasePendingGrade,
  ]);

  const recovery: LearningBoredReviewRecoveryView | null = error
    ? {
        message: error,
        action:
          pendingGrade && (gradeRecovery === 'persist' || gradeRecovery === 'retry')
            ? 'retry-grade'
            : gradeRecovery === 'reload'
              ? 'reload-review'
              : null,
        actionDisabled: pendingAction !== null,
      }
    : null;

  let visualState: LearningBoredReviewVisualState;
  if (loading) visualState = 'loading';
  else if (pendingAction === 'grade') visualState = 'grading';
  else if (!queue) visualState = 'load-error';
  else if (pendingAction === 'suppress') visualState = 'suppression';
  else if (pendingAction === 'reveal') visualState = 'reveal-request';
  else if (gradeRecovery === 'retry' && pendingGrade) visualState = 'pending-outbox';
  else if (gradeRecovery !== null) visualState = 'rejection-recovery';
  else if (pendingGrade) visualState = 'pending-outbox';
  else if (!started && items.length === 0) visualState = 'empty';
  else if (!started) visualState = 'start';
  else if (!current && remainingCount > 0 && !continuationExhausted) {
    visualState = 'continuation';
  } else if (!current && remainingCount > 0) visualState = 'empty';
  else if (!current) visualState = 'completion';
  else if (answer) visualState = 'revealed-answer';
  else if (selectedOptionId) visualState = 'selected-choice';
  else visualState = 'question';

  let screen: LearningBoredReviewScreen;
  if (loading) {
    screen = { kind: 'loading', recovery };
  } else if (!queue) {
    screen = {
      kind: 'load-error',
      message: _('Your review queue could not be loaded. Please try again.'),
      recovery,
    };
  } else if (started && !current && gradeRecovery === 'reload') {
    screen = { kind: 'retired', recovery };
  } else if (!started && items.length === 0) {
    screen = {
      kind: 'summary',
      mode: 'empty',
      remainingCount,
      reviewedCount,
      removedCount,
      ...(documentId ? { documentId } : {}),
      canOpenProgress: Boolean(documentId && onOpenProgress),
      recovery,
    };
  } else if (!started) {
    screen = {
      kind: 'start',
      remainingCount,
      reviewedToday: queue.reviewedToday,
      dailyTarget: queue.dailyTarget,
      hasItems: items.length > 0,
      continuationExhausted,
      beginBlocked: items.length === 0 || pendingGrade !== null || gradeRecovery === 'reload',
      recovery,
    };
  } else if (!current) {
    screen = {
      kind: 'summary',
      mode:
        remainingCount > 0 && !continuationExhausted
          ? 'continuation'
          : remainingCount > 0
            ? 'empty'
            : 'completion',
      remainingCount,
      reviewedCount,
      removedCount,
      ...(documentId ? { documentId } : {}),
      canOpenProgress: Boolean(documentId && onOpenProgress),
      recovery,
    };
  } else {
    const sharedQuestion = {
      item: current,
      questionNumber: completedCount + 1,
      totalQuestions: Math.max(sessionPlannedCount, completedCount + items.length, 1),
      selectedOptionId,
      controlsDisabled: pendingAction !== null || gradeRecovery !== null,
      recovery,
    };
    screen = answer
      ? { kind: 'revealed', ...sharedQuestion, answer }
      : { kind: 'question', ...sharedQuestion };
  }

  const viewState: LearningBoredReviewViewState = {
    subtitle: conceptId ? 'This concept' : documentId ? 'From this book' : 'Your due questions',
    visualState,
    statusMessage,
    screen,
  };

  return (
    <LearningBoredReviewPresentation
      viewState={viewState}
      returnLabel={returnLabel}
      translate={_}
      questionRef={questionRef}
      answerRef={answerRef}
      actions={{
        onBegin: () => {
          setStarted(true);
          setStatusMessage(_('Review started.'));
        },
        onTryAgain: () => void loadQueue({ resetProgress: !started }),
        onContinue: continueQueue,
        onReveal: () => void reveal(),
        onSelectOption: setSelectedOptionId,
        onGrade: grade,
        onSuppress: suppress,
        onRetryGrade: retryPendingGrade,
        onReloadReview: reloadQueue,
        onClose,
        ...(onOpenProgress ? { onOpenProgress } : {}),
      }}
    />
  );
};

export default LearningBoredReviewPanel;
