'use client';

import { lazy, Suspense, useEffect, useRef, useState } from 'react';

import type { LearningBoredClient, LearningBoredDocumentSummary } from '../client';
import {
  clearDeletedStudyDocument,
  subscribeToStudyDocumentRemoval,
} from '../study-document-removal';
import type { StudyAccount } from '../study-storage';
import { useLearningBoredTranslation } from './context';
import styles from './learningbored-account.module.css';

type Props = { client: LearningBoredClient; account: StudyAccount };
const ReviewPanel = lazy(() => import('../LearningBoredReviewPanel'));
const SavedBoards = lazy(() => import('./SavedBoards'));

export default function StudyDocumentManager({ client, account }: Props) {
  const _ = useLearningBoredTranslation();
  const [documents, setDocuments] = useState<LearningBoredDocumentSummary[] | null>(null);
  const [selected, setSelected] = useState<LearningBoredDocumentSummary | null>(null);
  const [opened, setOpened] = useState<{
    document: LearningBoredDocumentSummary;
    mode: 'boards' | 'practice';
  } | null>(null);
  const dialog = useRef<HTMLDialogElement>(null);
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState('');
  const cancel = useRef<HTMLButtonElement>(null);
  const manage = useRef<HTMLButtonElement>(null);
  const active = useRef(false);

  useEffect(() => {
    active.current = true;
    return () => {
      active.current = false;
    };
  }, []);

  useEffect(() => {
    if (selected) cancel.current?.focus();
    else if (message) manage.current?.focus();
  }, [selected, message]);

  const current = () => active.current && account.isCurrent();

  useEffect(() => {
    if (!opened) return;
    return subscribeToStudyDocumentRemoval(account, (matches) => {
      if (matches(opened.document.readerBookId ?? '', opened.document.id)) {
        dialog.current?.close();
        setOpened(null);
        setDocuments(null);
        setMessage(_('The study document was removed.'));
      }
    });
  }, [account, opened]);

  function openDocument(document: LearningBoredDocumentSummary, mode: 'boards' | 'practice') {
    if (!current() || busy) return;
    setOpened({ document, mode });
    dialog.current?.showModal();
  }

  async function toggleList() {
    if (busy || !current()) return;
    setMessage('');
    if (documents) {
      setDocuments(null);
      setSelected(null);
      return;
    }
    setBusy(true);
    try {
      const result = await client.listDocuments();
      if (current()) setDocuments(result.documents);
    } catch {
      if (current()) setMessage(_('Could not load study documents. Try again when connected.'));
    } finally {
      if (current()) setBusy(false);
    }
  }

  async function remove() {
    if (!selected || busy || !current()) return;
    setBusy(true);
    try {
      const latest = await client.getDocument(selected.id);
      if (!current()) return;
      if (
        latest.id !== selected.id ||
        latest.readerBookId !== selected.readerBookId ||
        latest.updatedAt !== selected.updatedAt ||
        latest.createdAt !== selected.createdAt ||
        latest.title !== selected.title ||
        latest.author !== selected.author ||
        latest.format !== selected.format ||
        latest.boardCount !== selected.boardCount ||
        latest.recallItemCount !== selected.recallItemCount
      ) {
        setDocuments(null);
        setMessage(_('The study document changed. Review the list again before deleting.'));
        return;
      }
      await client.deleteDocument(selected.id);
      if (!account.isCurrent()) return;
      const cleared = await clearDeletedStudyDocument(account, selected);
      if (!current()) return;
      setDocuments((rows) => rows?.filter((row) => row.id !== selected.id) ?? null);
      setMessage(
        cleared
          ? _('Study document deleted. Storage cleanup may still be in progress.')
          : _('Study document deleted. Local recovery data may remain. Contact support.'),
      );
    } catch {
      if (!current()) return;
      setDocuments(null);
      setMessage(
        _(
          'We could not confirm deletion. Check the list again and contact support before retrying.',
        ),
      );
    } finally {
      if (current()) {
        setBusy(false);
        setSelected(null);
      }
    }
  }

  return (
    <section className={styles['section']} id='study-documents' aria-labelledby='documents-heading'>
      <div className={styles['storageHeading']}>
        <div>
          <h2 id='documents-heading'>{_('Study documents')}</h2>
          <p>
            {_(
              'Read saved Boards or practise for free without reopening a book. You can also remove study material while keeping your Reader files and account.',
            )}
          </p>
        </div>
        <button
          type='button'
          ref={manage}
          className={styles['secondaryButton']}
          disabled={busy}
          aria-expanded={documents !== null}
          onClick={toggleList}
        >
          {documents ? _('Close study documents') : _('Manage study documents')}
        </button>
      </div>
      <div role='status'>
        {busy ? (selected ? _('Checking and deleting…') : _('Loading study documents…')) : message}
      </div>
      {documents?.length === 0 && <p>{_('No study documents.')}</p>}
      <dialog
        ref={dialog}
        className={styles['practiceDialog']}
        aria-label={
          (opened?.mode === 'boards' ? _('View Boards') : _('Practise')) +
          (opened ? ' · ' + opened.document.title : '')
        }
        onClose={() => setOpened(null)}
      >
        {opened?.mode === 'boards' && (
          <Suspense fallback={<p role='status'>{_('Loading Boards…')}</p>}>
            <SavedBoards
              client={client}
              account={account}
              documentId={opened.document.id}
              onClose={() => dialog.current?.close()}
            />
          </Suspense>
        )}
        {opened?.mode === 'practice' && (
          <Suspense fallback={<p role='status'>{_('Loading review…')}</p>}>
            <ReviewPanel
              client={client}
              documentId={opened.document.id}
              returnLabel={_('Return to study documents')}
              onClose={() => dialog.current?.close()}
            />
          </Suspense>
        )}
      </dialog>
      {documents?.map((row) => {
        if (selected && selected.id !== row.id) return null;
        const label = ' · ' + row.title + ' · ' + new Date(row.createdAt).toLocaleString();
        return (
          <div className={styles['actionRow']} key={row.id}>
            <div className={styles['documentInfo']}>
              <h3>
                <bdi>{row.title}</bdi>
              </h3>
              <p>
                {row.author && (
                  <>
                    <bdi>{row.author}</bdi> ·{' '}
                  </>
                )}
                {row.format} ·{' '}
                <time dateTime={row.createdAt}>{new Date(row.createdAt).toLocaleString()}</time>
              </p>
              <p>
                {row.boardCount} {row.boardCount === 1 ? _('Board') : _('Boards')} ·{' '}
                {row.recallItemCount} {row.recallItemCount === 1 ? _('question') : _('questions')}
              </p>
              {selected && (
                <p id='document-warning'>
                  {_(
                    'This cannot be undone. Deleting this study document removes its study copy, Boards, questions and practice history. Pending work stops. This browser will try to clear the matching saved passage and unsent grade. Close Reader in other tabs and on other devices first. Other copies may remain.',
                  )}
                </p>
              )}
            </div>
            {selected ? (
              <div className={styles['documentActions']}>
                <button
                  type='button'
                  ref={cancel}
                  disabled={busy}
                  className={styles['secondaryButton']}
                  onClick={() => {
                    setSelected(null);
                    manage.current?.focus();
                  }}
                >
                  {_('Cancel')}
                </button>
                <button
                  type='button'
                  disabled={busy}
                  aria-describedby='document-warning'
                  className={styles['deletionLink']}
                  onClick={remove}
                >
                  {_('Delete study document')}
                </button>
              </div>
            ) : (
              <div className={styles['documentActions']}>
                {row.boardCount > 0 && (
                  <button
                    type='button'
                    className={styles['secondaryButton']}
                    aria-label={_('View Boards') + label}
                    aria-haspopup='dialog'
                    onClick={() => openDocument(row, 'boards')}
                  >
                    {_('View Boards')}
                  </button>
                )}
                {row.recallItemCount > 0 && (
                  <button
                    type='button'
                    className={styles['primaryButton']}
                    aria-label={_('Practise') + label}
                    aria-haspopup='dialog'
                    onClick={() => openDocument(row, 'practice')}
                  >
                    {_('Practise')}
                  </button>
                )}
                <button
                  type='button'
                  className={styles['secondaryButton']}
                  aria-label={_('Review deletion') + label}
                  onClick={() => {
                    setMessage('');
                    setSelected(row);
                  }}
                >
                  {_('Review deletion')}
                </button>
              </div>
            )}
          </div>
        );
      })}
    </section>
  );
}
