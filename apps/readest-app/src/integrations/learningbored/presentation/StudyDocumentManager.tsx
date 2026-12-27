'use client';

import { lazy, Suspense, useEffect, useRef, useState } from 'react';

import type { LearningBoredClient, LearningBoredDocumentSummary } from '../client';
import {
  clearDeletedStudyDocument,
  reviewStudyRecovery,
  subscribeToStudyDocumentRemoval,
} from '../study-document-removal';
import type { StudyAccount } from '../study-storage';
import { withCaptureLock } from '../capture-lock';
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
  const pendingRemovals = useRef<Array<(doc: LearningBoredDocumentSummary) => boolean> | null>(
    null,
  );
  const checking = useRef<string | null>(null);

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
    return subscribeToStudyDocumentRemoval(account, (matches) => {
      const removed = (doc: LearningBoredDocumentSummary) =>
        matches(doc.readerBookId ?? '', doc.id);
      // A GET already in flight may contain a document that another tab just removed.
      pendingRemovals.current?.push(removed);
      if (selected && removed(selected)) {
        checking.current = null;
        setSelected(null);
      }
      if (opened && removed(opened.document)) {
        dialog.current?.close();
        setOpened(null);
      }
      // The list may already be queued for render but absent from this closure.
      setDocuments((rows) => (rows?.some(removed) ? rows.filter((row) => !removed(row)) : rows));
      if (documents?.some(removed)) setMessage(_('The study document was removed.'));
    });
  }, [_, account, documents, opened, selected]);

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
    const removals: Array<(doc: LearningBoredDocumentSummary) => boolean> = [];
    pendingRemovals.current = removals;
    try {
      const result = await client.listDocuments();
      if (current())
        setDocuments(result.documents.filter((doc) => !removals.some((removed) => removed(doc))));
    } catch {
      if (current()) setMessage(_('Could not load study documents. Try again when connected.'));
    } finally {
      pendingRemovals.current = null;
      if (current()) setBusy(false);
    }
  }

  async function remove() {
    if (!selected || busy || !current()) return;
    setBusy(true);
    checking.current = selected.id;
    try {
      let recovery: ReturnType<typeof reviewStudyRecovery> = null;
      await withCaptureLock(true, (available) => {
        if (available && account.isCurrent()) recovery = reviewStudyRecovery(account, selected);
      });
      if (!current() || checking.current !== selected.id) return;
      const latest = await client.getDocument(selected.id);
      if (!current() || checking.current !== selected.id) return;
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
      await client.deleteDocument(selected.id, selected);
      if (!account.isCurrent()) return;
      const cleared = await clearDeletedStudyDocument(account, selected, recovery);
      if (!current()) return;
      setDocuments((rows) => rows?.filter((row) => row.id !== selected.id) ?? null);
      setMessage(
        cleared
          ? _('Study document deleted. Storage cleanup may still be in progress.')
          : _('Study document deleted. Local recovery data may remain. Contact support.'),
      );
    } catch (error) {
      if (!current() || checking.current !== selected.id) return;
      setDocuments(null);
      if (
        error &&
        typeof error === 'object' &&
        'status' in error &&
        error.status === 412 &&
        'code' in error &&
        error.code === 'document_changed'
      ) {
        setMessage(_('The study document changed. Review the list again before deleting.'));
        return;
      }
      setMessage(
        _(
          'We could not confirm deletion. Check the list again and contact support before retrying.',
        ),
      );
    } finally {
      checking.current = null;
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
