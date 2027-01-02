import { useCallback, useEffect, useRef, useState } from 'react';
import { supabase } from '@/utils/supabase';
import { restartLibrary } from './library-account';
import { clearOtherCaptures } from './study-storage';

const KEY = 'learningbored.pending-sign-out.v1';

// The SDK can return { error } while retaining its session. Store only the
// subject so a reload or another tab cannot silently resume the same library.
function pendingOwner() {
  for (const storage of ['localStorage', 'sessionStorage'] as const) {
    try {
      const owner = window[storage].getItem(KEY);
      if (owner) return owner;
    } catch {}
  }
  return null;
}

function lockStorage(subject: string) {
  clearOtherCaptures(null, subject);
  try {
    const mirrored = JSON.parse(localStorage.getItem('user') ?? 'null')?.id;
    if (!mirrored || mirrored === subject) {
      localStorage.removeItem('token');
      localStorage.removeItem('refresh_token');
      localStorage.removeItem('user');
    }
    localStorage.setItem(KEY, subject);
  } catch {
    try {
      sessionStorage.setItem(KEY, subject);
    } catch {
      // The in-memory gate still protects this document if storage is denied.
    }
  }
}

export function usePrivateSignOut(active: boolean, lock: () => void) {
  const subject = useRef<string | null>(null);
  const [status, setStatus] = useState<'idle' | 'pending' | 'failed'>('idle');
  const pending = useRef<'pending' | 'failed' | 'retired' | null>(null);

  const retire = useCallback(() => {
    pending.current = 'retired';
    setStatus('pending');
    for (const storage of ['localStorage', 'sessionStorage'] as const) {
      try {
        if (window[storage].getItem(KEY) === subject.current) window[storage].removeItem(KEY);
      } catch {
        // A leftover marker is scoped to the outgoing account.
      }
    }
    restartLibrary();
  }, []);

  const observe = useCallback(
    (next: string | null, signedOut: boolean) => {
      if (!active) return true;
      if (pending.current) {
        // Neither a token refresh nor a failed refresh may reopen this document.
        // An SDK SIGNED_OUT callback can precede the signOut() result.
        if (
          pending.current !== 'retired' &&
          ((next && next !== subject.current) || (signedOut && pending.current === 'failed'))
        ) {
          retire();
        }
        return false;
      }
      const saved = pendingOwner();
      subject.current = next;
      if (!saved || signedOut || (next && saved !== next)) return true;
      subject.current = saved;
      pending.current = 'failed';
      lock();
      setStatus('failed');
      return false;
    },
    [active, lock, retire],
  );

  useEffect(() => {
    if (!active) return;
    const onStorage = (event: StorageEvent) => {
      if (event.key === KEY && event.newValue) observe(subject.current, false);
    };
    window.addEventListener('storage', onStorage);
    return () => window.removeEventListener('storage', onStorage);
  }, [active, observe]);

  const attempt = useCallback(
    async (requestedBy?: string) => {
      const owner = subject.current;
      if (!owner || pending.current === 'pending' || pending.current === 'retired') return;
      if (!pending.current) {
        // A detached account page may still hold the previous learner's logout callback.
        if (requestedBy !== owner) return;
        lock();
        lockStorage(owner);
      }
      pending.current = 'pending';
      setStatus('pending');
      try {
        // A retry can race a sign-in elsewhere. Never sign out the incoming account.
        const { data, error } = await supabase.auth.getSession();
        if (error) throw error;
        if (pending.current !== 'pending') return;
        if (data.session?.user.id === owner) {
          const { error } = await supabase.auth.signOut();
          if (error) throw error;
        }
        if (pending.current === 'pending') retire();
      } catch {
        if (pending.current !== 'pending') return;
        pending.current = 'failed';
        setStatus('failed');
      }
    },
    [lock, retire],
  );

  return { observe, attempt, status };
}
