import { afterEach, beforeEach, describe, test, expect, vi } from 'vitest';
import { updateTransferSession } from '@/integrations/learningbored/transfer-account';
import { RSVPController } from '@/services/rsvp/RSVPController';
import { FoliateView } from '@/types/view';

function makeTextNode(text: string): Text {
  return { nodeType: Node.TEXT_NODE, textContent: text } as unknown as Text;
}

function makeDoc(text: string): Document {
  const textNode = makeTextNode(text);
  const body = {
    nodeType: Node.ELEMENT_NODE,
    tagName: 'BODY',
    childNodes: [textNode],
    ownerDocument: null as unknown as Document,
  } as unknown as HTMLElement;

  const doc = {
    body,
    createRange: vi.fn().mockReturnValue({
      setStart: vi.fn(),
      setEnd: vi.fn(),
    }),
    defaultView: {
      getComputedStyle: vi.fn().mockReturnValue({ display: 'block', visibility: 'visible' }),
    },
  } as unknown as Document;

  (body as unknown as { ownerDocument: Document }).ownerDocument = doc;
  (textNode as unknown as { ownerDocument: Document }).ownerDocument = doc;
  return doc;
}

function createMockView(primaryIndex: number, docs: Document[]): FoliateView {
  return {
    renderer: {
      primaryIndex,
      getContents: vi.fn().mockReturnValue(docs.map((doc, i) => ({ doc, index: i }))),
    },
    book: { toc: [] },
    language: { isCJK: false },
    tts: null,
    getCFI: vi.fn().mockReturnValue('epubcfi(/6/4!/4/2/1:0)'),
    resolveCFI: vi.fn().mockReturnValue({ anchor: vi.fn().mockReturnValue(new Range()) }),
  } as unknown as FoliateView;
}

describe('RSVPController', () => {
  describe('speed reading recovery', () => {
    const legacyKey = 'readest_rsvp_pos_moon';
    const legacy = { cfi: 'unowned', wordText: 'legacy' };
    const create = (key = 'moon-session') =>
      new RSVPController(createMockView(0, [makeDoc('Silver orbit')]), key);

    function signIn(id: string, token = 'fictional-' + id) {
      localStorage.setItem('user', JSON.stringify({ id }));
      localStorage.setItem('token', token);
      updateTransferSession({ user: { id }, access_token: token });
    }

    beforeEach(() => {
      vi.stubEnv('NEXT_PUBLIC_LEARNINGBORED_DEPLOYMENT_PROFILE', 'private_beta');
      localStorage.clear();
    });

    afterEach(() => {
      updateTransferSession(null);
      localStorage.clear();
      vi.unstubAllEnvs();
    });

    test('resumes only the current learner’s position in the same book across sessions', () => {
      localStorage.setItem(legacyKey, JSON.stringify(legacy));
      signIn('cedar');
      const cedar = create();
      expect(cedar.getStoredPosition()).toBeNull();
      cedar.start();
      cedar.skipForward(1);
      cedar.stop();
      const saved = cedar.getStoredPosition();
      expect(saved?.wordText).toBe('orbit');
      expect(create('other-session').getStoredPosition()).toBeNull();

      signIn('elm');
      const elm = create('moon-another');
      const choice = vi.fn();
      elm.addEventListener('rsvp-start-choice', choice);
      elm.requestStart();
      expect(choice).toHaveBeenCalledWith(
        expect.objectContaining({
          detail: expect.objectContaining({ hasSavedPosition: false }),
        }),
      );
      const synced = { cfi: 'elm-place', wordText: 'Silver' };
      elm.seedPosition(synced);
      expect(elm.getStoredPosition()).toEqual(synced);
      signIn('cedar');
      expect(create('moon-again').getStoredPosition()).toEqual(saved);
      expect(localStorage.getItem(legacyKey)).toBe(JSON.stringify(legacy));
    });

    test('a stale controller cannot read, seed, overwrite or clear another account’s position', () => {
      signIn('cedar');
      const stale = create();
      stale.start();
      signIn('elm');
      const current = create();
      stale.seedPosition(legacy);
      expect(current.getStoredPosition()).toBeNull();
      const synced = { cfi: 'elm-place', wordText: 'orbit' };
      current.seedPosition(synced);
      stale.stop();
      expect(stale.getStoredPosition()).toBeNull();
      expect(current.getStoredPosition()).toEqual(synced);
      stale.startFromBeginning();
      stale.stop();
      expect(current.getStoredPosition()).toEqual(synced);
      signIn('cedar');
      expect(create().getStoredPosition()).toBeNull();
    });

    test('only an established session can save a position, including after a token refresh', () => {
      const guest = create();
      guest.seedPosition(legacy);
      expect(guest.getStoredPosition()).toBeNull();
      signIn('cedar');
      guest.seedPosition(legacy);
      const cedar = create();
      expect(cedar.getStoredPosition()).toBeNull();
      cedar.start();
      localStorage.setItem('token', 'fictional-renewed');
      cedar.stop();
      signIn('cedar', 'fictional-renewed');
      expect(cedar.getStoredPosition()).toBeNull();
      cedar.start();
      cedar.stop();
      expect(cedar.getStoredPosition()?.wordText).toBe('Silver');
      cedar.start();
      cedar.skipForward(1);
      updateTransferSession(null);
      cedar.stop();
      expect(cedar.getStoredPosition()).toBeNull();
      signIn('cedar');
      expect(create().getStoredPosition()?.wordText).toBe('Silver');
      expect(localStorage.getItem(legacyKey)).toBeNull();
    });

    test('ordinary Reader keeps its existing per-book position', () => {
      vi.stubEnv('NEXT_PUBLIC_LEARNINGBORED_DEPLOYMENT_PROFILE', undefined);
      vi.stubEnv('NEXT_PUBLIC_LEARNINGBORED_ENABLED', undefined);
      localStorage.setItem(legacyKey, JSON.stringify(legacy));
      const reader = create();
      expect(reader.getStoredPosition()).toEqual(legacy);
      reader.startFromBeginning();
      expect(localStorage.getItem(legacyKey)).toBeNull();
      reader.stop();
      expect(create().getStoredPosition()?.wordText).toBe('Silver');
    });
  });

  describe('start()', () => {
    test('extracts words from primary spine document only', () => {
      const ch1Doc = makeDoc('Hello world');
      const ch2Doc = makeDoc('Foo bar baz');
      const view = createMockView(0, [ch1Doc, ch2Doc]);
      const controller = new RSVPController(view, 'test-book-abc123');

      controller.start();

      // Should only have words from doc at primaryIndex 0
      expect(controller.currentState.words.length).toBe(2);
      expect(controller.currentState.words[0]!.text).toBe('Hello');
      expect(controller.currentState.words[1]!.text).toBe('world');
    });

    test('sets active state after start', () => {
      const doc = makeDoc('one two three');
      const view = createMockView(0, [doc]);
      const controller = new RSVPController(view, 'test-book-abc123');

      controller.start();

      expect(controller.currentState.active).toBe(true);
      expect(controller.currentState.currentIndex).toBe(0);
    });

    test('uses secondary doc when primaryIndex is 1', () => {
      const ch1Doc = makeDoc('Hello world');
      const ch2Doc = makeDoc('Foo bar');
      const view = createMockView(1, [ch1Doc, ch2Doc]);
      const controller = new RSVPController(view, 'test-book-abc123');

      controller.start();

      expect(controller.currentState.words.length).toBe(2);
      expect(controller.currentState.words[0]!.text).toBe('Foo');
    });
  });

  describe('currentDisplayWord', () => {
    test('returns full word when splitHyphens is false', () => {
      const doc = makeDoc('well-known');
      const view = createMockView(0, [doc]);
      const controller = new RSVPController(view, 'test-book-abc123');
      controller.setSplitHyphens(false);
      controller.start();

      expect(controller.currentDisplayWord?.text).toBe('well-known');
    });

    test('returns first part only when splitHyphens is true', () => {
      const doc = makeDoc('well-known');
      const view = createMockView(0, [doc]);
      const controller = new RSVPController(view, 'test-book-abc123');
      controller.setSplitHyphens(true);
      controller.start();

      expect(controller.currentDisplayWord?.text).toBe('well-');
    });

    test('returns unsplit word when splitHyphens is true but no hyphen pattern', () => {
      const doc = makeDoc('hello');
      const view = createMockView(0, [doc]);
      const controller = new RSVPController(view, 'test-book-abc123');
      controller.setSplitHyphens(true);
      controller.start();

      expect(controller.currentDisplayWord?.text).toBe('hello');
    });
  });

  describe('ORP calculation', () => {
    test('places ORP near the start of short Latin words', () => {
      const doc = makeDoc('Hello world');
      const view = createMockView(0, [doc]);
      const controller = new RSVPController(view, 'test-book-abc123');
      controller.start();

      const words = controller.currentState.words;
      // 5-letter words: ORP at index 1
      expect(words[0]!.orpIndex).toBe(1);
      expect(words[1]!.orpIndex).toBe(1);
    });

    test('places ORP based on letter count for Cyrillic words', () => {
      // "Привет" = 6 letters, "мир" = 3 letters
      const doc = makeDoc('Привет мир');
      const view = createMockView(0, [doc]);
      const controller = new RSVPController(view, 'test-book-abc123');
      controller.start();

      const words = controller.currentState.words;
      expect(words[0]!.text).toBe('Привет');
      // 6-letter word should have ORP at index 2 (same as Latin "Hellos")
      expect(words[0]!.orpIndex).toBe(2);
      expect(words[1]!.text).toBe('мир');
      // 3-letter word: ORP at index 0
      expect(words[1]!.orpIndex).toBe(0);
    });

    test('places ORP based on letter count for accented Latin words', () => {
      // "naïve" = 5 letters with combining/precomposed diacritic
      const doc = makeDoc('naïve');
      const view = createMockView(0, [doc]);
      const controller = new RSVPController(view, 'test-book-abc123');
      controller.start();

      const words = controller.currentState.words;
      expect(words[0]!.text).toBe('naïve');
      // Should be treated as a 5-letter word, ORP at index 1
      expect(words[0]!.orpIndex).toBe(1);
    });
  });

  describe('duplicate word blank insertion', () => {
    test('inserts blank between two consecutive identical words', () => {
      const doc = makeDoc('the the cat');
      const view = createMockView(0, [doc]);
      const controller = new RSVPController(view, 'test-book-abc123');
      controller.start();

      const words = controller.currentState.words;
      expect(words[0]!.text).toBe('the');
      expect(words[1]!.text).toBe(' ');
      expect(words[2]!.text).toBe('the');
      expect(words[3]!.text).toBe('cat');
    });

    test('does not insert blank between different words', () => {
      const doc = makeDoc('the cat');
      const view = createMockView(0, [doc]);
      const controller = new RSVPController(view, 'test-book-abc123');
      controller.start();

      const words = controller.currentState.words;
      expect(words.length).toBe(2);
      expect(words[0]!.text).toBe('the');
      expect(words[1]!.text).toBe('cat');
    });
  });
});
