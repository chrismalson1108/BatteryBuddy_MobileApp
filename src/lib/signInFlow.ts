/**
 * Which door the account screen's main action goes through.
 *
 * ⚠️ DECIDED FROM AN ARGUMENT, NEVER FROM CAPTURED STATE. The failed-password
 * dialog's "Email me a code" button cleared the field and called send() - but
 * that send() closed over the render in which the wrong password was still
 * typed, so it re-ran signInWithPassword, failed the same way, and showed the
 * same dialog again; no code was ever sent from it (W2-058). The screen now
 * passes the password explicitly and asks this.
 *
 * - 'link'     - anonymous session saving its data to an email (keeps the uid)
 * - 'password' - one-step sign-in with the password typed
 * - 'code'     - no password given: email a one-time code
 */
export type SignInPath = 'password' | 'link' | 'code';

export function chooseSignInPath(p: { linking: boolean; password: string }): SignInPath {
  if (p.linking) return 'link';
  return p.password ? 'password' : 'code';
}
