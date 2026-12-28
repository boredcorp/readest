'use client';

import { useEffect, useState } from 'react';
import type { LearningBoredBoardResult, LearningBoredClient } from '../client';
import type { StudyAccount } from '../study-storage';
import LearningBoredBoardWithFeedback from '../LearningBoredBoardWithFeedback';
import WorkSurface, {
  learningBoredWorkSurfaceStyles as styles,
} from '../work-surface/LearningBoredWorkSurfaceShell';
import { useLearningBoredPresentationTheme, useLearningBoredTranslation } from './context';

type Props = {
  account: StudyAccount;
  client: LearningBoredClient;
  documentId: string;
  onClose: () => void;
};

// Keep a confirmed view only for temporary read failures. Identity errors,
// lost access and a confirmed deletion must unmount the Board and its draft.
function isTransientReadFailure(error: unknown) {
  if (!error || typeof error !== 'object') return false;
  if (!('status' in error)) return error instanceof TypeError;
  const { status } = error;
  return (
    status === 408 ||
    status === 429 ||
    (typeof status === 'number' && status >= 500) ||
    (status === 404 && 'code' in error && error.code === 'http_error')
  );
}

// Reading, reshaping and checking answer status are free reads. Only a
// deliberate response or correction may write from this view.
export default function SavedBoards({ account, client, documentId, onClose }: Props) {
  const _ = useLearningBoredTranslation();
  const theme = useLearningBoredPresentationTheme();
  const [links, setLinks] = useState<Map<string, string> | null>(null);
  const [selected, setSelected] = useState<string | null>(null);
  const [confirmed, setConfirmed] = useState<{
    board: LearningBoredBoardResult;
    kind: LearningBoredBoardResult['kind'];
  } | null>(null);
  const [request, setRequest] = useState<{ kind?: LearningBoredBoardResult['kind'] }>({});
  const [reshaping, setReshaping] = useState(false);
  const [help, setHelp] = useState(false);
  const [failed, setFailed] = useState(false);
  const board = confirmed?.board;
  const displayedKind = failed ? confirmed?.kind : (request.kind ?? confirmed?.kind);
  const showingLinks = !selected && links !== null;

  useEffect(() => {
    if (!account.isCurrent() || showingLinks) return;
    const controller = new AbortController();
    const current = () => !controller.signal.aborted && account.isCurrent();
    const options = { signal: controller.signal };
    const load = async () => {
      if (selected) {
        const { kind } = request;
        const view = { includeScaffold: false, includeSource: true };
        const result = kind
          ? await client.rerenderBoard(selected, { ...view, kind }, options)
          : await client.getBoard(selected, view, options);
        if (result.id !== selected || result.documentId !== documentId || !result.selectedText)
          throw new Error();
        if (current()) {
          setConfirmed({ board: result, kind: kind ?? result.kind });
          setReshaping(false);
        }
      } else {
        const mastery = await client.getDocumentMastery(documentId, options);
        if (mastery.documentId !== documentId) throw new Error();
        const unique = new Map<string, string>();
        for (const concept of mastery.concepts) {
          for (const id of concept.boardIds) {
            if (!unique.has(id)) unique.set(id, concept.name);
          }
        }
        if (!unique.size) throw new Error();
        if (current()) setLinks(unique);
      }
    };
    void load().catch((error: unknown) => {
      if (current()) {
        const transient = isTransientReadFailure(error);
        if (!request.kind || !transient) setConfirmed(null);
        // Back must recheck mastery before exposing private concept names again.
        // Changing the cached links alone must never retry the rejected Board.
        if (!transient) setLinks(null);
        setReshaping(false);
        setFailed(true);
      }
    });
    return () => controller.abort();
  }, [account, client, documentId, showingLinks, selected, request]);

  if (!account.isCurrent()) return null;

  return (
    <WorkSurface stageLabel='Saved Boards' theme={theme} translate={_} onClose={onClose}>
      {selected && (
        <button
          type='button'
          className={styles['secondaryButton']}
          onClick={() => {
            setSelected(null);
            setConfirmed(null);
            setRequest({});
            setReshaping(false);
            setHelp(false);
            setFailed(false);
          }}
        >
          {_('Back to Boards')}
        </button>
      )}
      {failed && (
        <div role='alert'>
          <p>
            {board
              ? _('Could not change the shape. Your previous Board is still open.')
              : _('Could not open saved Boards. Check your connection and try again.')}
          </p>
          <button
            type='button'
            className={styles['secondaryButton']}
            onClick={() => {
              setFailed(false);
              setReshaping(Boolean(board));
              setRequest({ ...request });
            }}
          >
            {_('Try again')}
          </button>
        </div>
      )}
      {board ? (
        <LearningBoredBoardWithFeedback
          key={board.id}
          client={client}
          onUnavailable={onClose}
          board={board}
          passageText={board.selectedText}
          selectedKind={displayedKind ?? board.kind}
          rerendering={reshaping}
          onKindChange={(next) => {
            if (next === displayedKind || !account.isCurrent()) return;
            setFailed(false);
            setReshaping(true);
            setRequest({ kind: next });
          }}
          showScaffold={help}
          onScaffoldChange={setHelp}
          translate={_}
        />
      ) : failed ? null : !selected && links ? (
        <div className={styles['buttonStack']}>
          {Array.from(links, ([id, name], index) => (
            <button
              type='button'
              className={styles['secondaryButton']}
              key={id}
              onClick={() => setSelected(id)}
            >
              {_('Open Board')} {index + 1} · {name}
            </button>
          ))}
        </div>
      ) : (
        <p role='status'>{_('Loading Boards…')}</p>
      )}
    </WorkSurface>
  );
}
