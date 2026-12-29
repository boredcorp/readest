import { describe, it, expect, vi, afterEach } from 'vitest';
import { render, cleanup } from '@testing-library/react';

import BookCover from '@/components/BookCover';
import { Book } from '@/types/book';

vi.mock('next/image', () => ({
  __esModule: true,
  default: ({ fill: _fill, ...props }: Record<string, unknown>) => {
    // biome-ignore lint/a11y/useAltText: test mock; alt comes from spread props
    return <img {...props} />;
  },
}));

afterEach(cleanup);

const makeBook = (overrides?: Partial<Book>): Book =>
  ({
    hash: 'abc123',
    title: 'Test Book',
    author: 'Test Author',
    format: 'epub',
    coverImageUrl: 'https://example.com/cover.jpg',
    ...overrides,
  }) as Book;

describe('BookCover', () => {
  it.each(['crop', 'fit'] as const)('uses the title when a %s cover is missing', (coverFit) => {
    const cover = (coverImageUrl: Book['coverImageUrl']) => (
      <BookCover book={makeBook({ coverImageUrl })} coverFit={coverFit} />
    );
    const { container, rerender } = render(cover(undefined));
    const fallback = () => container.querySelector('.fallback-cover:not(.invisible)');
    expect(container.querySelector('img')).toBeNull();
    expect(fallback()?.textContent).toContain('Test Book');

    rerender(cover('/cover.png'));
    expect(container.querySelector('img')?.getAttribute('src')).toBe('/cover.png');
    expect(fallback()).toBeNull();

    rerender(cover(''));
    expect(container.querySelector('img')).toBeNull();
    expect(fallback()?.textContent).toContain('Test Author');
  });

  it('passes loading="lazy" to crop-mode Image', () => {
    const { container } = render(<BookCover book={makeBook()} coverFit='crop' />);
    const img = container.querySelector('img.cover-image');
    expect(img).toBeTruthy();
    expect(img?.getAttribute('loading')).toBe('lazy');
  });

  it('passes loading="lazy" to fit-mode Image', () => {
    const { container } = render(<BookCover book={makeBook()} coverFit='fit' />);
    const img = container.querySelector('img.cover-image');
    expect(img).toBeTruthy();
    expect(img?.getAttribute('loading')).toBe('lazy');
  });
});
