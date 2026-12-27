import { createContext, useEffect, useRef, useState } from 'react';
import type { SupabaseClient } from '@supabase/supabase-js';
import { isLearningBoredPrivateBetaProfile } from './private-beta-policy';
import { withCaptureLock } from './capture-lock';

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

export function clearOtherCaptures(subject: string | null, previous?: string | null) {
  // Sign-out still purges outgoing private data if the browser denies locks.
  void withCaptureLock(true, () => purgeCaptures(subject, previous));
}

function purgeCaptures(subject: string | null, previous?: string | null) {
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

type AuthenticatedStudyAccount = StudyAccount & {
  authorizes: (authorization: string | null) => boolean;
};

export function useStudyAccount(auth?: StudyAuth) {
  const [account, setAccount] = useState<AuthenticatedStudyAccount | null>(null);
  const revision = useRef(0);
  useEffect(() => {
    if (!auth || !isLearningBoredPrivateBetaProfile()) return;
    let active: string | null | undefined;
    let token: string | null = null;
    const changeAccount = (subject: string | null, credential: string | null = null) => {
      // Rotate the in-memory credential without remounting this learner's study panels.
      token = credential;
      if (subject === active) return;
      clearOtherCaptures(subject, active);
      active = subject;
      const current = ++revision.current;
      if (!subject) {
        setAccount(null);
        return;
      }
      // Supabase establishes the pair. The two browser mirrors are written separately
      // and can only veto an operation, including during a cross-tab transition.
      const isCurrent = () => {
        if (revision.current !== current || !token) return false;
        try {
          return (
            localStorage.getItem('token') === token &&
            JSON.parse(localStorage.getItem('user') ?? 'null')?.id === subject
          );
        } catch {
          return false;
        }
      };
      setAccount({
        revision: current,
        storage: createStudyStorage(subject, isCurrent),
        isCurrent,
        authorizes: (authorization) => isCurrent() && authorization === `Bearer ${token}`,
      });
    };
    const { data } = auth.onAuthStateChange((event, session) => {
      if (event === 'SIGNED_OUT' || !session?.user.id || !session.access_token?.trim()) {
        changeAccount(null);
      } else {
        changeAccount(session.user.id, session.access_token);
      }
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
      token = null;
      window.removeEventListener('storage', onStorage);
      data.subscription.unsubscribe();
    };
  }, [auth]);
  return account;
}
