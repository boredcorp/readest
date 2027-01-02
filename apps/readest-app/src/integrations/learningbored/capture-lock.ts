// A single origin lock covers capture slots, including migration and account-wide
// removal. Keep identifiers out of the name and never hold this lock over a request.
export async function withCaptureLock(
  privateStudy: boolean,
  operation: (available: boolean) => void,
): Promise<void> {
  if (!privateStudy) return operation(true);
  let entered = false;
  try {
    if (navigator.locks) {
      await navigator.locks.request('learningbored.reader-captures', () => {
        entered = true;
        operation(true);
      });
      return;
    }
  } catch (error) {
    if (entered) throw error;
  }
  // Keep the live selection usable without racing another tab's saved copy.
  operation(false);
}
