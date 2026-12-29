import { cleanup, render, waitFor } from '@testing-library/react';
import { VirtuosoGrid } from 'react-virtuoso';
import { afterEach, expect, it } from 'vitest';
import { page } from 'vitest/browser';
import '@/styles/globals.css';
import '@/integrations/storybored/atlas.css';
import '@/integrations/storybored/library-atlas.css';

afterEach(() => {
  cleanup();
  document.documentElement.removeAttribute('data-storybored');
});

it.each([390, 820, 1920, 2560])(
  'keeps the same number of books per row after scrolling at %ipx',
  async (width) => {
    await page.viewport(width, 720);
    document.documentElement.setAttribute('data-storybored', '');
    const { getByTestId } = render(
      <div data-sb-library>
        <div className='bookshelf'>
          <VirtuosoGrid
            style={{ height: 400 }}
            totalCount={500}
            listClassName='bookshelf-items grid gap-x-4 px-4 sm:gap-x-0 sm:px-2'
            itemContent={(index) => <div style={{ height: 100 }}>Book {index}</div>}
          />
        </div>
      </div>,
    );
    const scroller = getByTestId('virtuoso-scroller');
    const list = getByTestId('virtuoso-item-list');
    const columns = getComputedStyle(list).gridTemplateColumns.split(' ').length;
    expect(columns).toBeGreaterThan(1);
    await waitFor(() => expect(list.children.length).toBeGreaterThan(columns));

    // The first book of row 11 must stay in the first column and land at the viewport top.
    scroller.scrollTop = 1000;
    await waitFor(() => {
      const first = list.querySelector(`[data-index="${10 * columns}"]`);
      expect(first).toBeTruthy();
      expect(first?.getBoundingClientRect().top).toBeCloseTo(
        scroller.getBoundingClientRect().top,
        0,
      );
      expect(first?.getBoundingClientRect().left).toBeCloseTo(list.getBoundingClientRect().left, 0);
    });
  },
);
