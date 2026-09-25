/**
 * The account wall.
 *
 * ⚠️ THIS IS A CONDITIONAL RENDER, NOT A ROUTE, AND THAT IS DELIBERATE. A
 * /login route has to be enforced by a redirect somewhere, and expo-router will
 * happily open batterybuddy:///vehicle/<id> straight past a redirect that has
 * not run yet. Rendering this INSTEAD of the navigator means there is no
 * navigator to deep-link into while signed out — the gate cannot be raced or
 * routed around, because the thing it guards does not exist yet.
 *
 * ⚠️ NO CODES, NO SECOND STEP. Email confirmation is off on this project, so
 * both signing up and signing in complete on the tap with no mail sent. The one
 * place a code could still appear is if somebody turns confirmation back on,
 * which signUpWithPassword reports explicitly rather than dropping the user on
 * a screen that will refuse them.
 */

import React, { useState } from 'react';
import { View, TextInput, Alert, KeyboardAvoidingView, Platform, ScrollView } from 'react-native';

import { signUpWithPassword, signInWithPassword } from '../lib/account';
import { Body, Button, Caption, Card, Heading, Screen, Title } from './components';
import { Mark, Wordmark } from './Wordmark';
import { radius, space, useTheme } from './theme';

export default function LoginScreen() {
  const t = useTheme();
  const [mode, setMode] = useState<'signin' | 'signup'>('signin');
  const [email, setEmail] = useState('');
  const [pw, setPw] = useState('');
  const [busy, setBusy] = useState(false);

  const signingUp = mode === 'signup';

  const field = {
    backgroundColor: t.surfaceAlt,
    color: t.text,
    borderRadius: radius.md,
    paddingHorizontal: 14,
    paddingVertical: 12,
    marginTop: space.sm,
    fontSize: 16,
  } as const;

  const submit = async () => {
    if (!email.includes('@')) {
      Alert.alert('Check the address', 'That does not look like an email address.');
      return;
    }
    if (pw.length < 6) {
      Alert.alert('Password too short', 'Use at least six characters.');
      return;
    }
    setBusy(true);
    try {
      if (signingUp) await signUpWithPassword(email, pw);
      else await signInWithPassword(email, pw);
      // No navigation here: the gate above watches the auth state and swaps
      // this screen for the app the moment a session exists.
    } catch (e: any) {
      const msg = e?.message ?? String(e);
      if (msg === 'CONFIRM_EMAIL_REQUIRED') {
        Alert.alert(
          'Check your email',
          'This project now requires email confirmation, so the account is not usable until you open the link '
          + 'we just sent. Nothing else is needed after that.',
        );
      } else if (/already registered|already been registered|user already exists/i.test(msg)) {
        // ⚠️ THE WRONG DOOR, NOT A FAILURE. Somebody who already has an account
        // and taps "Create account" should be moved, not told off.
        Alert.alert(
          'You already have an account',
          `${email.trim().toLowerCase()} is already registered. Signing you in instead — just enter your password.`,
          [{ text: 'OK', onPress: () => setMode('signin') }],
        );
      } else if (/invalid login credentials/i.test(msg)) {
        Alert.alert(
          'That did not sign you in',
          'The email or password is wrong. If you have never set a password on this account, create one from a '
          + 'device you are already signed in on.',
        );
      } else {
        Alert.alert(signingUp ? 'Could not create the account' : 'Could not sign in', msg);
      }
    } finally {
      setBusy(false);
    }
  };

  return (
    <Screen>
      <KeyboardAvoidingView behavior={Platform.OS === 'ios' ? 'padding' : undefined} style={{ flex: 1 }}>
        <ScrollView contentContainerStyle={{ padding: space.lg, flexGrow: 1, justifyContent: 'center' }}>
          <View style={{ alignItems: 'center', marginBottom: space.xl }}>
            <Mark size={54} />
            <Title style={{ marginTop: space.md }}>BatteryBuddy</Title>
            <Caption style={{ marginTop: space.xs }}>
              {signingUp ? 'Create an account to get started' : 'Sign in to your batteries'}
            </Caption>
          </View>

          <Card>
            <Heading>{signingUp ? 'Create account' : 'Sign in'}</Heading>
            <TextInput
              style={field}
              placeholder="you@example.com"
              placeholderTextColor={t.textDim}
              value={email}
              onChangeText={setEmail}
              autoCapitalize="none"
              autoCorrect={false}
              autoComplete="email"
              keyboardType="email-address"
              editable={!busy}
            />
            <TextInput
              style={field}
              placeholder={signingUp ? 'Choose a password' : 'Password'}
              placeholderTextColor={t.textDim}
              value={pw}
              onChangeText={setPw}
              autoCapitalize="none"
              autoCorrect={false}
              secureTextEntry
              autoComplete={signingUp ? 'new-password' : 'current-password'}
              editable={!busy}
              onSubmitEditing={() => void submit()}
              returnKeyType="go"
            />
            <Caption style={{ marginTop: space.xs }}>
              {signingUp
                ? 'At least 6 characters. Your batteries, cranks and history are saved to this account and come '
                  + 'back on any device you sign in from.'
                : 'Same email and password you signed up with.'}
            </Caption>
            <View style={{ marginTop: space.md }}>
              <Button
                label={signingUp ? 'Create account' : 'Sign in'}
                loading={busy}
                onPress={() => void submit()}
              />
            </View>
          </Card>

          <View style={{ marginTop: space.md }}>
            <Button
              label={signingUp ? 'I already have an account' : 'Create an account'}
              variant="ghost"
              onPress={() => { setMode(signingUp ? 'signin' : 'signup'); setPw(''); }}
            />
          </View>

          <View style={{ alignItems: 'center', marginTop: space.xl, gap: 4 }}>
            <Caption>Built by</Caption>
            <Wordmark size={17} />
          </View>
        </ScrollView>
      </KeyboardAvoidingView>
    </Screen>
  );
}
