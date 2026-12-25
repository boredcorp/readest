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
import { restartLibrary, selectLibraryAccount } from '@/integrations/learningbored/library-account';
import { useTranslation } from '@/hooks/useTranslation';

const privateBetaPolicy = getLearningBoredPrivateBetaPolicy();

interface AuthContextType {
  token: string | null;
  user: User | null;
  login: (token: string, user: User) => void;
  logout: () => void;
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

  useEffect(() => {
    const syncSession = (
      session: { access_token: string; refresh_token: string; user: User } | null,
    ) => {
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

    const { data: subscription } = supabase.auth.onAuthStateChange((_, session) => {
      syncSession(session);
    });

    refreshSession();
    return () => {
      transferManager.setSession(null);
      subscription?.subscription.unsubscribe();
    };
  }, []);

  // setToken / setUser from useState are stable across renders, so the empty
  // deps array is correct. Wrapping in useCallback (and only including stable
  // refs in the deps) is what makes the useMemo below actually memoize the
  // context value — without this, login/logout/refresh would be recreated on
  // every render and the memo would always invalidate.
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
  }, []);

  const refresh = useCallback(async () => {
    try {
      await supabase.auth.refreshSession();
    } catch {}
  }, []);

  const value = useMemo(
    () => ({ token, user, login, logout, refresh }),
    [token, user, login, logout, refresh],
  );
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
