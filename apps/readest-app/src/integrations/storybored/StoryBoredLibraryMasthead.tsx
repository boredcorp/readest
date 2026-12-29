import { useEffect, useId, useState, type ReactNode } from 'react';
import { ArrowRight, BookOpen, Plus, Sparkles } from 'lucide-react';
import { formatAuthors } from '@/utils/book';
import { getProgressPercentage } from '@/app/library/components/ReadingProgress';
import { LibraryLandscape } from './LibraryLandscape';

import { useAuth } from '@/context/AuthContext';
import StoryBoredLibraryHint from './StoryBoredLibraryHint';
import { useTranslation } from '@/hooks/useTranslation';
import { isLegacyUnownedCloudBook } from '@/services/cloudLibraryModel';
import { isCurrentCloudOrigin } from '@/services/cloudOwnerSession';
import type { Book } from '@/types/book';
import type { AppService } from '@/types/system';
import { canOpenStoryBoredMarketplaceBook } from './marketplace';

interface LibraryMastheadProps {
  books: Book[];
  lastOpenBooks: string[];
  app: Pick<AppService, 'isBookAvailable'>;
  onOpen: (hash: string) => void;
  onImport: () => void;
  children?: ReactNode;
}

function canResume(book: Book, userId?: string) {
  return (
    !book.deletedAt &&
    book.readingStatus !== 'finished' &&
    book.readingStatus !== 'unread' &&
    book.cloudOperation !== 'delete_pending' &&
    book.cloudOperation !== 'tombstoned' &&
    !isLegacyUnownedCloudBook(book) &&
    (!(book.marketplace || book.libraryOrigin?.kind === 'cloud') || !!userId) &&
    isCurrentCloudOrigin(book.libraryOrigin) &&
    canOpenStoryBoredMarketplaceBook(book, userId)
  );
}

function useResumableBook(
  books: Book[],
  lastOpenBooks: string[],
  app: LibraryMastheadProps['app'],
  onOpen: LibraryMastheadProps['onOpen'],
) {
  const { isReady, user } = useAuth();
  const userId = isReady ? user?.id : undefined;
  const [available, setAvailable] = useState<{ book: Book; userId?: string } | null>(null);

  useEffect(() => {
    let cancelled = false;
    const recent = new Set(lastOpenBooks);
    // Keep the shelf's own ordering. A freshly imported book has no reading session.
    const candidates = books
      .filter((book) => recent.has(book.hash) && canResume(book, userId))
      .sort((a, b) => b.updatedAt - a.updatedAt);
    const checkAvailability = async () => {
      for (const book of candidates) {
        const ready = await app.isBookAvailable(book).catch(() => false);
        if (cancelled) return;
        if (ready && canResume(book, userId)) {
          setAvailable({ book, userId });
          return;
        }
      }
      setAvailable(null);
    };
    void checkAvailability();
    return () => {
      cancelled = true;
    };
  }, [books, lastOpenBooks, userId, app]);

  const current =
    available &&
    available.userId === userId &&
    books.includes(available.book) &&
    lastOpenBooks.includes(available.book.hash) &&
    canResume(available.book, userId)
      ? available.book
      : null;

  const resume = () => {
    if (current && canResume(current, userId)) onOpen(current.hash);
  };
  return { current, resume };
}

export default function StoryBoredLibraryMasthead({
  books,
  lastOpenBooks,
  app,
  onOpen,
  onImport,
  children,
}: LibraryMastheadProps) {
  const _ = useTranslation();
  const titleId = useId();
  const { current, resume } = useResumableBook(books, lastOpenBooks, app, onOpen);

  const percent = current && getProgressPercentage(current);
  return (
    <>
      <div className='sb-feature'>
        <LibraryLandscape book={current} />
        <div className='sb-feature-copy'>
          {current ? (
            <>
              <div className='sb-kicker'>
                <BookOpen size={16} aria-hidden='true' />
                {_('Now reading')}
              </div>
              <h2 id={titleId} title={current.title} dir='auto'>
                {current.title}
              </h2>
              {current.author && (
                <p className='sb-author' dir='auto'>
                  {formatAuthors(current.author, current.primaryLanguage)}
                </p>
              )}
              {percent !== null && Number.isFinite(percent) && (
                <div className='sb-progress'>
                  <progress max={100} value={percent} aria-labelledby={titleId} />
                  <span>{percent}%</span>
                </div>
              )}
              <button
                type='button'
                className='sb-primary'
                aria-describedby={titleId}
                onClick={resume}
              >
                {_('Continue reading')}
                <ArrowRight size={17} aria-hidden='true' />
              </button>
            </>
          ) : (
            <>
              <div className='sb-kicker'>
                <Sparkles size={16} aria-hidden='true' /> StoryBored
              </div>
              <h2>{_('Choose a book to begin.')}</h2>
              <button type='button' className='sb-primary' onClick={onImport}>
                <Plus size={18} aria-hidden='true' />
                {_('Import a book')}
              </button>
            </>
          )}
        </div>
      </div>
      <div className='sb-shelf-heading'>
        <h1>{_('Your Library')}</h1>
        <p>
          <StoryBoredLibraryHint />
        </p>
        {children}
      </div>
    </>
  );
}
