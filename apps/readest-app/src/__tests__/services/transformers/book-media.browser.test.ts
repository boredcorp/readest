import { expect, test } from 'vitest';
import { protectPageBackground, sanitizerTransformer } from '@/services/transformers/sanitizer';
import { mountAdditionalFonts } from '@/styles/fonts';
import type { ViewSettings } from '@/types/book';

test.each(['inline', 'blob'])(
  'keeps %s chapter images local without breaking links',
  async (mode) => {
    // A real, decodable test-server image stands in for an illustration on the network.
    const network = new URL('/icon-tiny.png', location.origin).href;
    const control = new Image();
    control.src = network;
    await control.decode();
    expect(control.naturalWidth).toBeGreaterThan(0);

    const svg = '<svg xmlns="http://www.w3.org/2000/svg" width="12" height="12"></svg>';
    const asset = URL.createObjectURL(new Blob([svg], { type: 'image/svg+xml' }));
    const inline = 'data:image/svg+xml;base64,' + btoa(svg);
    const frame = document.createElement('iframe');
    frame.setAttribute('sandbox', 'allow-same-origin allow-scripts');
    let chapter: string | undefined;
    try {
      const content = await sanitizerTransformer.transform({
        bookKey: 'fixture',
        content: `<html xmlns="http://www.w3.org/1999/xhtml"><head></head><body>
        <img src="${network}" alt="Remote illustration" />
        <img src="${asset}" alt="Packaged illustration" />
        <img src="${inline}" alt="Inline illustration" />
        <a href="${network}">Illustration credit</a>
      </body></html>`,
        viewSettings: {} as ViewSettings,
        userLocale: 'en',
        isFixedLayout: false,
        transformers: [],
      });
      const loaded = new Promise<void>((resolve) => {
        frame.onload = () => resolve();
      });
      if (mode === 'inline') {
        frame.srcdoc = content;
      } else {
        chapter = URL.createObjectURL(new Blob([content], { type: 'application/xhtml+xml' }));
        frame.src = chapter;
      }
      document.body.append(frame);
      await loaded;
      const doc = frame.contentDocument!;
      expect(Array.from(doc.images, (image) => image.naturalWidth)).toEqual([0, 12, 12]);
      expect(doc.querySelector('a')?.getAttribute('href')).toBe(network);
      await mountAdditionalFonts(doc, true);
      expect(doc.head.querySelectorAll('link[rel="stylesheet"], style')).toHaveLength(0);
      doc.documentElement.style.backgroundImage = `url("${network}")`;
      doc.body.style.backgroundImage = `url("${asset}")`;
      protectPageBackground(doc);
      expect(doc.documentElement.style.backgroundImage).toBe('none');
      expect(doc.body.style.backgroundImage).toContain(asset);
    } finally {
      frame.remove();
      URL.revokeObjectURL(asset);
      if (chapter) URL.revokeObjectURL(chapter);
    }
  },
);
