import type { TransferItem } from '@/store/transferStore';
import { getLearningBoredPrivateBetaPolicy } from './private-beta-policy';

export type TransferSession = { user: { id: string }; access_token: string };

// Private copies stopped by the user need their own explicit Retry.
export function canRetryInBulk(transfer: TransferItem) {
  return (
    transfer.status === 'failed' ||
    (transfer.status === 'cancelled' && !getLearningBoredPrivateBetaPolicy().active)
  );
}

// Only the existing Supabase auth callback can establish the account. Hold its
// token in memory and never serialize it with the queue or an upload attempt.
let active: { subject: string; token: string } | null = null;
let lifetime = 0;

// Renewing a token keeps the library open. A lock retires all work from the
// previous session, even if the same learner later signs in again.
export function transferLifetime() {
  return lifetime;
}

export function updateTransferSession(session: TransferSession | null) {
  if (!getLearningBoredPrivateBetaPolicy().active) return false;
  const previous = active?.subject;
  active =
    session?.user.id && session.access_token
      ? { subject: session.user.id, token: session.access_token }
      : null;
  if (previous === active?.subject) return false;
  lifetime++;
  return true;
}

// undefined is ordinary Readest. null blocks private transfers, including
// during the gap between a cross-tab switch and the canonical auth callback.
export function transferOwner(): string | null | undefined {
  if (!getLearningBoredPrivateBetaPolicy().active) return undefined;
  try {
    if (
      active &&
      localStorage.getItem('token') === active.token &&
      JSON.parse(localStorage.getItem('user') ?? 'null')?.id === active.subject
    ) {
      return active.subject;
    }
  } catch {
    // Denied or corrupt browser storage cannot establish an owner.
  }
  return null;
}

export function requireTransferOwner(expected?: string) {
  const owner = transferOwner();
  if (owner === null || (expected !== undefined && owner !== expected)) {
    throw new Error('The active transfer account changed.');
  }
  return owner;
}

export function transferToken(subject: string) {
  requireTransferOwner(subject);
  return active?.token;
}
