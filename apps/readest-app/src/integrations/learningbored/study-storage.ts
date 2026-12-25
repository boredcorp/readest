import { createContext, useEffect, useRef, useState } from 'react';
import type { SupabaseClient } from '@supabase/supabase-js';
import { isLearningBoredPrivateBetaProfile } from './private-beta-policy';

export type StudyStorage = Pick<Storage, 'getItem' | 'setItem' | 'removeItem'> & {
  matchesKey?: (storageKey: string, key: string) => boolean;
};
export type StudyAuth = Pick<SupabaseClient['auth'], 'onAuthStateChange'>;

const PREFIX = 'learningbored.private-study.v1:';
const GRADE_KEY = 'learningbored.review-grade-outbox.v1';

function prefixFor(subject: string) {
  return `${PREFIX}${encodeURIComponent(subject)}:`;
}

export function createStudyStorage(subject: string, isCurrent: () => boolean): StudyStorage {
  const prefix = prefixFor(subject);
  const scopedKey = (key: string) => {
    if (!isCurrent()) throw new Error('The active study account changed.');
    return prefix + key;
  };
  return {
    getItem: (key) => localStorage.getItem(scopedKey(key)),
    setItem: (key, value) => localStorage.setItem(scopedKey(key), value),
    removeItem: (key) => localStorage.removeItem(scopedKey(key)),
    matchesKey: (storageKey, key) => isCurrent() && storageKey === prefix + key,
  };
}

function clearOtherCaptures(subject: string | null, previous?: string | null) {
  const keep = subject && prefixFor(subject);
  // A delayed sign-out event should remove only the outgoing account's captures.
  // Another tab may already have saved a selection for the incoming account.
  const removePrefix = previous ? prefixFor(previous) : PREFIX;
  try {
    for (let i = localStorage.length - 1; i >= 0; i--) {
      const key = localStorage.key(i);
      if (!key) continue;
      // Old unowned recoveries cannot safely be attributed to the next signed-in learner.
      // A scoped grade contains no passage and must survive for its owner's exact retry.
      if (
        key.startsWith('learningbored.reader-session.v2:') ||
        key.startsWith('learningbored.reader-capture-session.v1:') ||
        key === GRADE_KEY ||
        (key.startsWith(removePrefix) &&
          key.slice(PREFIX.length).split(':', 2)[1] !== GRADE_KEY &&
          !(keep && key.startsWith(keep)))
      ) {
        localStorage.removeItem(key);
      }
    }
  } catch {
    // Denied storage must never fall back to a shared session.
  }
}

export interface StudyAccount {
  revision: number;
  storage: StudyStorage;
  isCurrent: () => boolean;
}

export const StudyAccountContext = createContext<StudyAccount | null>(null);

export function useStudyAccount(auth?: StudyAuth) {
  const [account, setAccount] = useState<StudyAccount | null>(null);
  const revision = useRef(0);
  useEffect(() => {
    if (!auth || !isLearningBoredPrivateBetaProfile()) return;
    let active: string | null | undefined;
    const changeAccount = (subject: string | null) => {
      if (subject === active) return;
      clearOtherCaptures(subject, active);
      active = subject;
      const current = ++revision.current;
      if (!subject) {
        setAccount(null);
        return;
      }
      // Only Supabase establishes the owner. The Reader's mirrored user can veto a
      // stale operation while a cross-tab identity change is still being delivered.
      const isCurrent = () => {
        if (revision.current !== current) return false;
        try {
          return JSON.parse(localStorage.getItem('user') ?? 'null')?.id === subject;
        } catch {
          return false;
        }
      };
      setAccount({ revision: current, storage: createStudyStorage(subject, isCurrent), isCurrent });
    };
    const { data } = auth.onAuthStateChange((event, session) => {
      changeAccount(event === 'SIGNED_OUT' ? null : session?.user.id || null);
    });
    const onStorage = (event: StorageEvent) => {
      if (!active) return;
      if (event.key === null || (event.key === 'token' && event.newValue === null)) {
        changeAccount(null);
      } else if (event.key === 'user') {
        try {
          if (JSON.parse(event.newValue ?? 'null')?.id === active) return;
        } catch {}
        changeAccount(null);
      }
    };
    window.addEventListener('storage', onStorage);
    return () => {
      ++revision.current;
      window.removeEventListener('storage', onStorage);
      data.subscription.unsubscribe();
    };
  }, [auth]);
  return account;
}
