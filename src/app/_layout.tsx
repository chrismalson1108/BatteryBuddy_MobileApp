import React, { useEffect, useState } from 'react';
import { Stack } from 'expo-router';
import { StatusBar } from 'expo-status-bar';
import { SafeAreaProvider } from 'react-native-safe-area-context';
import { ActivityIndicator, Pressable, Text, useColorScheme, View } from 'react-native';

import type { ErrorBoundaryProps } from 'expo-router';
import { useApp } from '../state/store';
import { forgetRoutes } from '../lib/tripTracker';
import { forgetLinkTarget, resumeLinkTargets } from '../state/linkKeeper';
import { useAskOnceThereIsAReason } from '../lib/useAskOnceThereIsAReason';
import { installCrashCapture } from '../lib/crashCapture';
import { logError } from '../lib/eventLog';
import { isCloudConfigured, supabase } from '../lib/supabase';
import LoginScreen from '../ui/LoginScreen';
import { darkTheme, lightTheme } from '../ui/theme';
import { LayoutRoot, MEASURE } from '../ui/layout';

// Before any screen renders, so the first crash is caught too.
installCrashCapture();

/**
 * ⚠️ A SCREEN THAT THROWS WHILE RENDERING USED TO TAKE THE WHOLE APP DOWN
 * WITH NO RECORD. expo-router renders this instead and the error goes to
 * Settings -> Problems & events. Plain React Native only: the shared
 * components and useTheme are exactly what might have thrown, so it reads the
 * two theme OBJECTS directly (plain data, already loaded by this file) through
 * the system colour scheme. E46 (spec A.9 row 56): it follows the theme rather
 * than a hard-coded #111, and the raw message waits behind "Details".
 */
export function ErrorBoundary({ error, retry }: ErrorBoundaryProps) {
  useEffect(() => {
    logError(error, { category: 'app', severity: 'error', code: 'screen.crashed',
      message: 'A screen crashed while drawing' });
  }, [error]);
  const scheme = useColorScheme();
  const [details, setDetails] = useState(false);
  const c = scheme === 'dark' ? darkTheme : lightTheme;
  return (
    <View testID="crash-screen" style={{ flex: 1, alignItems: 'center', justifyContent: 'center', padding: 24, backgroundColor: c.bg }}>
      <View style={{ width: '100%', maxWidth: MEASURE, alignItems: 'center' }}>
        <Text maxFontSizeMultiplier={2} style={{ color: c.text, fontSize: 20, lineHeight: 26, fontWeight: '700', marginBottom: 8, textAlign: 'center' }}>
          Something went wrong
        </Text>
        <Text maxFontSizeMultiplier={2} style={{ color: c.textDim, fontSize: 16, lineHeight: 22, textAlign: 'center', marginBottom: 20 }}>
          This screen hit an error. Your data is safe, and the error is saved in Settings › Advanced › Problems &amp; events.
        </Text>
        <Pressable onPress={retry} accessibilityRole="button" testID="crash-retry"
          style={{ minHeight: 44, justifyContent: 'center', paddingVertical: 12, paddingHorizontal: 24, borderRadius: 12, backgroundColor: c.accent }}>
          <Text maxFontSizeMultiplier={2} style={{ color: c.onAccent, fontSize: 16, lineHeight: 22, fontWeight: '600' }}>Try again</Text>
        </Pressable>
        <Pressable onPress={() => setDetails((v) => !v)} accessibilityRole="button" accessibilityState={{ expanded: details }}
          testID="crash-details-toggle" style={{ minHeight: 44, justifyContent: 'center', marginTop: 8, paddingHorizontal: 12 }}>
          <Text maxFontSizeMultiplier={2} style={{ color: c.link, fontSize: 15, lineHeight: 20, fontWeight: '600' }}>
            {details ? 'Hide details' : 'Details'}
          </Text>
        </Pressable>
        {details ? (
          <Text testID="crash-message" selectable maxFontSizeMultiplier={2} numberOfLines={8}
            style={{ color: c.textDim, fontSize: 13, lineHeight: 18, textAlign: 'center' }}>
            {error.message}
          </Text>
        ) : null}
      </View>
    </View>
  );
}

export default function RootLayout() {
  const scheme = useColorScheme();
  const t = scheme === 'dark' ? darkTheme : lightTheme;
  const init = useApp((s) => s.init);

  // null = still asking. Rendering the app during this window and pulling it
  // away a moment later is worse than a spinner.
  const [authed, setAuthed] = useState<boolean | null>(null);

  useEffect(() => { void init(); }, [init]);

  useEffect(() => {
    const sb = supabase();
    // ⚠️ FAIL OPEN WHEN THERE IS NO CLOUD TO SIGN IN TO. A build without
    // Supabase credentials has no account system at all, and gating on one
    // would be an unopenable app rather than a secure one.
    if (!sb || !isCloudConfigured()) { setAuthed(true); return; }
    let alive = true;
    // ⚠️ EVERY BRANCH OUT OF HERE MUST SET THE FLAG, OR THE APP IS A SPINNER.
    // `authed` starts null and the tree renders a spinner until it is not — so
    // a promise that rejects, or one that never settles, is not a failed sign-in
    // check, it is an app that never opens and cannot be signed out of. A
    // rejection lands on the login screen rather than the app: being asked to
    // sign in again is recoverable, being let in on an unknown session is not.
    void sb.auth
      .getSession()
      .then(({ data }) => { if (alive) setAuthed(!!data.session); })
      .catch(() => { if (alive) setAuthed(false); });
    // Reading the stored session is local and should be instant. If it has not
    // answered in five seconds something is wrong with the storage layer, and a
    // login screen is a better answer than a spinner with no way out.
    const watchdog = setTimeout(() => {
      if (alive) setAuthed((cur) => (cur === null ? false : cur));
    }, 5000);
    // Covers sign-in, sign-up, sign-out and token refresh in one place, so no
    // screen has to navigate after authenticating - the tree simply swaps.
    //
    // ⚠️ AN EXPLICIT SIGNED_OUT ALSO LETS GO OF THE MONITOR. Swapping the tree
    // to the login screen unmounts the navigator and nothing else: the BLE
    // transport, its 2 Hz telemetry handler, the autosync interval and
    // background location kept running behind it (W2-060). The account screen
    // tears down before signing out; this covers a sign-out it did not start,
    // such as a refresh token the server rejected. Only SIGNED_OUT - an
    // offline refresh failure does not emit it, and must not disconnect.
    const { data: sub } = sb.auth.onAuthStateChange((event, session) => {
      // E43 (review T1): the background link is paused FIRST, so no other car's request can complete in the gap
      // and stay linked behind the login screen; then the disconnect; then forget the parked-spot geofences: this
      // account's cars must not keep relaunching the app to record drives for whoever signs in next.
      if (event === 'SIGNED_OUT') {
        void forgetLinkTarget().catch(() => {}).then(() => useApp.getState().disconnectByUser())
          .catch(() => {}).then(() => forgetRoutes()).catch(() => {});
      }
      // E43: signed in (again): the account's cars are waited for in the background again.
      if (session) resumeLinkTargets();
      setAuthed(!!session);
    });
    return () => { alive = false; clearTimeout(watchdog); sub.subscription.unsubscribe(); };
  }, []);

  // E41: Bluetooth and location are asked for once there is a vehicle with a monitor - not on a brand-new install,
  // and not behind the login screen.
  useAskOnceThereIsAReason(authed === true);

  if (authed === null) {
    return (
      <SafeAreaProvider><LayoutRoot>
        <StatusBar style={scheme === 'dark' ? 'light' : 'dark'} />
        <View style={{ flex: 1, alignItems: 'center', justifyContent: 'center', backgroundColor: t.bg }}>
          <ActivityIndicator color={t.textDim} />
        </View>
      </LayoutRoot></SafeAreaProvider>
    );
  }

  // ⚠️ NO NAVIGATOR EXISTS WHILE SIGNED OUT. That is the enforcement: a deep
  // link cannot race a redirect into a stack that has not been rendered.
  if (!authed) {
    return (
      <SafeAreaProvider><LayoutRoot>
        <StatusBar style={scheme === 'dark' ? 'light' : 'dark'} />
        <LoginScreen />
      </LayoutRoot></SafeAreaProvider>
    );
  }

  return (
    <SafeAreaProvider><LayoutRoot>
      <StatusBar style={scheme === 'dark' ? 'light' : 'dark'} />
      <Stack
        screenOptions={{
          headerStyle: { backgroundColor: t.surface },
          headerTintColor: t.text,
          headerTitleStyle: { fontWeight: '700' },
          contentStyle: { backgroundColor: t.bg },
        }}
      >
        {/* ⚠️ THE TAB GROUP OWNS ITS OWN HEADERS, SO THE STACK MUST NOT DRAW
            ONE TOO. Leaving headerShown on here stacks the tab navigator's
            header under the stack's, which reads as a doubled title bar. */}
        {/* ⚠️ B5.4 (Simulator check): every screen pushed from a tab had a back button reading "(tabs)" - the
            group's route name, lent as the "previous screen's title" because the group has no title of its own.
            The group's title is never shown anywhere else (its header is hidden), so it is only the back label of
            the screens pushed from a tab; a screen pushed from a pushed screen still names that one (a crank opened
            from the vehicle screen goes back to the vehicle's name). */}
        <Stack.Screen name="(tabs)" options={{ headerShown: false, title: 'Back' }} />
        <Stack.Screen name="vehicle/[id]" options={{ title: '' }} />
        <Stack.Screen name="crank/[id]" options={{ title: 'Engine start' }} />
        <Stack.Screen name="connect" options={{ title: 'Add a monitor', presentation: 'modal' }} />
        <Stack.Screen name="commission" options={{ title: 'Set up battery', presentation: 'modal' }} />
        <Stack.Screen name="scan" options={{ title: 'Scan battery label', presentation: 'modal' }} />
        <Stack.Screen name="account" options={{ title: 'Account' }} />
        <Stack.Screen name="diagnostics" options={{ title: 'Live diagnostics' }} />
        {/* Hidden: reached only through the seven-tap unlock in Settings > About. */}
        <Stack.Screen name="developer" options={{ title: '⚠️ Developer Mode — Bench Only' }} />
        {/* E46 A.9 row 3a: shown before the screen's own setOptions runs, so it says what the screen is. */}
        <Stack.Screen name="history/[id]" options={{ title: 'Engine starts' }} />
        <Stack.Screen name="rests/[id]" options={{ title: 'Resting voltage' }} />
        <Stack.Screen name="rest/[id]" options={{ title: 'Rest' }} />
        <Stack.Screen name="problems" options={{ title: 'Problems & events', headerBackTitle: 'Settings' }} />
      </Stack>
    </LayoutRoot></SafeAreaProvider>
  );
}
