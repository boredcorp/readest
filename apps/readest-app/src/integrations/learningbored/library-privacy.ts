import type { Book } from '@/types/book';
import { getLearningBoredPrivateBetaPolicy } from './private-beta-policy';

/** Strip old searches even when navigating from a Reader tab opened before this update. */
export function libraryRouteParams(query: string) {
  if (!query || !getLearningBoredPrivateBetaPolicy().active) return query;
  const params = new URLSearchParams(query);
  if (!params.has('q')) return query;
  params.delete('q');
  return params.toString();
}

// A cloud-only book can lose its final backup while its metadata and study history remain.
export function needsBookFile(book: Book) {
  return (
    getLearningBoredPrivateBetaPolicy().active &&
    !book.uploadedAt &&
    !book.downloadedAt &&
    !book.filePath &&
    !book.url
  );
}
