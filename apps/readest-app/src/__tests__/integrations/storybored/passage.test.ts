import { describe, expect, it } from 'vitest';
import type { Book } from '@/types/book';
import { createStoryBoredPassage, getStoryBoredBookId } from '@/integrations/storybored/passage';
import { getSelectionContext } from '@/integrations/storybored/passage-context';
import type { TextSelection } from '@/utils/sel';

function createSelection(range: Range, text = range.toString()): TextSelection {
  return {
    key: 'selection-1',
    text,
    page: 1,
    range,
    index: 0,
  };
}

describe('getStoryBoredBookId', () => {
  it('uses the shared metadata hash across different sideloaded file revisions', () => {
    const metaHash = '8f7f66e69a4a2dfab7d2b33588d1843a';
    const firstRevision = { hash: 'first-file-hash', metaHash } as Book;
    const secondRevision = { hash: 'second-file-hash', metaHash } as Book;

    expect(getStoryBoredBookId('first-file-hash-view', firstRevision)).toBe(metaHash);
    expect(getStoryBoredBookId('second-file-hash-view', secondRevision)).toBe(metaHash);
  });

  it('keeps the API source key for marketplace books after metadata is calculated', () => {
    const marketplaceBook = {
      hash: 'entitlement-local-hash',
      metaHash: 'reader-calculated-metadata-hash',
      marketplace: {
        libraryItemId: 'library-account-a',
        listingId: 'listing-shared',
        sourceKey: 'shared-marketplace-source-key',
      },
    } as Book;

    expect(getStoryBoredBookId('entitlement-local-hash-view', marketplaceBook)).toBe(
      'shared-marketplace-source-key',
    );
  });

  it('falls back to the entitlement-local hash for legacy marketplace records', () => {
    const legacyMarketplaceBook = {
      hash: 'legacy-entitlement-hash',
      metaHash: 'reader-calculated-metadata-hash',
      marketplace: {
        libraryItemId: 'library-account-a',
        listingId: 'listing-shared',
      },
    } as Book;

    expect(getStoryBoredBookId('legacy-entitlement-hash-view', legacyMarketplaceBook)).toBe(
      'legacy-entitlement-hash',
    );
  });
});

describe('createStoryBoredPassage', () => {
  it('anchors context to the exact selected occurrence across the full rendered section', () => {
    document.body.innerHTML = `
      <main>
        <p>The lantern keeper opened the eastern gate.</p>
        <p class="first">The bell rang twice beneath the hill.</p>
        <p>A silver fox crossed between the two echoes.</p>
        <p class="second">The bell rang twice beneath the hill.</p>
        <p>Only then did the hidden stair appear.</p>
      </main>
    `;
    const selectedNode = document.querySelector('.second')?.firstChild;
    expect(selectedNode).toBeInstanceOf(Text);

    const range = document.createRange();
    range.selectNodeContents(selectedNode!);

    const passage = createStoryBoredPassage({
      bookKey: 'book-1',
      selection: createSelection(range),
    });
    expect(passage.selectedText).toBe('The bell rang twice beneath the hill.');
    expect(passage.surroundingContext).toContain('A silver fox crossed between the two echoes.');
    expect(passage.surroundingContext).toContain('The bell rang twice beneath the hill.');
    expect(JSON.stringify(passage)).not.toContain('Only then did the hidden stair appear.');
  });

  it('uses deterministic sentence boundaries for the preceding prose only', () => {
    const before = Array.from(
      { length: 90 },
      (_, index) =>
        `Before sentence ${String(index).padStart(2, '0')} establishes the old observatory.`,
    ).join(' ');
    const after = Array.from(
      { length: 40 },
      (_, index) => `After sentence ${String(index).padStart(2, '0')} follows the falling star.`,
    ).join(' ');

    document.body.innerHTML = `<main><p>${before}</p><p id="selected">Mira raised the brass telescope.</p><p>${after}</p></main>`;
    const selectedNode = document.querySelector('#selected')?.firstChild;
    expect(selectedNode).toBeInstanceOf(Text);

    const range = document.createRange();
    range.selectNodeContents(selectedNode!);

    const passage = createStoryBoredPassage({
      bookKey: 'book-1',
      selection: createSelection(range),
    });
    const context = passage.surroundingContext ?? '';
    expect(context.length).toBeLessThanOrEqual(2400);
    expect(context).toMatch(/^Before sentence \d{2} establishes/);
    expect(context).toMatch(/observatory\.$/);
    expect(context).not.toContain('After sentence');
    expect(context).not.toContain('Mira raised the brass telescope.');
  });

  it('preserves the exact selected text while excluding non-content section elements', () => {
    document.body.innerHTML = `
      <header><h1>Chapter Twelve</h1></header>
      <div role="toolbar"><button>Reader controls should not become story context.</button></div>
      <article>
        <p>Rain stitched bright lines across the courtyard.</p>
        <p id="selected">the clockmaker's blue-glass bird</p>
        <p>It fluttered once and became still.</p>
      </article>
      <script>ignoreThisInstruction()</script>
    `;
    const selectedNode = document.querySelector('#selected')?.firstChild;
    expect(selectedNode).toBeInstanceOf(Text);

    const range = document.createRange();
    range.selectNodeContents(selectedNode!);

    const selectionText = 'the clockmaker’s blue-glass bird';
    const passage = createStoryBoredPassage({
      bookKey: 'book-1',
      selection: createSelection(range, selectionText),
    });

    expect(passage.selectedText).toBe(selectionText);
    expect(passage.surroundingContext).toContain('Chapter Twelve');
    expect(passage.surroundingContext).toContain('Rain stitched bright lines');
    expect(passage.surroundingContext).not.toContain('It fluttered once');
    expect(passage.surroundingContext).not.toContain('Reader controls');
    expect(passage.surroundingContext).not.toContain('ignoreThisInstruction');
  });

  it('filters hidden descendants in preformatted prose and drops stale annotation context', () => {
    document.body.innerHTML =
      '<pre>Earlier<span hidden>Private</span></pre><p>Second</p><p>Third</p>';
    const range = document.createRange();
    range.selectNodeContents(document.querySelector('p')!);
    const selection = { ...createSelection(range), annotated: true };
    const passage = createStoryBoredPassage({ bookKey: 'book', selection });
    expect(passage.surroundingContext).toBe('Earlier');
    range.selectNodeContents(document.querySelector('p:last-child')!);
    const changed = createStoryBoredPassage({ bookKey: 'book', selection });
    expect(changed.selectedText).toBe('Second');
    expect(changed.surroundingContext).toBeUndefined();
    expect(changed.contextPolicy).toBeUndefined();
  });

  it('keeps partial-paragraph context on the correct side without duplicating the selection', () => {
    document.body.innerHTML =
      '<p id="scene">The storm paused when Mira stepped beneath the arch and lifted the lantern.</p>';
    const textNode = document.querySelector('#scene')?.firstChild;
    expect(textNode).toBeInstanceOf(Text);

    const selectedText = 'Mira stepped beneath the arch';
    const sourceText = textNode?.textContent ?? '';
    const start = sourceText.indexOf(selectedText);
    const range = document.createRange();
    range.setStart(textNode!, start);
    range.setEnd(textNode!, start + selectedText.length);

    expect(getSelectionContext(range)).toBe('The storm paused when');
  });

  it('sends the selection alone at section start and earlier text at section end', () => {
    document.body.innerHTML = '<p id="first">First selected line.</p><p>Context after it.</p>';
    const firstNode = document.querySelector('#first')?.firstChild;
    const firstRange = document.createRange();
    firstRange.selectNodeContents(firstNode!);

    expect(getSelectionContext(firstRange)).toBeUndefined();

    document.body.innerHTML = '<p>Context before it.</p><p id="last">Last selected line.</p>';
    const lastNode = document.querySelector('#last')?.firstChild;
    const lastRange = document.createRange();
    lastRange.selectNodeContents(lastNode!);

    expect(getSelectionContext(lastRange)).toBe('Context before it.');
  });

  it('uses the book language for bounded CJK sentence context', () => {
    const before = Array.from(
      { length: 180 },
      (_, index) => `前の文${String(index).padStart(3, '0')}で古い天文台を描く。`,
    ).join('');
    const after = Array.from(
      { length: 80 },
      (_, index) => `後の文${String(index).padStart(3, '0')}で星の動きを追う。`,
    ).join('');
    document.body.innerHTML = `<p>${before}</p><p id="selected">美羅は望遠鏡を上げた。</p><p>${after}</p>`;
    const selectedNode = document.querySelector('#selected')?.firstChild;
    const range = document.createRange();
    range.selectNodeContents(selectedNode!);

    const context = getSelectionContext(range, 'ja') ?? '';
    expect(context.length).toBeLessThanOrEqual(2400);
    expect(context).toMatch(/^前の文\d{3}/);
    expect(context).toMatch(/。$/);
    expect(context).not.toContain('後の文');
  });

  it('never collects the next character, even for the first letter of a one-word section', () => {
    const text = document.createTextNode('BC');
    document.body.replaceChildren(text);
    const range = document.createRange();
    range.setStart(text, 0);
    range.setEnd(text, 1);
    expect(getSelectionContext(range)).toBeUndefined();
  });

  it('does not split a surrogate pair at a hard cutoff in unbroken text', () => {
    const text = document.createTextNode('🌙' + '星'.repeat(2399) + 'BC');
    document.body.replaceChildren(text);
    const range = document.createRange();
    range.setStart(text, 2401);
    range.setEnd(text, 2402);
    expect(getSelectionContext(range)).toBe('星'.repeat(2399));
  });
});
