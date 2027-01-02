import type { Book } from '@/types/book';
import { isValidURL } from '@/utils/misc';
import { getLearningBoredPrivateBetaPolicy } from './private-beta-policy';

/** Strip old searches and import links even when navigating from an older Reader tab. */
export function libraryRouteParams(query: string) {
  if (!query || !getLearningBoredPrivateBetaPolicy().active) return query;
  const params = new URLSearchParams(query);
  if (!params.has('q') && !params.has('url')) return query;
  params.delete('q');
  params.delete('url');
  return params.toString();
}

// A cloud-only book can lose its final backup while its metadata and study history remain.
export function needsBookFile(book: Book) {
  return (
    getLearningBoredPrivateBetaPolicy().active &&
    !book.uploadedAt &&
    !book.downloadedAt &&
    (!book.filePath || isValidURL(book.filePath))
  );
}
