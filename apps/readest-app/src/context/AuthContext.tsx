'use client';

import {
  createContext,
  useState,
  useContext,
  useCallback,
  useMemo,
  ReactNode,
  useEffect,
} from 'react';
import { User } from '@supabase/supabase-js';
import { supabase } from '@/utils/supabase';
import { transferManager } from '@/services/transferManager';
import posthog from 'posthog-js';
import { getLearningBoredPrivateBetaPolicy } from '@/integrations/learningbored/private-beta-policy';
import { usePrivateSignOut } from '@/integrations/learningbored/private-sign-out';
import { restartLibrary, selectLibraryAccount } from '@/integrations/learningbored/library-account';
import { useTranslation } from '@/hooks/useTranslation';

const privateBetaPolicy = getLearningBoredPrivateBetaPolicy();

interface AuthContextType {
  token: string | null;
  user: User | null;
  login: (token: string, user: User) => void;
  logout: () => Promise<void>;
  refresh: () => void;
}

const AuthContext = createContext<AuthContextType | undefined>(undefined);

export const AuthProvider = ({ children }: { children: ReactNode }) => {
  const _ = useTranslation();
  const [library, setLibrary] = useState<'waiting' | 'ready' | 'blocked'>(
    privateBetaPolicy.active ? 'waiting' : 'ready',
  );
  const [token, setToken] = useState<string | null>(() => {
    if (!privateBetaPolicy.active && typeof window !== 'undefined') {
      return localStorage.getItem('token');
    }
    return null;
  });
  const [user, setUser] = useState<User | null>(() => {
    if (!privateBetaPolicy.active && typeof window !== 'undefined') {
      const userJson = localStorage.getItem('user');
      return userJson ? JSON.parse(userJson) : null;
    }
    return null;
  });

  const lock = useCallback(() => {
    transferManager.setSession(null);
    setLibrary('waiting');
    setToken(null);
    setUser(null);
  }, []);
  const { observe, attempt, status } = usePrivateSignOut(privateBetaPolicy.active, lock);

  useEffect(() => {
    const syncSession = (
      session: { access_token: string; refresh_token: string; user: User } | null,
      signedOut = false,
    ) => {
      if (!observe(session?.user.id ?? null, signedOut)) return;
      const current = selectLibraryAccount(session?.user.id ?? null);
      try {
        if (session) {
          localStorage.setItem('token', session.access_token);
          localStorage.setItem('refresh_token', session.refresh_token);
          localStorage.setItem('user', JSON.stringify(session.user));
        } else {
          localStorage.removeItem('token');
          localStorage.removeItem('refresh_token');
          localStorage.removeItem('user');
        }
      } catch (error) {
        if (!privateBetaPolicy.active) throw error;
        transferManager.setSession(null);
        setLibrary('blocked');
        setToken(null);
        setUser(null);
        return;
      }
      if (!current) {
        // Retire the entire in-memory library (including delayed imports and timers)
        // before restoring another account's queue. Never reopen the previous book URL.
        transferManager.setSession(null);
        setLibrary('waiting');
        restartLibrary();
        return;
      }
      if (privateBetaPolicy.allowTelemetry) {
        if (session) posthog.identify(session.user.id);
      }
      setToken(session?.access_token ?? null);
      setUser(session?.user ?? null);
      transferManager.setSession(session);
      setLibrary('ready');
    };
    const refreshSession = async () => {
      try {
        await supabase.auth.refreshSession();
      } catch {
        syncSession(null);
      }
    };

    const { data: subscription } = supabase.auth.onAuthStateChange((event, session) => {
      syncSession(session, event === 'SIGNED_OUT');
    });

    refreshSession();
    return () => {
      transferManager.setSession(null);
      subscription?.subscription.unsubscribe();
    };
  }, [observe]);

  // Keep the callbacks stable for the current account so the context value is memoized.
  const login = useCallback((newToken: string, newUser: User) => {
    // Private sign-in has already called Supabase. Its page callback can arrive
    // after a refresh or account switch, so only the session listener may publish it.
    if (privateBetaPolicy.active) return;
    console.log('Logging in');
    setToken(newToken);
    setUser(newUser);
    localStorage.setItem('token', newToken);
    localStorage.setItem('user', JSON.stringify(newUser));
  }, []);

  const logout = useCallback(async () => {
    if (privateBetaPolicy.active) return attempt(user?.id);
    console.log('Logging out');
    try {
      await supabase.auth.refreshSession();
    } catch {
    } finally {
      await supabase.auth.signOut();
      localStorage.removeItem('token');
      localStorage.removeItem('user');
      setToken(null);
      setUser(null);
    }
  }, [attempt, user?.id]);

  const refresh = useCallback(async () => {
    try {
      await supabase.auth.refreshSession();
    } catch {}
  }, []);

  const value = useMemo(
    () => ({ token, user, login, logout, refresh }),
    [token, user, login, logout, refresh],
  );
  if (status === 'pending') return <p role='status'>{_('Signing out…')}</p>;
  if (status === 'failed') {
    return (
      <main className='flex flex-col items-center gap-4 p-6'>
        <p role='alert'>
          {_(
            'Reader could not confirm sign-out. Your library is locked. Check your connection and try again.',
          )}
        </p>
        <button className='btn btn-primary' type='button' onClick={logout}>
          {_('Retry sign-out')}
        </button>
      </main>
    );
  }
  if (library === 'blocked') {
    return (
      <p role='alert'>
        {_('Reader could not save your session. Check browser storage and reload.')}
      </p>
    );
  }
  return (
    <AuthContext.Provider value={value}>{library === 'ready' && children}</AuthContext.Provider>
  );
};

export const useAuth = (): AuthContextType => {
  const context = useContext(AuthContext);
  if (!context) throw new Error('useAuth must be used within AuthProvider');
  return context;
};
