import { getLearningBoredPrivateBetaPolicy } from './private-beta-policy';

// Only an explicit user choice may change this device preference. Whole-settings
// saves (including sync in another tab) can contain an older value.
const AUTO_UPLOAD_KEY = 'learningbored.auto-upload.v1';

export function autoUploadEnabled(previous: boolean): boolean {
  if (!getLearningBoredPrivateBetaPolicy().active) return previous;
  try {
    const stored = localStorage.getItem(AUTO_UPLOAD_KEY);
    return stored === null ? previous : stored === 'true';
  } catch {
    return false;
  }
}

export function saveAutoUploadChoice(enabled: boolean): boolean {
  if (!getLearningBoredPrivateBetaPolicy().active) return true;
  try {
    localStorage.setItem(AUTO_UPLOAD_KEY, String(enabled));
    return true;
  } catch {
    return false;
  }
}

export function observeAutoUploadChoice(update: (enabled: boolean) => void) {
  if (!getLearningBoredPrivateBetaPolicy().active) return;
  const onStorage = ({ key }: StorageEvent) => {
    // Reread the latest choice even if the notification itself arrived late.
    if (key === AUTO_UPLOAD_KEY || key === null) update(autoUploadEnabled(false));
  };
  window.addEventListener('storage', onStorage);
  return () => window.removeEventListener('storage', onStorage);
}
