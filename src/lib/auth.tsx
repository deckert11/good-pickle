import { createContext, useContext, useEffect, useState, useCallback, type ReactNode } from 'react';
import type { Session as AuthSession } from '@supabase/supabase-js';
import { supabase, isSupabaseConfigured } from './supabaseClient';
import { subscribeShared } from './realtime';
import type { Profile, AccountPlan, Gender } from '../types';

/**
 * Auth model
 * ----------
 * Guests and members are the same kind of thing: both are rows in auth.users
 * with a matching profile. A guest is just an anonymous user (is_guest = true).
 * That unification is what lets someone walk up, join with a code, and later
 * attach an email without losing their history — instead of "guest mode" being
 * a separate, dead-end code path.
 *
 * Consequently `signInAsGuest` is not a bypass of auth. It IS auth.
 */

export type AuthStatus = 'loading' | 'signed-out' | 'guest' | 'member';

export interface AuthResult {
  ok: boolean;
  error?: string;
}

/**
 * Supabase's auth errors are written for developers. Translate the ones a player
 * will actually hit into something that tells them what to DO.
 */
function friendlyAuthError(message: string): string {
  const m = message.toLowerCase();
  if (m.includes('invalid login credentials')) {
    return "That email and password don't match. Check for typos, or reset your password.";
  }
  if (m.includes('email not confirmed')) {
    return 'Check your email and click the confirmation link first, then sign in.';
  }
  if (m.includes('user already registered') || m.includes('already been registered')) {
    return 'There\'s already an account with that email. Try signing in instead.';
  }
  if (m.includes('password should be at least')) {
    return 'That password is too short — use at least 8 characters.';
  }
  if (m.includes('rate limit') || m.includes('too many requests') || m.includes('for security purposes')) {
    return 'Too many attempts just now. Wait a minute and try again.';
  }
  if (m.includes('unable to validate email')) return 'That email address looks invalid.';
  return message;
}

interface AuthContextValue {
  status: AuthStatus;
  session: AuthSession | null;
  profile: Profile | null;
  plan: AccountPlan;
  configured: boolean;
  /** Non-null when the last auth attempt failed, for display. */
  error: string | null;
  signInWithEmail: (email: string) => Promise<{ ok: boolean; error?: string }>;
  signInWithGoogle: () => Promise<{ ok: boolean; error?: string }>;
  signInAsGuest: (name?: string) => Promise<{ ok: boolean; error?: string }>;
  signInWithPassword: (email: string, password: string) => Promise<AuthResult>;
  signUpWithPassword: (
    email: string, password: string, name: string,
  ) => Promise<AuthResult & { needsConfirmation?: boolean }>;
  sendPasswordReset: (email: string) => Promise<AuthResult>;
  updatePassword: (password: string) => Promise<AuthResult>;
  /** True after arriving via a password-reset link; the UI must collect a new one. */
  recoveryMode: boolean;
  clearRecoveryMode: () => void;
  signOut: () => Promise<void>;
  updateProfile: (patch: { name?: string; rating?: number; gender?: Gender | null }) => Promise<void>;
  refreshProfile: () => Promise<void>;
  myCourts: string[];
  setMyCourts: (courts: string[]) => Promise<AuthResult>;
}

const AuthContext = createContext<AuthContextValue | null>(null);

// '*' rather than a list: naming a column the database doesn't have yet fails the
// whole read, and a missing profile makes a signed-in member look like a guest.
const PROFILE_COLUMNS = '*';

interface ProfileRow {
  id: string;
  name: string;
  rating: number | string;
  gender: Gender | null;
  plan: AccountPlan;
  is_guest: boolean;
  /** Absent until the my_courts migration has run. */
  my_courts?: string[];
}

function toProfile(row: ProfileRow, email?: string, avatarUrl?: string): Profile {
  return {
    id: row.id,
    name: row.name,
    // Postgres numeric arrives as a string over the wire.
    rating: typeof row.rating === 'string' ? parseFloat(row.rating) : row.rating,
    gender: row.gender ?? undefined,
    plan: row.plan,
    isGuest: row.is_guest,
    myCourts: row.my_courts ?? [],
    email,
    avatarUrl,
  };
}

/** Google puts the photo under different keys depending on the flow. */
function avatarOf(user: AuthSession['user'] | undefined): string | undefined {
  const m = user?.user_metadata ?? {};
  const url = m.avatar_url ?? m.picture;
  return typeof url === 'string' && url ? url : undefined;
}

export function AuthProvider({ children }: { children: ReactNode }) {
  const [session, setSession] = useState<AuthSession | null>(null);
  const [profile, setProfile] = useState<Profile | null>(null);
  const [ready, setReady] = useState(!isSupabaseConfigured);
  const [error, setError] = useState<string | null>(null);
  const [recoveryMode, setRecoveryMode] = useState(false);
  // Demo mode has no profile to save to, so the picks live here until a refresh.
  const [demoCourts, setDemoCourts] = useState<string[]>([]);

  const loadProfile = useCallback(async (s: AuthSession | null) => {
    if (!supabase || !s) {
      setProfile(null);
      return;
    }
    const { data, error: err } = await supabase
      .from('profiles')
      .select(PROFILE_COLUMNS)
      .eq('id', s.user.id)
      .maybeSingle();

    if (err) {
      setError(err.message);
      setProfile(null);
      return;
    }
    // The profile is created by an auth.users trigger, so a brand-new signup can
    // briefly race it. Treat "not there yet" as loading, not as an error.
    setProfile(
      data ? toProfile(data as ProfileRow, s.user.email ?? undefined, avatarOf(s.user)) : null,
    );
  }, []);

  useEffect(() => {
    if (!supabase) return;
    let cancelled = false;

    supabase.auth.getSession().then(({ data }) => {
      if (cancelled) return;
      setSession(data.session);
      loadProfile(data.session).finally(() => !cancelled && setReady(true));
    });

    const { data: sub } = supabase.auth.onAuthStateChange((event, next) => {
      setSession(next);
      loadProfile(next);
      if (event === 'PASSWORD_RECOVERY') setRecoveryMode(true);
    });

    return () => {
      cancelled = true;
      sub.subscription.unsubscribe();
    };
  }, [loadProfile]);

  // Keep `plan` live: an upgrade applied server-side should unlock the UI without
  // a reload. profiles has RLS restricting select to the owner, so this stream
  // only ever carries this user's row.
  useEffect(() => {
    if (!supabase || !session) return;
    const id = session.user.id;
    return subscribeShared(
      `profile:${id}`,
      (channel, notify) => channel.on(
        'postgres_changes',
        { event: 'UPDATE', schema: 'public', table: 'profiles', filter: `id=eq.${id}` },
        notify,
      ),
      (payload) => setProfile((prev) => (prev
        ? toProfile((payload as { new: ProfileRow }).new, prev.email, prev.avatarUrl)
        : prev)),
    );
  }, [session]);

  const signInWithEmail = useCallback(async (email: string) => {
    if (!supabase) return { ok: false, error: 'Supabase is not configured.' };
    setError(null);
    const { error: err } = await supabase.auth.signInWithOtp({
      email: email.trim(),
      options: { emailRedirectTo: window.location.origin },
    });
    if (err) {
      setError(err.message);
      return { ok: false, error: err.message };
    }
    return { ok: true };
  }, []);

  const signInWithGoogle = useCallback(async () => {
    if (!supabase) return { ok: false, error: 'Supabase is not configured.' };
    setError(null);
    const { error: err } = await supabase.auth.signInWithOAuth({
      provider: 'google',
      options: { redirectTo: window.location.origin },
    });
    if (err) {
      setError(err.message);
      return { ok: false, error: err.message };
    }
    return { ok: true };
  }, []);

  const signInAsGuest = useCallback(async (name?: string) => {
    if (!supabase) return { ok: false, error: 'Supabase is not configured.' };
    setError(null);
    const { error: err } = await supabase.auth.signInAnonymously({
      options: name ? { data: { name } } : undefined,
    });
    if (err) {
      setError(err.message);
      return { ok: false, error: err.message };
    }
    return { ok: true };
  }, []);

  const signInWithPassword = useCallback(async (email: string, password: string) => {
    if (!supabase) return { ok: false, error: 'Supabase is not configured.' };
    setError(null);
    const { error: err } = await supabase.auth.signInWithPassword({
      email: email.trim(),
      password,
    });
    if (err) {
      const msg = friendlyAuthError(err.message);
      setError(msg);
      return { ok: false, error: msg };
    }
    return { ok: true };
  }, []);

  const signUpWithPassword = useCallback(async (email: string, password: string, name: string) => {
    if (!supabase) return { ok: false, error: 'Supabase is not configured.' };
    setError(null);
    const { data, error: err } = await supabase.auth.signUp({
      email: email.trim(),
      password,
      // handle_new_user() reads this; without it the display name falls back to
      // the email prefix, which reads terribly on a session board.
      options: { data: { name: name.trim() }, emailRedirectTo: window.location.origin },
    });
    if (err) {
      const msg = friendlyAuthError(err.message);
      setError(msg);
      return { ok: false, error: msg };
    }
    // With email confirmation on, signUp returns a user but no session — they
    // must click the emailed link first. With autoconfirm on, a session arrives
    // immediately and they're already in.
    return { ok: true, needsConfirmation: !data.session };
  }, []);

  const sendPasswordReset = useCallback(async (email: string) => {
    if (!supabase) return { ok: false, error: 'Supabase is not configured.' };
    setError(null);
    const { error: err } = await supabase.auth.resetPasswordForEmail(email.trim(), {
      redirectTo: window.location.origin,
    });
    if (err) {
      const msg = friendlyAuthError(err.message);
      setError(msg);
      return { ok: false, error: msg };
    }
    return { ok: true };
  }, []);

  const updatePassword = useCallback(async (password: string) => {
    if (!supabase) return { ok: false, error: 'Supabase is not configured.' };
    setError(null);
    const { error: err } = await supabase.auth.updateUser({ password });
    if (err) {
      const msg = friendlyAuthError(err.message);
      setError(msg);
      return { ok: false, error: msg };
    }
    setRecoveryMode(false);
    return { ok: true };
  }, []);

  const signOut = useCallback(async () => {
    if (!supabase) return;
    await supabase.auth.signOut();
    setProfile(null);
  }, []);

  const updateProfile = useCallback(
    async (patch: { name?: string; rating?: number; gender?: Gender | null }) => {
      if (!supabase || !session) return;
      // Deliberately cannot touch `plan`: authenticated holds UPDATE on
      // (name, rating, gender) only, and a trigger rejects it besides.
      const { data, error: err } = await supabase
        .from('profiles')
        .update(patch)
        .eq('id', session.user.id)
        .select(PROFILE_COLUMNS)
        .single();
      if (err) {
        setError(err.message);
        return;
      }
      setProfile(
        toProfile(data as ProfileRow, session.user.email ?? undefined, avatarOf(session.user)),
      );
    },
    [session],
  );

  const setMyCourts = useCallback(async (courts: string[]): Promise<AuthResult> => {
    if (!supabase) {
      setDemoCourts(courts);
      return { ok: true };
    }
    if (!session) return { ok: false, error: 'Sign in to save your courts.' };
    const { data, error: err } = await supabase
      .from('profiles')
      .update({ my_courts: courts })
      .eq('id', session.user.id)
      .select(PROFILE_COLUMNS)
      .single();
    if (err) return { ok: false, error: 'Could not save your courts. Please try again.' };
    setProfile(
      toProfile(data as ProfileRow, session.user.email ?? undefined, avatarOf(session.user)),
    );
    return { ok: true };
  }, [session]);

  const refreshProfile = useCallback(() => loadProfile(session), [loadProfile, session]);

  const status: AuthStatus = !ready
    ? 'loading'
    : !session
      ? 'signed-out'
      : profile?.isGuest !== false
        ? 'guest'
        : 'member';

  const value: AuthContextValue = {
    status,
    session,
    profile,
    plan: profile?.plan ?? 'basic',
    configured: isSupabaseConfigured,
    error,
    signInWithEmail,
    signInWithGoogle,
    signInAsGuest,
    signInWithPassword,
    signUpWithPassword,
    sendPasswordReset,
    updatePassword,
    recoveryMode,
    clearRecoveryMode: () => setRecoveryMode(false),
    signOut,
    updateProfile,
    refreshProfile,
    myCourts: isSupabaseConfigured ? (profile?.myCourts ?? []) : demoCourts,
    setMyCourts,
  };

  return <AuthContext.Provider value={value}>{children}</AuthContext.Provider>;
}

export function useAuth(): AuthContextValue {
  const ctx = useContext(AuthContext);
  if (!ctx) throw new Error('useAuth must be used inside <AuthProvider>');
  return ctx;
}
