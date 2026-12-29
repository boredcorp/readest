import BookCover from '@/components/BookCover';
import type { Book } from '@/types/book';
import { FlyingBook } from './FlyingBook';

const lights = [
  [15, 73],
  [30, 48],
  [41, 28],
  [49, 80],
  [64, 21],
  [72, 67],
  [87, 30],
  [90, 70],
];

// The cover is decorative here. The real title and resume button are in the text column.
export function LibraryLandscape({ book }: { book?: Book | null }) {
  const hasCover = book?.metadata?.coverImageUrl || book?.coverImageUrl;
  return (
    <div className='sb-valley' aria-hidden='true'>
      <div className='sb-valley-paint' />
      {lights.map(([left, top], index) => (
        <i
          key={index}
          style={{ left: left + '%', top: top + '%', animationDelay: -1.3 * index + 's' }}
        />
      ))}
      <div className='sb-west-book'>
        <FlyingBook tone='chestnut' />
      </div>
      <div className='sb-east-book'>
        <FlyingBook tone='plum' />
      </div>
      {book && hasCover ? (
        <div className='sb-resume-cover'>
          <BookCover book={book} showSpine />
        </div>
      ) : (
        <div className='sb-books-and-tea' />
      )}
    </div>
  );
}
