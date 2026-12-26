import type { Book, BookConfig } from '@/types/book';
import { getLearningBoredPrivateBetaPolicy } from './private-beta-policy';

// Different worksheets can share every metadata field. Keep that metadata on
// the book, but only use its file hash for private imports and sync lookups.
export function getBookLookupMetaHash(metaHash?: string): string | undefined {
  return getLearningBoredPrivateBetaPolicy().active ? undefined : metaHash;
}

export function matchesSyncedBook(
  record: Pick<BookConfig, 'bookHash' | 'metaHash'>,
  book: Pick<Book, 'hash' | 'metaHash'>,
): boolean {
  return (
    record.bookHash === book.hash ||
    (!!record.metaHash && record.metaHash === getBookLookupMetaHash(book.metaHash))
  );
}

export function getLearningBoredBookId(bookKey: string, book?: Book): string {
  return book?.hash?.trim() || book?.metaHash?.trim() || bookKey;
}
