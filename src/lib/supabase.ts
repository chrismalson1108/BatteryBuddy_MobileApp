/**
 * Supabase client — optional, and absent by default.
 *
 * The app is local-first: everything works with no account, no network and no
 * cloud project. This module returns null when the project is not configured,
 * and every caller is written to treat that as normal rather than as an error.
 * Cloud sync exists for the things a phone-only design genuinely cannot do:
 * show a fleet on a second phone, restore it after a reinstall, and let an
 * engineer analyse a vehicle's history without the handset.
 *
 * ⚠️ THERE IS NO SERVER-SIDE NOTIFIER. This header used to list "notify an
 * owner who has not been near the vehicle" as the second reason the cloud
 * exists. Nothing of the kind has been built: no edge function, trigger or
 * cron reads these tables, and alerts are raised and resolved on the phone
 * (markAlertNotified says the same). Promising it here is how a feature that
 * does not exist gets relied on (appA:APP-21, appB:DOC-ARCH).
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
 * The current session's user id, or null.
 *
 * ⚠️ THIS NO LONGER CREATES A SESSION, AND THAT IS THE POINT. It used to call
 * signInAnonymously() so RLS had something to scope on without an account wall
 * in front of an app that works offline. The cost was the failure this project
 * actually hit: an anonymous identity lives on one device, so a reinstall mints
 * a new uid and the cloud copy it leaves behind is unreachable by its owner, by
 * support, by anyone. The app now asks for an email and a password before it
 * opens, so a session already exists by the time anything syncs — and a
 * function that silently minted one here would hand a signed-out user a
 * throwaway identity and quietly resume uploading into it.
 *
 * Callers must treat null as "not signed in", never as an error.
 */
/**
 * ⚠️ R6 CHECKED AND LEFT ALONE (field data 2026-10-06, "JWT expired" three
 * times after the app sat in the background). getSession() already
 * refreshes proactively: GoTrueClient.__loadSession compares the stored
 * session's expires_at against EXPIRY_MARGIN_MS (90 s) and calls
 * _callRefreshToken before returning if the token is at or past that margin
 * - verified against node_modules/@supabase/auth-js (2.x), not assumed.
 * Calling refreshSession() unconditionally here instead would NOT be an
 * improvement on that - its own doc comment says it refreshes "whether the
 * current one is expired or not", i.e. always a real network round trip,
 * on every sync rather than only when actually needed. The fix for R6 is in
 * sync.ts's syncToCloud: a retry-once-on-JWT-expired wrapper, for whatever
 * residual race (background suspension mid-request, an old cached
 * PostgREST header, ...) still got an expired token to the server despite
 * this.
 */
export async function ensureSession(): Promise<string | null> {
  const sb = supabase();
  if (!sb) return null;

  const { data: existing } = await sb.auth.getSession();
  return existing.session?.user?.id ?? null;
}

/**
 * ⚠️ NO CALLER YET, ON PURPOSE. This is the deliberate reset a lost or
 * revoked anonymous identity needs, and the UI for it does not exist. See
 * OPEN_WORK "5. MEDIUM — a lost anonymous identity is silent and unrecoverable".
 * Kept so that item has the one call it needs; the test mocks of this module
 * carry it for the same reason.
 */
export async function signOutCloud(): Promise<void> {
  await supabase()?.auth.signOut();
}
