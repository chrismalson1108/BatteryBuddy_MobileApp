/**
 * The account wall.
 *
 * ⚠️ A CONDITIONAL RENDER, NOT A ROUTE, AND THAT IS THE ENFORCEMENT. A /login
 * route has to be guarded by a redirect somewhere, and expo-router will open
 * batterybuddy:///vehicle/<id> straight past a redirect that has not run yet.
 * Rendering this INSTEAD of the navigator means there is no navigator to
 * deep-link into while signed out — the gate cannot be raced, because the thing
 * it guards has not been mounted.
 *
 * ⚠️ NO "FORGOT PASSWORD?" LINK, DELIBERATELY. Supabase can send a reset email,
 * but the link in it opens a WEB page this project does not have, on a project
 * capped at two emails an hour. A link that cannot work is worse than no link
 * on the one screen somebody reaches when they are already locked out. When
 * there is a reset page to land on, this is where it goes.
 */

import React, { useState } from 'react';
import {
  View, Text, TextInput, KeyboardAvoidingView, Platform, ScrollView, Pressable,
} from 'react-native';

import { signUpWithPassword, signInWithPassword } from '../lib/account';
import { Body, Button, Caption, Card, MAX_FONT_SCALE, Title } from './components';
import { MEASURE, useLayout } from './layout';
import { Mark, Wordmark } from './Wordmark';
import { radius, space, type as T, useTheme } from './theme';

/** The sign-in card's width cap at every size (spec A.8.9): a form, not a page. */
export const LOGIN_CARD_MAX = 440;
/** The line under the name: what the app is for, before anyone is asked for anything. */
export const LOGIN_VALUE_LINE = 'Know your car battery\'s charge and health.';
import { UpdatePendingNotice } from './UpdatePendingNotice';
import { versionInfo } from '../lib/versionInfo';

export default function LoginScreen() {
  const t = useTheme();
  const L = useLayout();
  const [mode, setMode] = useState<'signin' | 'signup'>('signin');
  const [email, setEmail] = useState('');
  const [pw, setPw] = useState('');
  const [show, setShow] = useState(false);
  const [busy, setBusy] = useState(false);
  // ⚠️ INLINE, NOT AN Alert. A modal that has to be dismissed before the field
  // it is complaining about is visible again is the wrong shape for a form
  // error — you cannot read the message and fix the typo at the same time.
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  const signingUp = mode === 'signup';
  const canSubmit = email.includes('@') && pw.length >= 6 && !busy;

  // Fields at least 48 pt (spec A.8.9).
  const field = {
    backgroundColor: t.surfaceAlt,
    color: t.text,
    borderRadius: radius.md,
    paddingHorizontal: 14,
    paddingVertical: 13,
    fontSize: 16,
    minHeight: 48,
  } as const;

  const swap = () => {
    setMode(signingUp ? 'signin' : 'signup');
    setPw(''); setError(null); setNotice(null);
  };

  const submit = async () => {
    setError(null); setNotice(null);
    if (!email.includes('@')) { setError('That does not look like an email address.'); return; }
    if (pw.length < 6) { setError('Passwords are at least six characters.'); return; }
    setBusy(true);
    try {
      if (signingUp) await signUpWithPassword(email, pw);
      else await signInWithPassword(email, pw);
      // No navigation: the gate watches auth state and swaps this whole screen
      // for the app the moment a session exists.
    } catch (e: any) {
      const msg = e?.message ?? String(e);
      if (msg === 'CONFIRM_EMAIL_REQUIRED') {
        setNotice('Almost there — open the link we just emailed you, then sign in.');
      } else if (/already registered|already been registered|user already exists/i.test(msg)) {
        // The wrong door, not a failure. Move them rather than telling them off.
        setMode('signin');
        setNotice(`${email.trim().toLowerCase()} already has an account. Enter your password to sign in.`);
      } else if (/invalid login credentials/i.test(msg)) {
        setError('Wrong email or password.');
      } else if (/network|fetch/i.test(msg)) {
        setError('Could not reach the server. Check your connection and try again.');
      } else {
        setError(msg);
      }
    } finally {
      setBusy(false);
    }
  };

  return (
    <KeyboardAvoidingView
      behavior={Platform.OS === 'ios' ? 'padding' : undefined}
      style={{ flex: 1, backgroundColor: t.bg }}
    >
      <ScrollView
        testID="login-scroll"
        contentContainerStyle={{ padding: L.pad, flexGrow: 1, justifyContent: 'center' }}
        keyboardShouldPersistTaps="handled"
      >
        {/* E46 (spec A.8.9): one centred column, never wider than 440, at every size; centred vertically too. */}
        <View testID="login-column" style={{ width: '100%', maxWidth: LOGIN_CARD_MAX, alignSelf: 'center' }}>
          <View style={{ alignItems: 'center', marginBottom: space.xl }}>
            <Mark size={56} />
            <Title style={{ marginTop: space.md }}>BatteryBuddy</Title>
            <Body dim style={{ marginTop: space.xs, textAlign: 'center', maxWidth: MEASURE }}>{LOGIN_VALUE_LINE}</Body>
            <Caption style={{ marginTop: space.xs }}>
              {signingUp ? 'Create an account to get started' : 'Sign in to see your vehicles'}
            </Caption>
          </View>

          {/* E46: a fresh install runs the binary's built-in code for its first session; when the update it downloaded
              is waiting, say so before anyone signs in on the older code. */}
          <UpdatePendingNotice style={{ marginBottom: space.md }} />

          <Card>
            <Caption>Email</Caption>
            <TextInput
              style={[field, { marginTop: space.xs }]}
              placeholder="you@example.com"
              placeholderTextColor={t.textDim}
              value={email}
              onChangeText={(v) => { setEmail(v); setError(null); }}
              autoCapitalize="none"
              autoCorrect={false}
              keyboardType="email-address"
              // iOS keychain autofill — the thing that makes a login screen feel
              // native rather than hand-rolled.
              textContentType="emailAddress"
              autoComplete="email"
              editable={!busy}
              returnKeyType="next"
            />

            <Caption style={{ marginTop: space.md }}>Password</Caption>
            <View style={{ justifyContent: 'center' }}>
              <TextInput
                style={[field, { marginTop: space.xs, paddingRight: 64 }]}
                placeholder={signingUp ? 'At least 6 characters' : 'Your password'}
                placeholderTextColor={t.textDim}
                value={pw}
                onChangeText={(v) => { setPw(v); setError(null); }}
                autoCapitalize="none"
                autoCorrect={false}
                secureTextEntry={!show}
                textContentType={signingUp ? 'newPassword' : 'password'}
                autoComplete={signingUp ? 'new-password' : 'current-password'}
                editable={!busy}
                returnKeyType="go"
                onSubmitEditing={() => { if (canSubmit) void submit(); }}
              />
              {/* A 44 x 44 target (spec A.8.9), in the link colour: green is for the primary button. */}
              <Pressable
                testID="login-show-password"
                onPress={() => setShow((v) => !v)}
                style={{ position: 'absolute', right: 4, top: space.xs + 2, width: 44, height: 44, alignItems: 'center', justifyContent: 'center' }}
                accessibilityRole="button"
                accessibilityLabel={show ? 'Hide password' : 'Show password'}
              >
                <Text maxFontSizeMultiplier={MAX_FONT_SCALE} style={[T.label, { color: t.link }]}>
                  {show ? 'Hide' : 'Show'}
                </Text>
              </Pressable>
            </View>

            {error ? (
              <Body style={{ color: t.badText, marginTop: space.md }}>{error}</Body>
            ) : notice ? (
              <Body style={{ color: t.goodText, marginTop: space.md }}>{notice}</Body>
            ) : (
              <Caption testID="login-note" style={{ marginTop: space.md }}>
                {/* E46 (spec A.8.9, row 50): the same promise, in the words of the rest of the app. */}
                {signingUp
                  ? 'Your vehicles and their history are saved to this account, on any phone or iPad you sign in on.'
                  : 'Signing in brings back your vehicles and their history.'}
              </Caption>
            )}

            <View style={{ marginTop: space.lg }}>
              <Button
                label={signingUp ? 'Create account' : 'Sign in'}
                loading={busy}
                disabled={!canSubmit}
                onPress={() => void submit()}
              />
            </View>
          </Card>

          <View style={{ flexDirection: 'row', justifyContent: 'center', alignItems: 'center', flexWrap: 'wrap', marginTop: space.md, columnGap: 6 }}>
            <Caption>{signingUp ? 'Already have an account?' : 'New here?'}</Caption>
            {/* A 44-pt link button (spec A.8.9). */}
            <Button testID="login-switch" label={signingUp ? 'Sign in' : 'Create an account'} variant="link" fullWidth={false}
              style={{ alignSelf: 'center' }} onPress={swap} />
          </View>

          <View style={{ alignItems: 'center', marginTop: space.xxl, gap: 4 }}>
            <Caption>Built by</Caption>
            <Wordmark size={17} />
            {/* E46: which code is about to sign in. */}
            <Caption testID="login-version" style={{ marginTop: space.sm, fontSize: 11 }}>{versionInfo().label}</Caption>
          </View>
        </View>
      </ScrollView>
    </KeyboardAvoidingView>
  );
}
