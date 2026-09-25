import React, { useEffect, useState } from 'react';
import { ScrollView, View, Alert, TextInput } from 'react-native';
import { useNavigation, useRouter } from 'expo-router';

import { useApp } from '../state/store';
import {
  accountState, startLink, confirmLink, startSignIn, confirmSignIn,
  signOut, signOutIsDestructive, refreshAndCheckLink, type AccountState,
} from '../lib/account';
import { Body, Button, Caption, Card, Divider, KeyValue, Screen, SectionHeader } from '../ui/components';
import { space, useTheme } from '../ui/theme';

type Stage = 'idle' | 'code-sent';

export default function AccountScreen() {
  const t = useTheme();
  const nav = useNavigation();
  const router = useRouter();
  const { pushToCloud, refreshFleet } = useApp();

  const [state, setState] = useState<AccountState>({ kind: 'no-cloud' });
  const [email, setEmail] = useState('');
  const [code, setCode] = useState('');
  const [stage, setStage] = useState<Stage>('idle');
  const [busy, setBusy] = useState(false);

  useEffect(() => { nav.setOptions({ title: 'Account' }); }, [nav]);
  const reload = async () => setState(await accountState());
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
  const [mode, setMode] = useState<'link' | 'signin' | null>(null);
  const linking = mode === null ? state.kind === 'anonymous' : mode === 'link';

  const send = async () => {
    if (!email.includes('@')) { Alert.alert('Check the address', 'That does not look like an email address.'); return; }
    setBusy(true);
    try {
      if (linking) await startLink(email);
      else await startSignIn(email);
      setStage('code-sent');
    } catch (e: any) {
      const msg = e?.message ?? String(e);
      // ⚠️ "ALREADY REGISTERED" IS NOT A FAILURE, IT IS THE WRONG DOOR. Linking
      // an address that already has an account is precisely what someone does
      // after linking once and signing out, and reporting the raw GoTrue error
      // left them stuck on a screen with no other option.
      if (/already|exists|registered|taken/i.test(msg) && linking) {
        Alert.alert(
          'That email already has an account',
          `${email} is already set up. Sign in to it instead — the vehicles and cranks on this phone will be saved `
          + 'to it as soon as you do.',
          [{ text: 'Cancel', style: 'cancel' },
           { text: 'Sign in instead', onPress: () => { setMode('signin'); setStage('idle'); } }],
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
         { text: 'Sign out anyway', style: 'destructive', onPress: async () => { await signOut(); await reload(); } }],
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
      + 'The app will stop backing up until you do.',
      [{ text: 'Cancel', style: 'cancel' },
       { text: 'Sign out', onPress: async () => { await signOut(); await reload(); } }],
    );
  };

  const field = {
    backgroundColor: t.surfaceAlt, color: t.text, borderRadius: 10,
    padding: space.md, fontSize: 16, marginTop: space.sm,
  } as const;

  return (
    <Screen>
      <ScrollView contentContainerStyle={{ padding: space.lg, gap: space.md, paddingBottom: 60 }}>
        {state.kind === 'no-cloud' ? (
          <Card><Body dim>Cloud sync is not configured for this build.</Body></Card>
        ) : state.kind === 'linked' ? (
          <>
            <Card>
              <KeyValue k="Signed in as" v={state.email} />
              <Caption style={{ marginTop: space.sm }}>
                Your vehicles, crank history, waveforms and resting-voltage readings are stored under this account and
                can be restored by signing in on another device.
              </Caption>
            </Card>
            <Button label="Sign out" variant="ghost" onPress={doSignOut} />
          </>
        ) : (
          <>
            <Card>
              <Body style={{ fontWeight: '600', color: linking ? t.watch : t.text }}>
                {linking ? 'Your backup cannot be recovered yet' : 'Sign in to restore a fleet'}
              </Body>
              <Body dim style={{ marginTop: space.sm }}>
                {linking
                  ? 'Everything is being uploaded, but it is tied to this install. Reinstall the app or change phones '
                    + 'and it becomes unreachable — by you and by us. Adding an email keeps the data exactly as it is '
                    + 'and makes it recoverable.'
                  : 'Enter the email this fleet was saved under. We will send a six-digit code.'}
              </Body>
              <Caption style={{ marginTop: space.sm }}>
                No password — there is nothing for this app to store or leak.
              </Caption>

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

              {stage === 'code-sent' ? (
                <>
                  <Caption style={{ marginTop: space.md }}>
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
                  <Button label="Use a different address" variant="ghost"
                          onPress={() => { setStage('idle'); setCode(''); }} />
                </>
              ) : (
                <>
                  <View style={{ marginTop: space.md }}>
                    <Button label="Send me a code" loading={busy} onPress={send} />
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
                  <Body dim>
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
        <Caption>
          The monitor never talks to the cloud. This phone reads it over Bluetooth and mirrors what it reads, so the
          app keeps working with no signal — in a garage, or out of coverage — and catches up afterwards.
        </Caption>
      </ScrollView>
    </Screen>
  );
}
