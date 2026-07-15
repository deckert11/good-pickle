import { createClient, type SupabaseClient } from '@supabase/supabase-js';

const supabaseUrl = import.meta.env.VITE_SUPABASE_URL as string | undefined;
const supabaseAnonKey = import.meta.env.VITE_SUPABASE_ANON_KEY as string | undefined;

/**
 * Whether a real backend is configured.
 *
 * When false the app runs against the in-memory demo store: nothing persists,
 * there are no accounts, and Plus/Pro is a local preview toggle rather than a
 * real entitlement. That mode exists so `npm run dev` works before anyone has
 * created a Supabase project — it is not a supported way to run the app.
 *
 * This module used to throw on missing env vars. Nothing imported it, so it
 * never fired; the moment it was wired up it would have made the app unbootable
 * for anyone without a .env.
 */
export const isSupabaseConfigured = Boolean(
  supabaseUrl && supabaseAnonKey && !supabaseUrl.includes('your-project-ref'),
);

export const supabase: SupabaseClient | null = isSupabaseConfigured
  ? createClient(supabaseUrl!, supabaseAnonKey!, {
      auth: {
        persistSession: true,
        autoRefreshToken: true,
        detectSessionInUrl: true, // magic-link callbacks land back on the page
      },
    })
  : null;

/** Narrow `supabase` for call sites that must not run in demo mode. */
export function requireSupabase(): SupabaseClient {
  if (!supabase) {
    throw new Error(
      'Supabase is not configured. Copy .env.example to .env and set ' +
        'VITE_SUPABASE_URL and VITE_SUPABASE_ANON_KEY.',
    );
  }
  return supabase;
}
