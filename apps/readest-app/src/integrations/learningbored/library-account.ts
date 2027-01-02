import { getLearningBoredPrivateBetaPolicy } from './private-beta-policy';
import { requireTransferOwner, transferLifetime, transferOwner } from './transfer-account';

// The web Reader keeps its library, per-book configs and pending edits in module-level
// stores. Once opened, their owner cannot change during this document's lifetime.
let subject: string | null | undefined;
let opened = false;
let retiring = false;

export function restartLibrary() {
  window.location.replace('/library');
}

export function selectLibraryAccount(next: string | null) {
  if (!getLearningBoredPrivateBetaPolicy().active) return true;
  if (opened && subject !== next) retiring = true;
  if (retiring) return false;
  subject = next;
  return true;
}

export function libraryDatabaseName(base: string) {
  // Before AuthProvider mounts, Readest can run its local backup migration. The old
  // library remains available signed out. Never attach it to the next signed-in user.
  if (subject === undefined) return base;
  opened = true;
  return subject ? `${base}:learningbored:v1:${encodeURIComponent(subject)}` : base;
}

export function librarySyncOwner() {
  if (!getLearningBoredPrivateBetaPolicy().active) return undefined;
  if (retiring || !subject) throw new Error('No active library account.');
  opened = true;
  return requireTransferOwner(subject);
}

// A signed-out, unowned library can still be exported. A locked learner's
// database must never look like that library while sign-out is pending.
export function beginLibraryExport() {
  if (!getLearningBoredPrivateBetaPolicy().active) return;
  const owner = subject;
  const lifetime = transferLifetime();
  const check = () => {
    if (
      retiring ||
      owner === undefined ||
      owner !== subject ||
      lifetime !== transferLifetime() ||
      owner !== transferOwner()
    ) {
      throw new Error('The active library account changed.');
    }
  };
  check();
  opened = true;
  return check;
}
