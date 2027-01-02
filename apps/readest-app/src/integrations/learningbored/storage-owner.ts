import { useCallback, useLayoutEffect, useRef, useSyncExternalStore } from 'react';
import { useAuth } from '@/context/AuthContext';
import { transferOwner } from './transfer-account';

function subscribeToMirror(notify: () => void) {
  window.addEventListener('storage', notify);
  return () => window.removeEventListener('storage', notify);
}

// React auth updates cover the current tab. A different tab can change the
// mirrored token or user before the canonical session event reaches this one.
export function useStorageOwner() {
  const { user } = useAuth();
  const owner = useSyncExternalStore(subscribeToMirror, transferOwner, () => null);
  return owner === undefined || owner === user?.id ? owner : null;
}

export function useStorageOwnerCheck(owner: string | undefined) {
  const mounted = useRef(false);
  useLayoutEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);
  return useCallback(() => mounted.current && transferOwner() === owner, [owner]);
}
