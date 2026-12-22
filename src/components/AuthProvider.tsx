"use client";

import type { Session, User } from "@supabase/supabase-js";
import { createContext, useCallback, useContext, useEffect, useMemo, useState, type ReactNode } from "react";
import { getSupabase, isSupabaseConfigured } from "@/lib/supabase/client";
import { deleteLocalDb } from "@/lib/local/db";

export type AuthState =
  | { status: "loading" }
  | { status: "unconfigured" }
  | { status: "signed_out" }
  /** offlineOnly: no valid session (e.g. launched offline with an expired token) but this device
   *  has local data for the last account, so local editing stays available until sync resumes. */
  | { status: "signed_in"; userId: string; email: string | null; offlineOnly: boolean };

interface AuthContextValue {
  state: AuthState;
  signIn(email: string, password: string): Promise<string | null>;
  signOut(): Promise<void>;
  /** Show the sign-in form again without discarding this device's local data. */
  requestReauth(): void;
}

const AuthContext = createContext<AuthContextValue | null>(null);
const LAST_USER_KEY = "notepad:last-user";

function readLastUser(): { id: string; email: string | null } | null {
  try {
    const raw = localStorage.getItem(LAST_USER_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as { id?: unknown; email?: unknown };
    return typeof parsed.id === "string" ? { id: parsed.id, email: typeof parsed.email === "string" ? parsed.email : null } : null;
  } catch {
    return null;
  }
}

function rememberUser(user: User): void {
  try {
    localStorage.setItem(LAST_USER_KEY, JSON.stringify({ id: user.id, email: user.email ?? null }));
  } catch {
    /* private mode or full storage: offline reopening just won't be remembered */
  }
}

function forgetUser(): void {
  try {
    localStorage.removeItem(LAST_USER_KEY);
  } catch {
    /* ignore */
  }
}

export function AuthProvider({ children }: { children: ReactNode }) {
  const [state, setState] = useState<AuthState>(isSupabaseConfigured ? { status: "loading" } : { status: "unconfigured" });

  useEffect(() => {
    if (!isSupabaseConfigured) return;
    const supabase = getSupabase();
    let cancelled = false;

    const apply = (session: Session | null) => {
      if (cancelled) return;
      if (session) {
        rememberUser(session.user);
        setState({ status: "signed_in", userId: session.user.id, email: session.user.email ?? null, offlineOnly: false });
        return;
      }
      const last = readLastUser();
      if (last && !navigator.onLine) {
        setState({ status: "signed_in", userId: last.id, email: last.email, offlineOnly: true });
      } else {
        setState({ status: "signed_out" });
      }
    };

    supabase.auth.getSession().then(({ data }) => apply(data.session)).catch(() => apply(null));
    const { data: listener } = supabase.auth.onAuthStateChange((_event, session) => apply(session));
    return () => {
      cancelled = true;
      listener.subscription.unsubscribe();
    };
  }, []);

  const signIn = useCallback(async (email: string, password: string): Promise<string | null> => {
    if (!navigator.onLine) return "You're offline. The first sign-in on a device needs a connection.";
    const { error } = await getSupabase().auth.signInWithPassword({ email: email.trim(), password });
    return error ? error.message : null;
  }, []);

  const signOut = useCallback(async () => {
    const userId = state.status === "signed_in" ? state.userId : null;
    forgetUser();
    try {
      await getSupabase().auth.signOut();
    } catch {
      /* offline: the local session token is cleared below regardless */
    }
    if (userId) await deleteLocalDb(userId);
    setState({ status: "signed_out" });
  }, [state]);

  const requestReauth = useCallback(() => setState({ status: "signed_out" }), []);
  const value = useMemo(() => ({ state, signIn, signOut, requestReauth }), [state, signIn, signOut, requestReauth]);
  return <AuthContext.Provider value={value}>{children}</AuthContext.Provider>;
}

export function useAuth(): AuthContextValue {
  const ctx = useContext(AuthContext);
  if (!ctx) throw new Error("useAuth must be used inside <AuthProvider>");
  return ctx;
}
