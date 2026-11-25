import type { Session, SupabaseClient } from '@supabase/supabase-js';
import { type ReactNode, createContext, useContext, useEffect, useMemo, useState } from 'react';

export interface AuthState {
  /** undefined — ще завантажуємо сесію. */
  user: { id: string; email: string | null } | null | undefined;
  sendMagicLink: (email: string, redirectTo?: string) => Promise<void>;
  signInWithPassword: (email: string, password: string) => Promise<void>;
  signOut: () => Promise<void>;
}

const AuthContext = createContext<AuthState | null>(null);

export function SupabaseAuthProvider({
  client,
  children,
}: {
  client: SupabaseClient;
  children: ReactNode;
}) {
  const [session, setSession] = useState<Session | null | undefined>(undefined);
  useEffect(() => {
    void client.auth.getSession().then(({ data }) => {
      setSession(data.session);
    });
    const { data } = client.auth.onAuthStateChange((_event, next) => {
      setSession(next);
    });
    return () => {
      data.subscription.unsubscribe();
    };
  }, [client]);

  const value = useMemo<AuthState>(
    () => ({
      user:
        session === undefined
          ? undefined
          : session
            ? { id: session.user.id, email: session.user.email ?? null }
            : null,
      async sendMagicLink(email, redirectTo) {
        const { error } = await client.auth.signInWithOtp({
          email,
          options: {
            emailRedirectTo: redirectTo ?? window.location.origin,
            shouldCreateUser: true,
          },
        });
        if (error) throw error;
      },
      async signInWithPassword(email, password) {
        const { error } = await client.auth.signInWithPassword({ email, password });
        if (error) throw error;
      },
      async signOut() {
        await client.auth.signOut();
      },
    }),
    [client, session],
  );
  return <AuthContext.Provider value={value}>{children}</AuthContext.Provider>;
}

/** Для тестів: фіксований користувач без мережі. */
export function StaticAuthProvider({ value, children }: { value: AuthState; children: ReactNode }) {
  return <AuthContext.Provider value={value}>{children}</AuthContext.Provider>;
}

export function useAuth(): AuthState {
  const value = useContext(AuthContext);
  if (!value) throw new Error('useAuth outside AuthProvider');
  return value;
}
