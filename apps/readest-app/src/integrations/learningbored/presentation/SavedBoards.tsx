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

// Reading, reshaping and checking answer status are free reads. Only a
// deliberate response or correction may write from this view.
export default function SavedBoards({ account, client, documentId, onClose }: Props) {
  const _ = useLearningBoredTranslation();
  const theme = useLearningBoredPresentationTheme();
  const [links, setLinks] = useState<Map<string, string> | null>(null);
  const [selected, setSelected] = useState<string | null>(null);
  const [board, setBoard] = useState<LearningBoredBoardResult | null>(null);
  const [kind, setKind] = useState<LearningBoredBoardResult['kind'] | null>(null);
  const [reshaping, setReshaping] = useState(false);
  const [help, setHelp] = useState(false);
  const [failed, setFailed] = useState(false);
  const [retry, setRetry] = useState(0);

  useEffect(() => {
    if (!account.isCurrent() || (!selected && links)) return;
    const controller = new AbortController();
    const current = () => !controller.signal.aborted && account.isCurrent();
    const options = { signal: controller.signal };
    const load = async () => {
      if (selected) {
        const view = { includeScaffold: false, includeSource: true };
        const result = kind
          ? await client.rerenderBoard(selected, { ...view, kind }, options)
          : await client.getBoard(selected, view, options);
        if (result.id !== selected || result.documentId !== documentId || !result.selectedText)
          throw new Error();
        if (current()) {
          setBoard(result);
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
    void load().catch(() => {
      if (current()) {
        setBoard(null);
        setReshaping(false);
        setFailed(true);
      }
    });
    return () => controller.abort();
  }, [account, client, documentId, links, selected, kind, retry]);

  return (
    <WorkSurface stageLabel='Saved Boards' theme={theme} translate={_} onClose={onClose}>
      {selected && (
        <button
          type='button'
          className={styles['secondaryButton']}
          onClick={() => {
            setSelected(null);
            setBoard(null);
            setKind(null);
            setReshaping(false);
            setHelp(false);
            setFailed(false);
          }}
        >
          {_('Back to Boards')}
        </button>
      )}
      {failed ? (
        <div role='alert'>
          <p>{_('Could not open saved Boards. Check your connection and try again.')}</p>
          <button
            type='button'
            className={styles['secondaryButton']}
            onClick={() => {
              setFailed(false);
              setRetry((value) => value + 1);
            }}
          >
            {_('Try again')}
          </button>
        </div>
      ) : board ? (
        <LearningBoredBoardWithFeedback
          key={board.id}
          client={client}
          board={board}
          passageText={board.selectedText}
          selectedKind={kind ?? board.kind}
          rerendering={reshaping}
          onKindChange={(next) => {
            if (next === (kind ?? board.kind) || !account.isCurrent()) return;
            setReshaping(true);
            setKind(next);
          }}
          showScaffold={help}
          onScaffoldChange={setHelp}
          translate={_}
        />
      ) : !selected && links ? (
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
