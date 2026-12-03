import React, { useEffect, useRef, useState } from 'react';
import { ScrollView, View, Alert, TextInput } from 'react-native';
import { useLocalSearchParams, useNavigation, useRouter } from 'expo-router';
import { useShallow } from 'zustand/react/shallow';

import { useApp } from '../state/store';
import { forgetRoutes } from '../lib/tripTracker';
import { forgetLinkTarget } from '../state/linkKeeper';
import {
  accountState, startLink, confirmLink, startSignIn, confirmSignIn,
  signOut, signOutIsDestructive, refreshAndCheckLink,
  signInWithPassword, setPassword, cloudInventory,
  type AccountState, type CloudInventory,
} from '../lib/account';
import { chooseSignInPath } from '../lib/signInFlow';
import { Body, Button, Caption, Card, Divider, Heading, KeyValue, Row, Screen, SectionHeader, Stat } from '../ui/components';
import { contentStyle, MEASURE, useLayout } from '../ui/layout';
import { radius, space, useTheme } from '../ui/theme';

/** The note at the foot of the screen (spec A.9 row 45): what reaches the account, and by which route. */
export const ACCOUNT_FOOT_TEXT = 'This app reads the monitor over Bluetooth and backs up what it reads, so it works without signal and '
  + 'catches up later. A monitor with WiFi set up can also send readings to your account directly.';

type Stage = 'idle' | 'code-sent';

export default function AccountScreen() {
  const t = useTheme();
  const L = useLayout();
  const nav = useNavigation();
  const router = useRouter();
  // ⚠️ A SELECTOR, NOT A BARE useApp() (APP-09): the bare hook re-rendered this
  // screen on every store write, including 2 Hz telemetry it never shows.
  const { pushToCloud, refreshFleet } = useApp(useShallow((s) => ({ pushToCloud: s.pushToCloud, refreshFleet: s.refreshFleet })));

  const [state, setState] = useState<AccountState>({ kind: 'no-cloud' });
  const [email, setEmail] = useState('');
  const [code, setCode] = useState('');
  const [pw, setPw] = useState('');
  const lastSentAt = useRef(0);
  const [inv, setInv] = useState<CloudInventory | null>(null);
  const [invErr, setInvErr] = useState<string | null>(null);
  const [stage, setStage] = useState<Stage>('idle');
  const [busy, setBusy] = useState(false);

  useEffect(() => { nav.setOptions({ title: 'Account' }); }, [nav]);
  const reload = async () => {
    const st = await accountState();
    setState(st);
    // Only once signed in - an anonymous session can count its own rows, but
    // the number is meaningless when nobody can ever read them again.
    if (st.kind === 'linked') {
      try { setInv(await cloudInventory()); setInvErr(null); }
      catch (e: any) { setInv(null); setInvErr(e?.message ?? String(e)); }
    } else { setInv(null); setInvErr(null); }
  };
  useEffect(() => { void reload(); }, []);

  // ⚠️ A MODE, NOT A DERIVATION - AND THAT DISTINCTION WAS A DEAD END. This was
  // `state.kind === 'anonymous'`, so an anonymous session could ONLY link. The
  // moment the address was already registered - which is exactly what happens
  // after linking once and signing out - updateUser({email}) failed every
  // attempt, and the "already have an account?" card below was text with no
  // button. There was no route to sign in from that screen at all.
  //
  // Linking is still the DEFAULT while anonymous, and for the original reason:
  // updateUser keeps the uid, so data already uploaded stays owned by the same
  // id instead of being stranded behind one nobody can authenticate as.
  // ⚠️ A CALLER CAN NAME THE DOOR, AND SETTINGS DOES. "I already have an
  // account" pushed here with no parameter, so an anonymous user - which is
  // exactly who taps it, having linked once and signed out - landed on the
  // LINK form. That form can only fail for them: their address is already
  // taken. The recovery existed (a "Sign in instead" button further down) but
  // the button's own promise was broken by where it led, and the first thing
  // they saw was the wrong door with no sign that it was wrong.
  const params = useLocalSearchParams<{ mode?: string }>();
  const initialMode = params.mode === 'signin' ? 'signin' : params.mode === 'link' ? 'link' : null;
  const [mode, setMode] = useState<'link' | 'signin' | null>(initialMode);
  const linking = mode === null ? state.kind === 'anonymous' : mode === 'link';

  // ⚠️ THE PASSWORD IS AN ARGUMENT, DEFAULTING TO THE FIELD. The dialog's
  // "Email me a code" calls send('') - setPw('') alone does not reach a send()
  // created in the render that still held the wrong password (W2-058).
  const send = async (password: string = pw) => {
    const path = chooseSignInPath({ linking, password });
    if (!email.includes('@')) { Alert.alert('Check the address', 'That does not look like an email address.'); return; }
    // ⚠️ A PASSWORD IS REQUIRED WHEN CREATING THE ACCOUNT, NOT OPTIONAL. It was
    // optional, and an account made without one can be entered ONLY by emailed
    // code - on a project capped at 2 emails an hour, whose template had to be
    // hand-edited before it contained a code at all. That is how the owner of
    // this project ended up locked out of his own data: linked, no password,
    // and the only door left was the one rate limit stood in front of.
    if (path === 'link' && password.length < 6) {
      Alert.alert('Choose a password', 'Use at least six characters. This is how you sign in on another device.');
      return;
    }
    // ⚠️ THE SEND QUOTA IS TINY AND SHARED ACROSS THE WHOLE PROJECT. Supabase's
    // built-in SMTP allows a handful of messages an hour for the entire
    // project, not per user - so every stray tap on "Send me a code", every
    // retry after a mistyped address, and the "Email me a code" button in the
    // failed-password dialog spend from the same bucket. Once it is empty
    // NOBODY can sign in until it refills, which is a far worse failure than
    // making someone wait thirty seconds.
    const since = Date.now() - lastSentAt.current;
    if (since < 30_000) {
      Alert.alert(
        'Just sent one',
        `Check your inbox — a code went out ${Math.round(since / 1000)} seconds ago. Sending again uses up the `
        + 'limited number of emails this project can send per hour.',
      );
      return;
    }
    setBusy(true);
    try {
      // ⚠️ A PASSWORD SIGN-IN IS ONE STEP, SO IT MUST NOT FALL THROUGH TO THE
      // CODE FLOW. If the user typed one, use it and be done - sending a code
      // afterwards would leave the screen waiting for something they do not
      // need and have not been told to expect.
      if (path === 'password') {
        await signInWithPassword(email, password);
        await refreshFleet();
        await reload();
        setPw(''); setStage('idle');
        void pushToCloud();
        Alert.alert('Signed in', 'Your fleet will appear as it downloads.');
        router.back();
        return;
      }
      if (path === 'link') {
        await startLink(email, password || undefined);
        // ⚠️ WITH "CONFIRM EMAIL" OFF, updateUser TAKES EFFECT IMMEDIATELY AND
        // NO EMAIL IS SENT AT ALL. Going straight to the code screen would park
        // the user in front of a field waiting for a message that is never
        // coming, on a change that has already succeeded. Look before assuming.
        const after = await refreshAndCheckLink();
        if (after.kind === 'linked') {
          setState(after); setPw(''); setStage('idle');
          void pushToCloud();
          Alert.alert('Account created',
            `You are signed in as ${after.email}. Everything on this phone is being saved to it now, and you can `
            + 'sign in with this email and password on any device.');
          router.back();
          return;
        }
        lastSentAt.current = Date.now();
      } else {
        await startSignIn(email);
        lastSentAt.current = Date.now();
      }
      setStage('code-sent');
    } catch (e: any) {
      const msg = e?.message ?? String(e);
      // ⚠️ "ALREADY REGISTERED" IS NOT A FAILURE, IT IS THE WRONG DOOR. Linking
      // an address that already has an account is precisely what someone does
      // after linking once and signing out, and reporting the raw GoTrue error
      // left them stuck on a screen with no other option.
      // ⚠️ GoTrue ANSWERS "NO PASSWORD SET" AND "WRONG PASSWORD" IDENTICALLY.
      // An account created by linking has no password at all, so telling the
      // user their password is wrong would be a guess - and the wrong one for
      // anybody who has never set one. Name both possibilities and leave the
      // emailed-code route in front of them.
      if (/invalid login credentials/i.test(msg) && path === 'password') {
        Alert.alert(
          'That did not sign you in',
          'Either the password is wrong, or this account has never had one — an account created by saving your data '
          + 'to an email does not get a password until you set one. Try the emailed code instead; you can set a '
          + 'password once you are in.',
          [{ text: 'OK' },
           // Goes through send(), so the 30 s cooldown and the rate-limit
           // message apply here too rather than being a second way to spend
           // the quota.
           { text: 'Email me a code', onPress: () => { setPw(''); void send(''); } }],
        );
      } else if (/already|exists|registered|taken/i.test(msg) && linking) {
        Alert.alert(
          'That email already has an account',
          `${email} is already set up. Sign in to it instead — the vehicles and cranks on this phone will be saved `
          + 'to it as soon as you do.',
          [{ text: 'Cancel', style: 'cancel' },
           { text: 'Sign in instead', onPress: () => { setMode('signin'); setStage('idle'); } }],
        );
      } else if (/rate limit|too many requests|429/i.test(msg)) {
        // ⚠️ THIS IS A PROJECT-WIDE QUOTA, NOT A PROBLEM WITH THE ACCOUNT, and
        // the raw GoTrue string reads like the latter. Say which it is, and say
        // the way out that does not involve waiting.
        Alert.alert(
          'Too many emails sent',
          'This project can only send a few sign-in emails per hour and that limit is used up. It refills within '
          + 'the hour.\n\nIf you already know the password for this account, leave the code alone and sign in with '
          + 'the password instead — that sends no email at all.',
        );
      } else {
        Alert.alert('Could not send the code', msg);
      }
    } finally { setBusy(false); }
  };

  const confirm = async () => {
    setBusy(true);
    try {
      if (linking) {
        await confirmLink(email, code);
      } else {
        await confirmSignIn(email, code);
        // A fresh device starts empty; pull before the user sees the fleet.
        await refreshFleet();
      }
      await reload();
      setStage('idle'); setCode('');
      void pushToCloud();
      Alert.alert(
        linking ? 'Saved' : 'Signed in',
        linking
          ? 'Your existing data is now tied to this email and can be restored on another device.'
          : 'Signed in. Your fleet will appear as it downloads.',
      );
      router.back();
    } catch (e: any) {
      Alert.alert('That code did not work', e?.message ?? String(e));
    } finally { setBusy(false); }
  };

  /**
   * ⚠️ LET GO OF THE MONITOR BEFORE THE SESSION. Signing out unmounts the
   * navigator and nothing else: the transport, the 2 Hz telemetry handler
   * (still writing soc_state and starting location tracking), the 120 s
   * autosync interval and background location all kept running behind the
   * login screen (W2-060). disconnectByUser stops tracking, clears the
   * interval, persists liveSoc and keeps auto-reconnect off until the user
   * connects again - signing out is a deliberate act. A teardown failure must
   * not leave the user unable to sign out, so it is swallowed here.
   */
  const teardownThenSignOut = async () => {
    // E43 (review T1): the background link is paused FIRST - the cars this phone waits for are this account's,
    // and a request completing between the disconnect and the pause stayed linked behind the login screen.
    try { await forgetLinkTarget(); } catch { /* sign out regardless */ }
    try { await useApp.getState().disconnectByUser(); } catch { /* sign out regardless */ }
    // The parked-spot geofences belong to this account's cars: without this
    // they kept relaunching the app to record drives after sign-out, for
    // whoever signs in next (build 46 review).
    try { await forgetRoutes(); } catch { /* sign out regardless */ }
    await signOut();
  };

  const doSignOut = async () => {
    // ⚠️ SIGNING OUT OF AN ANONYMOUS SESSION IS PERMANENT. There is no email,
    // no password and no recovery path back into that uid — the rows survive in
    // Postgres and become unreadable for ever. The prompt has to say so.
    if (await signOutIsDestructive()) {
      Alert.alert(
        'This cannot be undone',
        'This account has no email attached, so there is no way to sign back into it. Everything already uploaded '
        + 'becomes permanently unreachable. Add an email first if you want to keep it.',
        [{ text: 'Cancel', style: 'cancel' },
         { text: 'Sign out anyway', style: 'destructive', onPress: async () => { await teardownThenSignOut(); await reload(); } }],
      );
      return;
    }
    // ⚠️ A RECOVERABLE SIGN-OUT STILL NEEDS A CONFIRMATION. This path had none -
    // one tap on a ghost button and the account was disconnected, which is
    // exactly how it happened. Nothing is lost (the phone keeps every reading
    // and the email can sign back in), but the app stops mirroring, the fleet
    // screen changes under you, and "did I just delete my data" is a genuinely
    // frightening question to have to ask. The prompt answers it up front.
    Alert.alert(
      'Sign out?',
      'Your vehicles and crank history stay on this phone, and everything saved to '
      + `${state.kind === 'linked' ? state.email : 'your account'} can be restored by signing back in. `
      // ⚠️ SAY THAT THE APP CLOSES BEHIND YOU. Signing out used to leave you in
      // the app with the mirror switched off; there is a login gate now, so it
      // returns you to the sign-in screen and nothing is reachable until you
      // come back. That is a materially different thing to agree to.
      + 'You will be returned to the sign-in screen and will need your password to get back in.',
      [{ text: 'Cancel', style: 'cancel' },
       { text: 'Sign out', onPress: async () => { await teardownThenSignOut(); await reload(); } }],
    );
  };

  const field = {
    backgroundColor: t.surfaceAlt, color: t.text, borderRadius: radius.md,
    padding: space.md, fontSize: 16, marginTop: space.sm, minHeight: 48,
  } as const;

  return (
    <Screen>
      <ScrollView testID="account-scroll" contentContainerStyle={[contentStyle(L, 'reading'), { paddingTop: L.pad, gap: space.md, paddingBottom: 60 }]}>
        {state.kind === 'no-cloud' ? (
          <Card><Body dim>Cloud sync is not configured for this build.</Body></Card>
        ) : state.kind === 'linked' ? (
          <>
            <Card>
              <KeyValue k="Signed in as" v={state.email} />
              <Caption style={{ marginTop: space.sm, maxWidth: MEASURE }}>
                Your vehicles, crank history, waveforms and resting-voltage readings are stored under this account and
                can be restored by signing in on another device.
              </Caption>
            </Card>
            <Card>
              <Heading>What is backed up</Heading>
              {invErr ? (
                <Caption style={{ color: t.watchText, marginTop: space.sm, maxWidth: MEASURE }}>
                  Could not read the backup: {invErr}
                </Caption>
              ) : inv ? (
                <>
                  {/* E46 (spec A.9 row 46): the app's words for each. The counts are unchanged. */}
                  <Row gap={space.lg} style={{ marginTop: space.sm, flexWrap: 'wrap', rowGap: space.md }}>
                    <Stat label="Vehicles" value={String(inv.vehicles)} />
                    <Stat label="Engine starts" value={String(inv.cranks)} />
                    <Stat label="Start graphs" value={String(inv.waveforms)} />
                  </Row>
                  <Divider />
                  <Row gap={space.lg} style={{ flexWrap: 'wrap', rowGap: space.md }}>
                    <Stat label="Batteries" value={String(inv.batteries)} />
                    <Stat label="Resting readings" value={String(inv.ocv)} />
                    <Stat label="Readings" value={String(inv.samples)} />
                  </Row>
                  {/* ⚠️ COUNTED IN POSTGRES, NOT ON THIS PHONE. "Last mirrored
                      2 minutes ago" only says a sync RAN. These are what the
                      server actually holds for this account. */}
                  <Caption style={{ marginTop: space.sm, maxWidth: MEASURE }}>
                    Counted on the server just now, under this account. Sign in anywhere else and this is what comes
                    back.
                  </Caption>
                </>
              ) : (
                <Caption style={{ marginTop: space.sm }}>Counting…</Caption>
              )}
            </Card>

            <Card>
              <Heading>Password</Heading>
              <Body dim style={{ marginTop: space.xs, maxWidth: MEASURE }}>
                Set one to sign in without waiting for an email. An account created by saving your data to an email
                does not have one until you do this.
              </Body>
              <TextInput
                style={field}
                placeholder="New password"
                placeholderTextColor={t.textDim}
                value={pw}
                onChangeText={setPw}
                autoCapitalize="none"
                autoCorrect={false}
                secureTextEntry
                editable={!busy}
              />
              <View style={{ marginTop: space.md }}>
                <Button
                  label="Save password"
                  variant="secondary"
                  loading={busy}
                  onPress={async () => {
                    if (pw.length < 6) {
                      Alert.alert('Too short', 'Use at least six characters.');
                      return;
                    }
                    setBusy(true);
                    try {
                      await setPassword(pw);
                      setPw('');
                      Alert.alert('Password set', 'You can now sign in with it on any device.');
                    } catch (e: any) {
                      Alert.alert('Could not set it', e?.message ?? String(e));
                    } finally { setBusy(false); }
                  }}
                />
              </View>
            </Card>
            <Button label="Sign out" variant="ghost" onPress={doSignOut} />
          </>
        ) : (
          <>
            <Card>
              <Body style={{ fontWeight: '600', color: linking ? t.watchText : t.text }}>
                {linking ? 'Your backup cannot be recovered yet' : 'Sign in to restore a fleet'}
              </Body>
              <Body dim style={{ marginTop: space.sm, maxWidth: MEASURE }}>
                {linking
                  ? 'Everything is being uploaded, but it is tied to this install. Reinstall the app or change phones '
                    + 'and it becomes unreachable — by you and by us. Adding an email keeps the data exactly as it is '
                    + 'and makes it recoverable.'
                  : 'Enter the email this fleet was saved under. We will send a six-digit code.'}
              </Body>
              {/* E46 (spec A.9 row 44): "No password — there is nothing for this app to store or leak." sat above a
                  password field, and every account made here now has a password. It is gone; the field's own
                  caption below says what leaving it blank does. */}

              <TextInput
                style={field}
                placeholder="you@example.com"
                placeholderTextColor={t.textDim}
                value={email}
                onChangeText={setEmail}
                autoCapitalize="none"
                autoCorrect={false}
                keyboardType="email-address"
                editable={stage === 'idle' && !busy}
              />

              <TextInput
                style={field}
                placeholder={linking ? 'Choose a password' : 'Password (or leave blank for a code)'}
                placeholderTextColor={t.textDim}
                value={pw}
                onChangeText={setPw}
                autoCapitalize="none"
                autoCorrect={false}
                secureTextEntry
                editable={stage === 'idle' && !busy}
              />
              <Caption style={{ marginTop: space.xs, maxWidth: MEASURE }}>
                {linking
                  ? 'At least 6 characters. You sign in with this email and password on any device — no code, no second step.'
                  : 'Leave it blank and we will email you a six-digit code instead.'}
              </Caption>

              {stage === 'code-sent' ? (
                <>
                  <Caption style={{ marginTop: space.md, maxWidth: MEASURE }}>
                    Check your email. If it has a six-digit code, enter it below. If it only has a link, open the
                    link and then tap the button underneath — the link may land on a page that does not load, which
                    is harmless and does not mean it failed.
                  </Caption>
                  <TextInput
                    style={field}
                    placeholder="6-digit code"
                    placeholderTextColor={t.textDim}
                    value={code}
                    onChangeText={setCode}
                    keyboardType="number-pad"
                    maxLength={6}
                    editable={!busy}
                  />
                  <View style={{ marginTop: space.md }}>
                    <Button label={linking ? 'Save my data' : 'Sign in'} loading={busy} onPress={confirm} />
                  </View>
                  {/* ⚠️ THE EMAIL MAY CONTAIN A LINK RATHER THAN A CODE, AND
                      THE LINK MAY ALREADY HAVE WORKED. Supabase's default
                      change-email template sends {{ .ConfirmationURL }} with no
                      token in it, and that URL verifies server-side BEFORE
                      redirecting - so a project whose Site URL is unset accepts
                      the change and then dumps the user on a dead
                      localhost:3000 page. Without this button the app sits
                      waiting for a code that was never sent, on an account that
                      is already linked. */}
                  {/* ⚠️ ONLY ON THE LINKING PATH - IT CANNOT WORK FOR SIGN-IN.
                      An email-CHANGE link updates the user record, so refreshing
                      this app's existing session sees the new address. A
                      SIGN-IN link does something different: it mints a session
                      in whatever browser opened it, and this app is not that
                      browser. There is no deep link registered, so the token
                      never reaches here and refreshing finds exactly what it
                      found before. Offering the button there promised a
                      recovery that was not possible, which is worse than not
                      offering it. */}
                  {linking ? (
                  <Button
                    label="I clicked the link in the email"
                    variant="secondary"
                    loading={busy}
                    onPress={async () => {
                      setBusy(true);
                      try {
                        const st = await refreshAndCheckLink();
                        setState(st);
                        if (st.kind === 'linked') {
                          setStage('idle'); setCode('');
                          void pushToCloud();
                          Alert.alert('Saved',
                            `Your data is now tied to ${st.email} and can be restored on another device.`);
                          router.back();
                        } else {
                          Alert.alert('Not confirmed yet',
                            'The change has not come through. Open the link in the email, or paste the six-digit code if the email has one.');
                        }
                      } catch (e: any) {
                        Alert.alert('Could not check', e?.message ?? String(e));
                      } finally { setBusy(false); }
                    }}
                  />
                  ) : (
                    <Caption style={{ marginTop: space.sm, color: t.watchText, maxWidth: MEASURE }}>
                      Signing in needs the six-digit code from the email — a link will not work here, because it
                      signs in the browser rather than this app. If the email only has a link, use a different
                      address with a password instead; nothing on this phone is lost.
                    </Caption>
                  )}
                  <Button label="Use a different address" variant="ghost"
                          onPress={() => { setStage('idle'); setCode(''); }} />
                </>
              ) : (
                <>
                  <View style={{ marginTop: space.md }}>
                    {/* ⚠️ IT SAID "Send me a code" ON BOTH PATHS. With email
                        confirmation off, creating an account sends NO email at
                        all - it completes the instant you press this - so the
                        button promised a message that never arrives and left
                        the user watching an inbox for nothing. */}
                    <Button label={linking ? 'Create account' : pw ? 'Sign in' : 'Send me a code'}
                            loading={busy} onPress={() => void send()} />
                  </View>
                  {state.kind === 'anonymous' && !linking ? (
                    <Button label="Use a new email instead" variant="ghost"
                            onPress={() => { setMode('link'); setStage('idle'); setCode(''); }} />
                  ) : null}
                </>
              )}
            </Card>

            {linking ? (
              <>
                <SectionHeader title="Already have an account?" />
                <Card>
                  {/* ⚠️ THE OLD COPY HERE WAS WRONG AND IT WAS FRIGHTENING. It
                      said signing in "abandons the data on this phone", which
                      was true before the sync grew an owner guard: changing
                      owner now RESETS the watermarks and re-uploads everything
                      local under the new account, so the phone's data follows
                      you. Only rows already pushed under the throwaway
                      anonymous id stay behind, and those are duplicates of what
                      is still on the device. */}
                  <Body dim style={{ maxWidth: MEASURE }}>
                    Sign in and everything on this phone is saved to that account — the vehicles, the crank history
                    and the waveforms all upload again under it.
                  </Body>
                  <View style={{ marginTop: space.md }}>
                    <Button label="Sign in instead" variant="secondary"
                            onPress={() => { setMode('signin'); setStage('idle'); setCode(''); }} />
                  </View>
                </Card>
              </>
            ) : null}
          </>
        )}

        <Divider />
        {/* E46 (spec A.9 row 45): "The monitor never talks to the cloud" stopped being true with the WiFi uplink
            (firmware 0.35.0, device-ingest). */}
        <Caption testID="account-foot" style={{ maxWidth: MEASURE }}>{ACCOUNT_FOOT_TEXT}</Caption>
      </ScrollView>
    </Screen>
  );
}
