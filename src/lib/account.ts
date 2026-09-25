/**
 * Accounts — turning the cloud from a write-only backup into storage you can
 * actually get back.
 *
 * ⚠️ THE APP SIGNED IN ANONYMOUSLY, WHICH MEANT THE MIRROR WAS UNRECOVERABLE.
 * An anonymous Supabase session lives in this phone's AsyncStorage and nowhere
 * else. Reinstall, switch handsets or clear app data and GoTrue issues a new
 * auth.uid(); every row is RLS-scoped to `owner_id = auth.uid()`, so the old
 * data is still in Postgres and permanently unreachable — by the owner, by
 * support, by anyone. Data was being uploaded that could never be downloaded.
 *
 * ⚠️ AND THE FIX IS TO LINK, NOT TO SIGN UP. Supabase can promote an anonymous
 * user to a permanent one with updateUser({ email }), which KEEPS THE SAME uid.
 * Creating a fresh account instead would leave every existing vehicle, crank
 * and waveform owned by the old anonymous id — orphaning exactly the history
 * the account was added to protect.
 *
 * ⚠️ NO PASSWORDS ANYWHERE IN THIS FILE, DELIBERATELY. Email OTP means there is
 * no credential for this app to store, validate, reset or leak, and no deep
 * link to configure for a magic link to land on. The user types a six-digit
 * code; that is the whole flow.
 */

import { supabase, isCloudConfigured } from './supabase';

export type AccountState =
  | { kind: 'no-cloud' }
  /** Signed in anonymously: the mirror works but cannot survive this install. */
  | { kind: 'anonymous'; userId: string }
  | { kind: 'linked'; userId: string; email: string }
  | { kind: 'signed-out' };

export async function accountState(): Promise<AccountState> {
  const sb = supabase();
  if (!sb || !isCloudConfigured()) return { kind: 'no-cloud' };
  const { data } = await sb.auth.getSession();
  const u = data.session?.user;
  if (!u) return { kind: 'signed-out' };
  // is_anonymous is the authoritative flag; email presence is the fallback for
  // older GoTrue versions that do not send it.
  const anon = (u as any).is_anonymous ?? !u.email;
  return anon ? { kind: 'anonymous', userId: u.id } : { kind: 'linked', userId: u.id, email: u.email! };
}

/**
 * Attach an email AND a password to the current user, keeping their uid and
 * therefore all of their data.
 *
 * ⚠️ SETTING BOTH IN ONE updateUser CALL IS WHAT MAKES THE DATA SURVIVE. The
 * obvious alternative - signUp() with the email and password - mints a NEW user
 * and strands every vehicle, crank and waveform behind the anonymous id they
 * were uploaded under. updateUser promotes the user that already owns them.
 */
export async function startLink(email: string, password?: string): Promise<void> {
  const sb = supabase();
  if (!sb) throw new Error('Cloud sync is not configured');
  const patch: { email: string; password?: string } = { email: email.trim().toLowerCase() };
  if (password) patch.password = password;
  const { error } = await sb.auth.updateUser(patch);
  if (error) throw error;
}

/**
 * Create a brand new account with an email and a password.
 *
 * ⚠️ THIS IS NOT startLink, AND BOTH HAVE TO EXIST. startLink PROMOTES an
 * existing anonymous user so their uploaded data keeps its owner; signUp mints
 * a new user from nothing. Once the app requires a login before it opens there
 * is no anonymous session to promote, so the sign-up path needs its own call —
 * and using updateUser there would fail with "Auth session missing".
 *
 * With email confirmation off this returns a usable session immediately and
 * sends no mail, which is the whole point: no code, no second step.
 */
export async function signUpWithPassword(email: string, password: string): Promise<string> {
  const sb = supabase();
  if (!sb) throw new Error('Cloud sync is not configured');
  const { data, error } = await sb.auth.signUp({
    email: email.trim().toLowerCase(), password,
  });
  if (error) throw error;
  const id = data.user?.id;
  if (!id) throw new Error('Account created but no user id was returned');
  // ⚠️ A NULL SESSION HERE MEANS CONFIRMATION IS BACK ON, NOT THAT IT FAILED.
  // The caller shows a different message rather than dropping the user on a
  // login screen that will refuse them until they open an email.
  if (!data.session) throw new Error('CONFIRM_EMAIL_REQUIRED');
  return id;
}

/**
 * Sign in with a password.
 *
 * ⚠️ AN ACCOUNT CREATED BY LINKING HAS NO PASSWORD, and GoTrue answers that
 * with the same "Invalid login credentials" it gives a wrong one - so a caller
 * cannot tell "you typed it wrong" from "this account has never had a password"
 * and would tell the user the first when it is the second. The UI keeps the
 * emailed-code route visible for exactly that case rather than guessing.
 */
export async function signInWithPassword(email: string, password: string): Promise<string> {
  const sb = supabase();
  if (!sb) throw new Error('Cloud sync is not configured');
  const { data, error } = await sb.auth.signInWithPassword({
    email: email.trim().toLowerCase(), password,
  });
  if (error) throw error;
  const id = data.user?.id;
  if (!id) throw new Error('Signed in but no user id was returned');
  return id;
}

/** Set or change the password on the account that is already signed in. */
export async function setPassword(password: string): Promise<void> {
  const sb = supabase();
  if (!sb) throw new Error('Cloud sync is not configured');
  const { error } = await sb.auth.updateUser({ password });
  if (error) throw error;
}

/** Whether this account can be signed into with a password at all. */
export async function hasPassword(): Promise<boolean> {
  const sb = supabase();
  if (!sb) return false;
  const { data } = await sb.auth.getUser();
  // GoTrue lists the identity providers on the user. An account promoted from
  // anonymous by updateUser has an 'email' identity whether or not a password
  // was ever set, so this cannot be answered for certain from the client -
  // treated as a hint, never as a gate.
  return (data.user?.identities ?? []).some((i) => i.provider === 'email');
}

/**
 * Did the link in the email already do it?
 *
 * ⚠️ updateUser({ email }) SENDS A LINK, NOT A CODE, UNLESS THE TEMPLATE SAYS
 * OTHERWISE. Supabase's default "Change Email Address" template contains
 * {{ .ConfirmationURL }} and no {{ .Token }}, so this flow asked for a six-digit
 * code that the email never contained. Worse, the link resolves to
 * {project}/auth/v1/verify?...&redirect_to={SiteURL} - GoTrue verifies the
 * token and THEN redirects, so on a project whose Site URL is still the default
 * the change SUCCEEDS and the user lands on a dead localhost:3000 page. The
 * account was linked and the app had no idea.
 *
 * So: refresh the session and look. If the email is attached now, the link
 * worked and there is nothing more to do.
 */
export async function refreshAndCheckLink(): Promise<AccountState> {
  const sb = supabase();
  if (!sb) return { kind: 'no-cloud' };
  // refreshSession, not getSession: the local JWT was minted before the change
  // and still carries the old claims, so reading it would report failure on a
  // link that has already been accepted.
  await sb.auth.refreshSession();
  return accountState();
}

/** Confirm the code from startLink. The uid does not change. */
export async function confirmLink(email: string, code: string): Promise<void> {
  const sb = supabase();
  if (!sb) throw new Error('Cloud sync is not configured');
  const { error } = await sb.auth.verifyOtp({
    email: email.trim().toLowerCase(),
    token: code.trim(),
    // 'email_change' is the type for a link, not 'email' — using the wrong one
    // returns a flat "Token has expired or is invalid" on a perfectly good code.
    type: 'email_change',
  });
  if (error) throw error;
}

/** Sign in on a NEW device, to an account that already exists. */
export async function startSignIn(email: string): Promise<void> {
  const sb = supabase();
  if (!sb) throw new Error('Cloud sync is not configured');
  const { error } = await sb.auth.signInWithOtp({
    email: email.trim().toLowerCase(),
    // ⚠️ FALSE. Left true, a typo'd address silently creates a brand new empty
    // account and the user is told they signed in successfully — then finds
    // their fleet gone, which is indistinguishable from data loss.
    options: { shouldCreateUser: false },
  });
  if (error) throw error;
}

export async function confirmSignIn(email: string, code: string): Promise<string> {
  const sb = supabase();
  if (!sb) throw new Error('Cloud sync is not configured');
  const { data, error } = await sb.auth.verifyOtp({
    email: email.trim().toLowerCase(), token: code.trim(), type: 'email',
  });
  if (error) throw error;
  const id = data.user?.id;
  if (!id) throw new Error('Signed in but no user id was returned');
  return id;
}

/**
 * ⚠️ SIGNING OUT OF AN ANONYMOUS SESSION IS PERMANENT DATA LOSS, so callers
 * must check this first and say so. There is no way back into an anonymous
 * account — no email, no password, no recovery. The cloud rows survive and
 * nobody can ever read them again.
 */
export async function signOutIsDestructive(): Promise<boolean> {
  return (await accountState()).kind === 'anonymous';
}

export async function signOut(): Promise<void> {
  const sb = supabase();
  if (!sb) return;
  await sb.auth.signOut();
}

/**
 * What the cloud actually holds for this account, counted server-side.
 *
 * ⚠️ COUNTED IN POSTGRES, NOT INFERRED FROM THE PHONE. "Last mirrored 2 minutes
 * ago" says a sync ran; it does not say anything arrived, and after a day of
 * this project's sync bugs - a watermark that skipped waveforms, a rejected row
 * that aborted the run, three OTAs that reached nobody - the difference matters.
 * These are HEAD requests with count=exact under the user's own session, so
 * they are subject to the same RLS as everything else: this returns what THIS
 * account can see, which is the only number worth showing.
 */
export interface CloudInventory {
  vehicles: number; batteries: number; cranks: number;
  waveforms: number; ocv: number; samples: number;
}

export async function cloudInventory(): Promise<CloudInventory | null> {
  const sb = supabase();
  if (!sb) return null;
  const { data } = await sb.auth.getSession();
  if (!data.session) return null;

  const one = async (table: string) => {
    const { count, error } = await sb.from(table).select('*', { count: 'exact', head: true });
    // A failed count is reported as a failed count, not as zero. Zero is a
    // legitimate answer and "we could not ask" is not the same thing.
    if (error) throw new Error(`${table}: ${error.message}`);
    return count ?? 0;
  };

  return {
    vehicles: await one('vehicles'),
    batteries: await one('batteries'),
    cranks: await one('crank_events'),
    waveforms: await one('waveforms'),
    ocv: await one('ocv_readings'),
    samples: await one('samples'),
  };
}
