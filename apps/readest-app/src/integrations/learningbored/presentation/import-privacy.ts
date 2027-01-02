import type { AppService } from '@/types/system';
import {
  getLearningBoredPrivateBetaPolicy,
  PENDING_BOOK_REMOVAL_MESSAGE,
} from '../private-beta-policy';
import type { LearningBoredTranslationFunc } from './context';

export function usesAtomicBookImport(service: Pick<AppService, 'appPlatform'> | null) {
  return service?.appPlatform === 'web' && getLearningBoredPrivateBetaPolicy().active;
}

// File names, source URLs and parser errors can all identify a private book.
export function logImportDetails(level: 'log' | 'info' | 'error', ...details: unknown[]) {
  if (!getLearningBoredPrivateBetaPolicy().active) console[level](...details);
}

// Keep only a safe batch notice. Removal guidance takes priority over a generic failure.
export function getPrivateImportFailure(error: unknown, previous?: string | null) {
  if (!getLearningBoredPrivateBetaPolicy().active) return null;
  const reason = error instanceof Error ? error.message : null;
  if (previous === PENDING_BOOK_REMOVAL_MESSAGE || reason === PENDING_BOOK_REMOVAL_MESSAGE)
    return PENDING_BOOK_REMOVAL_MESSAGE;
  const storage =
    'Reader could not save this book. Check device storage, reopen your library and try again.';
  if (previous === storage || reason === 'Could not save the Reader library.') return storage;
  return 'The book could not be imported. Check the file and try again.';
}

export function getLearningBoredSyncNotice(translate: LearningBoredTranslationFunc) {
  return translate(
    'Even with automatic file uploads off, Reader can still sync book details, reading progress, highlights and notes to your account when you’re signed in.',
  );
}

export function getLearningBoredImportNotice(translate: LearningBoredTranslationFunc) {
  if (!getLearningBoredPrivateBetaPolicy().active) return null;
  return [
    translate(
      'When signed in, Reader uploads each full book and cover to private cloud storage by default, including PDFs.',
    ),
    getLearningBoredSyncNotice(translate),
  ].join(' ');
}

// Ask once per user-initiated batch, before any book is imported or queued.
export async function confirmLearningBoredImport(
  service: Pick<AppService, 'ask'> | null,
  translate: LearningBoredTranslationFunc,
): Promise<boolean> {
  const notice = getLearningBoredImportNotice(translate);
  if (!notice) return true;
  if (!service) return false;
  return service.ask(
    [
      notice,
      translate(
        'To skip automatic upload, cancel and turn off Auto Upload Books to Cloud in library settings before importing.',
      ),
      translate(
        'Choosing Board it sends your selected passage and nearby context to OpenAI for the explanation and questions.',
      ),
      translate(
        'Local copies can remain after sign-out. Use a separate browser profile on shared devices.',
      ),
      translate('Continue with this import?'),
    ].join('\n\n'),
  );
}
