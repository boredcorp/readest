import { MIN_SELECTED_PASSAGE_LENGTH, MAX_SELECTED_PASSAGE_LENGTH } from '@learningbored/sdk';
import type { BookFormat } from '@/types/book';
import { assertLearningBoredPdfCaptureSupported } from './pdf-support';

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
