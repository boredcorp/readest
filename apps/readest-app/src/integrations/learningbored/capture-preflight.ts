import {
  createStudyGenerationRequestSchema,
  MIN_SELECTED_PASSAGE_LENGTH,
  MAX_SELECTED_PASSAGE_LENGTH,
} from '@learningbored/sdk';
import type { BookFormat } from '@/types/book';
import type { LearningBoredCreateGenerationInput, LearningBoredReaderDocument } from './client';
import { assertLearningBoredPdfCaptureSupported } from './pdf-support';
import type { LearningBoredCapturedPassage } from './types';

export const CAPTURE_NOT_SENT =
  'Board request not sent. Check the book details or select another passage.';

/** Validate before replacing a capture and before submitting a restored one. */
export function prepareCaptureRequest(
  document: LearningBoredReaderDocument,
  passage: LearningBoredCapturedPassage,
  structuralOnly: boolean,
): LearningBoredCreateGenerationInput | null {
  if (passage.bookId !== document.bookId) return null;
  const { author, ...details } = document;
  const { selectedText, surroundingContext, contextOffset, location, chapter } = passage;
  const { shape } = createStudyGenerationRequestSchema;
  // Author and chapter are optional display labels. Never shorten the title,
  // change the locator or rewrite passage evidence to satisfy a limit.
  const request = {
    document:
      author && shape.document.unwrap().shape.author.safeParse(author).success ? document : details,
    selectedText,
    surroundingContext,
    contextOffset,
    ...(chapter && shape.chapter.safeParse(chapter).success ? { chapter } : {}),
    ...(location.pageLabel ? { pageLabel: location.pageLabel } : {}),
    location,
    // The chosen display shape must never change the generation fingerprint.
    recallItemTarget: 6,
    allowFigures: !structuralOnly,
    allowScaffold: true,
  };
  return createStudyGenerationRequestSchema.safeParse(request).success ? request : null;
}

// Keep the exact UTF-16 offsets the API checks. Never trim a selection to make it fit.
export function isSupportedPassageLength(text: string) {
  return text.length >= MIN_SELECTED_PASSAGE_LENGTH && text.length <= MAX_SELECTED_PASSAGE_LENGTH;
}

/** Runs the format gate before asking the reader to construct a locator. */
export function getLearningBoredCaptureCfi<T extends string | null | undefined>(
  documentFormat: BookFormat,
  getCfi: () => T,
): T {
  assertLearningBoredPdfCaptureSupported(documentFormat);
  return getCfi();
}
