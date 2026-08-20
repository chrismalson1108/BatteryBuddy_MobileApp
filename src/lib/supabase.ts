/**
 * Supabase client — optional, and absent by default.
 *
 * The app is local-first: everything works with no account, no network and no
 * cloud project. This module returns null when the project is not configured,
 * and every caller is written to treat that as normal rather than as an error.
 * Cloud sync exists for the two things a phone-only design genuinely cannot do:
 * show a fleet on a second phone, and notify an owner who has not been near the
 * vehicle.
 *
 * Configure by putting these in .env.local (see .env.local.example):
 *   EXPO_PUBLIC_SUPABASE_URL
 *   EXPO_PUBLIC_SUPABASE_ANON_KEY
 *
 * The EXPO_PUBLIC_ prefix is required — only those are inlined into the bundle.
 * The anon key is designed to ship inside a client and is protected by row-level
 * security, not by secrecy.
 */

import AsyncStorage from '@react-native-async-storage/async-storage';
import { createClient, type SupabaseClient } from '@supabase/supabase-js';

const URL = process.env.EXPO_PUBLIC_SUPABASE_URL;
const ANON = process.env.EXPO_PUBLIC_SUPABASE_ANON_KEY;

let client: SupabaseClient | null = null;

export function isCloudConfigured(): boolean {
  return Boolean(URL && ANON && URL.startsWith('http'));
}

export function supabase(): SupabaseClient | null {
  if (!isCloudConfigured()) return null;
  if (!client) {
    client = createClient(URL!, ANON!, {
      auth: {
        storage: AsyncStorage,
        autoRefreshToken: true,
        persistSession: true,
        // There is no OAuth redirect in this app, and leaving this on makes
        // supabase-js try to read window.location, which does not exist here.
        detectSessionInUrl: false,
      },
    });
  }
  return client;
}

/**
 * Ensure we have a session.
 *
 * Anonymous sign-in deliberately, for now: it gets a stable owner_id so RLS has
 * something to scope on, without putting an account wall in front of an app
 * that works perfectly well offline. The honest limitation is that an anonymous
 * identity lives on this device only — reinstall the app and the cloud copy is
 * orphaned. Linking an email later upgrades the SAME user row, so nothing has
 * to be migrated when that lands.
 */
export async function ensureSession(): Promise<string | null> {
  const sb = supabase();
  if (!sb) return null;

  const { data: existing } = await sb.auth.getSession();
  if (existing.session?.user?.id) return existing.session.user.id;

  const { data, error } = await sb.auth.signInAnonymously();
  if (error) {
    // Anonymous sign-ins are off by default on new projects. Say which switch
    // to flip rather than reporting a bare 422.
    if (/anonymous/i.test(error.message)) {
      throw new Error(
        'Anonymous sign-in is disabled on this Supabase project. ' +
        'Enable it under Authentication → Sign In / Providers → Anonymous, or ' +
        'add email sign-in before turning on cloud sync.'
      );
    }
    throw error;
  }
  return data.user?.id ?? null;
}

export async function signOutCloud(): Promise<void> {
  await supabase()?.auth.signOut();
}
