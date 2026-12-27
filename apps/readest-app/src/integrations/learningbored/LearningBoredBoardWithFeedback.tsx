'use client';

import { useEffect, useId, useRef, useState } from 'react';
import { Check, Send } from 'lucide-react';
import type {
  LearningBoredBoardFigure,
  LearningBoredClient,
  LearningBoredFeedbackCategory,
} from './client';
import LearningBoredComprehensionPrompt from './LearningBoredComprehensionPrompt';
import { isMissingStudyTarget, lostStudyAccess } from './study-access';
import { useLearningBoredTranslation } from './presentation/context';
import LearningBoredBoardSurface, {
  type LearningBoredBoardSurfaceProps,
} from './work-surface/LearningBoredBoardSurface';
import { learningBoredWorkSurfaceStyles } from './work-surface/LearningBoredWorkSurfaceShell';

const REPORT_CATEGORIES: Array<{ value: LearningBoredFeedbackCategory; label: string }> = [
  { value: 'factually_wrong', label: 'Something is wrong' },
  { value: 'not_in_passage', label: 'Not supported by the passage' },
  { value: 'scaffold_wrong', label: 'The added explanation is wrong' },
  { value: 'figure_misleading', label: 'A picture is misleading' },
  { value: 'wrong_board_kind', label: 'This Board shape does not fit' },
  { value: 'unclear_layout', label: 'The layout is unclear' },
];

type Props = Omit<
  LearningBoredBoardSurfaceProps,
  'onReport' | 'reportOpen' | 'reportControlsId' | 'reportForm' | 'comprehension'
> & {
  client: LearningBoredClient | null;
  onUnavailable: () => void;
  generationId?: string;
};

// Both views are keyed by Board. The saved view has no active generation, so
// the API derives it from the owned Board when a learner submits a correction.
export default function LearningBoredBoardWithFeedback({
  client,
  onUnavailable,
  generationId,
  ...surface
}: Props) {
  const { board, showScaffold } = surface;
  const _ = useLearningBoredTranslation();
  const [reportOpen, setReportOpen] = useState(false);
  const [reportCategory, setReportCategory] = useState<LearningBoredFeedbackCategory | ''>(
    'factually_wrong',
  );
  const [reportComment, setReportComment] = useState('');
  // null means Whole Board. A lost target must be selected again, even if it reappears.
  const [reportSelection, setReportSelection] = useState<
    | {
        id: string;
        figure?: LearningBoredBoardFigure;
      }
    | null
    | undefined
  >(null);
  const reportDescriptionId = useId();
  const [feedbackSubmitting, setFeedbackSubmitting] = useState(false);
  const [feedbackError, setFeedbackError] = useState<string | null>(null);
  const [feedbackMessage, setFeedbackMessage] = useState<string | null>(null);
  const feedbackInFlightRef = useRef<symbol | null>(null);
  useEffect(
    () => () => {
      feedbackInFlightRef.current = null;
    },
    [],
  );
  const reportCategoryRef = useRef<HTMLSelectElement>(null);
  useEffect(() => {
    if (reportOpen) reportCategoryRef.current?.focus();
  }, [reportOpen]);

  // Only content and figure entries have canonical Board node IDs.
  const visibleTargets = board.outline.filter(
    (item) =>
      (item.kind === 'content' || item.kind === 'figure') &&
      (showScaffold || item.provenance !== 'scaffold'),
  );
  // Structural fallbacks retain a figure node for its description. A picture
  // report needs the actual image from the same visible Board projection.
  const pictures = new Map<string, LearningBoredBoardFigure>();
  for (const figure of board.figures) {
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
  const needsTarget = reportSelection !== null && !reportTarget;
  const canSendReport = !!reportCategory && !needsTarget && (!pictureReport || !!reportTarget);
  useEffect(() => {
    if (reportSelection && !reportTarget) setReportSelection(undefined);
    // A redraw or hiding Added help must not turn a picture report into a
    // whole-Board correction or silently target a replacement picture.
    if (pictureReport && !pictures.size) setReportCategory('');
  }, [reportSelection, reportTarget, pictureReport, pictures.size]);
  const sendFeedback = async () => {
    if (!client || feedbackInFlightRef.current) return;
    if (!reportCategory || !canSendReport) return;
    const request = Symbol();
    feedbackInFlightRef.current = request;
    setFeedbackSubmitting(true);
    setFeedbackError(null);
    setFeedbackMessage(null);
    try {
      await client.submitFeedback({
        ...(generationId ? { generationId } : {}),
        boardId: board.id,
        ...(reportTarget ? { nodeId: reportTarget.id } : {}),
        ...(pictureReport && selectedPicture ? { figureId: selectedPicture.id } : {}),
        category: reportCategory,
        ...(reportComment.trim() ? { comment: reportComment.trim() } : {}),
      });
      if (feedbackInFlightRef.current !== request) return;
      setFeedbackMessage(_('Thanks — your feedback was recorded.'));
      setReportOpen(false);
      setReportComment('');
      setReportSelection(null);
    } catch (error) {
      if (feedbackInFlightRef.current !== request) return;
      if (isMissingStudyTarget(error)) {
        // Feedback can target a node or figure. Check the owning Board before
        // discarding a draft because just one of its targets disappeared.
        try {
          const current = await client.getBoard(board.id, { includeScaffold: false });
          if (feedbackInFlightRef.current !== request) return;
          if (current.id !== board.id || current.documentId !== board.documentId)
            return onUnavailable();
        } catch (readError) {
          if (feedbackInFlightRef.current !== request) return;
          if (lostStudyAccess(readError)) return onUnavailable();
        }
      } else if (lostStudyAccess(error)) {
        return onUnavailable();
      }
      setFeedbackError(_('Your feedback could not be sent. Please try again.'));
    } finally {
      if (feedbackInFlightRef.current === request) {
        feedbackInFlightRef.current = null;
        setFeedbackSubmitting(false);
      }
    }
  };
  return (
    <>
      <LearningBoredBoardSurface
        {...surface}
        onReport={client ? () => setReportOpen(!reportOpen) : undefined}
        reportOpen={reportOpen}
        reportControlsId='learningbored-report-form'
        comprehension={(onChooseShape) =>
          client ? (
            <LearningBoredComprehensionPrompt
              boardId={board.id}
              client={client}
              onUnavailable={onUnavailable}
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
              {reportTargets.length || needsTarget ? (
                <label className={learningBoredWorkSurfaceStyles['field']}>
                  {_('Which part of the Board?')}
                  <select
                    className={learningBoredWorkSurfaceStyles['select']}
                    value={reportTarget?.id ?? ''}
                    disabled={feedbackSubmitting}
                    aria-describedby={reportTarget ? reportDescriptionId : undefined}
                    required={pictureReport || needsTarget}
                    onChange={(event) => {
                      const choice = event.target.selectedOptions[0];
                      if (!choice || choice.disabled) return;
                      const id = choice.dataset['nodeId'];
                      setReportSelection(id ? { id, figure: pictures.get(id) } : null);
                    }}
                  >
                    {pictureReport || needsTarget ? (
                      <option value='' disabled>
                        {pictureReport
                          ? _('Choose a picture')
                          : _('Choose a part or the whole Board')}
                      </option>
                    ) : null}
                    {!pictureReport && (
                      <option value={needsTarget ? 'whole-board' : ''}>{_('Whole Board')}</option>
                    )}
                    {reportTargets.map((item, index) => (
                      <option key={item.id} value={item.id} data-node-id={item.id}>
                        {index + 1}.{' '}
                        {item.provenance === 'scaffold' ? _('Added help') : _('From your passage')}{' '}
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
    </>
  );
}
