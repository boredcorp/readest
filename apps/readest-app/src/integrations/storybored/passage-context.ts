import { precedingContextLimit } from '../../../../../../packages/types/dist/scene-generation.js';

const BLOCK_ELEMENTS = new Set([
  'address',
  'article',
  'aside',
  'blockquote',
  'dd',
  'div',
  'dl',
  'dt',
  'figcaption',
  'figure',
  'footer',
  'h1',
  'h2',
  'h3',
  'h4',
  'h5',
  'h6',
  'header',
  'li',
  'main',
  'ol',
  'p',
  'pre',
  'section',
  'table',
  'tbody',
  'td',
  'tfoot',
  'th',
  'thead',
  'tr',
  'ul',
]);

const SKIPPED_ELEMENTS = new Set([
  'button',
  'input',
  'nav',
  'noscript',
  'option',
  'rp',
  'rt',
  'select',
  'script',
  'style',
  'template',
  'textarea',
]);

const SENTENCE_TERMINATORS = new Set(['.', '!', '?', '。', '！', '？']);
const SENTENCE_CLOSERS = new Set(['"', "'", '”', '’', '»', '›', ')', ']', '}']);

function ownerDocument(node: Node): Document | undefined {
  return node.nodeType === 9 ? (node as Document) : (node.ownerDocument ?? undefined);
}

function isInside(root: Element, node: Node): boolean {
  return node === root || root.contains(node);
}

function serializeFragment(fragment: DocumentFragment): string {
  let output = '';

  const visit = (node: Node): void => {
    if (node.nodeType === 3) {
      output += node.nodeValue?.replace(/\s+/g, ' ') ?? '';
      return;
    }

    if (node.nodeType !== 1 && node.nodeType !== 11) return;

    if (node.nodeType === 11) {
      node.childNodes.forEach(visit);
      return;
    }

    const element = node as Element;
    const tagName = element.tagName.toLowerCase();

    if (
      SKIPPED_ELEMENTS.has(tagName) ||
      element.hasAttribute('hidden') ||
      element.getAttribute('aria-hidden') === 'true' ||
      element.getAttribute('role') === 'navigation' ||
      element.getAttribute('role') === 'toolbar'
    ) {
      return;
    }

    if (tagName === 'br') {
      output += '\n';
      return;
    }

    element.childNodes.forEach(visit);

    if (BLOCK_ELEMENTS.has(tagName)) {
      output += '\n\n';
    }
  };

  visit(fragment);

  return output
    .replace(/[\t\f\v ]+/g, ' ')
    .replace(/ *\n */g, '\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}

function fallbackSentenceStarts(text: string): number[] {
  const starts = [0];

  for (let index = 0; index < text.length; index += 1) {
    if (!SENTENCE_TERMINATORS.has(text[index]!)) continue;

    let end = index + 1;
    while (end < text.length && SENTENCE_CLOSERS.has(text[end]!)) end += 1;

    let next = end;
    while (next < text.length && /\s/u.test(text[next]!)) next += 1;
    if (next < text.length) starts.push(next);
  }

  return starts;
}

function sentenceStarts(text: string, locale?: string): number[] {
  if (typeof Intl.Segmenter !== 'function') return fallbackSentenceStarts(text);

  try {
    const segments = new Intl.Segmenter(locale ?? 'en', { granularity: 'sentence' }).segment(text);
    const starts: number[] = [];

    for (const segment of segments) {
      starts.push(segment.index);
    }

    return starts;
  } catch {
    return fallbackSentenceStarts(text);
  }
}

function paragraphStarts(text: string): number[] {
  const starts: number[] = [0];
  let index = text.indexOf('\n\n');

  while (index !== -1) {
    let start = index + 2;
    while (start < text.length && text[start] === '\n') start += 1;
    if (start < text.length) starts.push(start);
    index = text.indexOf('\n\n', start);
  }

  return starts;
}

function wordStartAtOrAfter(text: string, minimum: number): number {
  for (let index = minimum; index < text.length; index += 1) {
    if (/\s/u.test(text[index]!)) {
      let start = index + 1;
      while (start < text.length && /\s/u.test(text[start]!)) start += 1;
      return start;
    }
  }

  // The hard limit is measured in UTF-16 code units.
  return /[\uDC00-\uDFFF]/.test(text[minimum]!) ? minimum + 1 : minimum;
}

function boundedBeforeContext(text: string, locale?: string): string {
  if (text.length <= precedingContextLimit) return text;

  const minimum = text.length - precedingContextLimit;
  const boundaries = sentenceStarts(text, locale);
  const candidates = [...paragraphStarts(text), ...boundaries]
    .filter((start) => start >= minimum && start < text.length)
    .sort((left, right) => left - right);
  const start = candidates[0] ?? wordStartAtOrAfter(text, minimum);

  return text.slice(start).trim();
}

export function getSelectionContext(selectionRange: Range, locale?: string): string | undefined {
  if (selectionRange.collapsed) return undefined;
  const startDocument = ownerDocument(selectionRange.startContainer);
  const endDocument = ownerDocument(selectionRange.endContainer);

  if (!startDocument || startDocument !== endDocument) return undefined;

  const root = startDocument.body ?? startDocument.documentElement;
  if (
    !root ||
    !isInside(root, selectionRange.startContainer) ||
    !isInside(root, selectionRange.endContainer)
  ) {
    return undefined;
  }

  try {
    const before = startDocument.createRange();
    before.selectNodeContents(root);
    before.setEnd(selectionRange.startContainer, selectionRange.startOffset);

    return boundedBeforeContext(serializeFragment(before.cloneContents()), locale) || undefined;
  } catch {
    return undefined;
  }
}
