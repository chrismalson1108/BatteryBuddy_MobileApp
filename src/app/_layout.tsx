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
import { LayoutRoot } from '../ui/layout';

// Before any screen renders, so the first crash is caught too.
installCrashCapture();

/**
 * ⚠️ A SCREEN THAT THROWS WHILE RENDERING USED TO TAKE THE WHOLE APP DOWN
 * WITH NO RECORD. expo-router renders this instead and the error goes to
 * Settings -> Problems & events. Plain React Native only: the theme and the
 * shared components are exactly what might have thrown.
 */
export function ErrorBoundary({ error, retry }: ErrorBoundaryProps) {
  useEffect(() => {
    logError(error, { category: 'app', severity: 'error', code: 'screen.crashed',
      message: 'A screen crashed while drawing' });
  }, [error]);
  return (
    <View style={{ flex: 1, alignItems: 'center', justifyContent: 'center', padding: 24, backgroundColor: '#111' }}>
      <Text style={{ color: '#fff', fontSize: 18, fontWeight: '600', marginBottom: 8 }}>Something went wrong</Text>
      <Text style={{ color: '#bbb', textAlign: 'center', marginBottom: 20 }}>
        This screen hit an error. It has been recorded under Settings, Problems &amp; events.
      </Text>
      <Text style={{ color: '#888', textAlign: 'center', marginBottom: 20 }} numberOfLines={4}>{error.message}</Text>
      <Pressable onPress={retry} accessibilityRole="button"
        style={{ paddingVertical: 12, paddingHorizontal: 24, borderRadius: 10, backgroundColor: '#60BD78' }}>
        <Text style={{ color: '#000', fontWeight: '600' }}>Try again</Text>
      </Pressable>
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
        <Stack.Screen name="crank/[id]" options={{ title: 'Crank event' }} />
        <Stack.Screen name="connect" options={{ title: 'Add a monitor', presentation: 'modal' }} />
        <Stack.Screen name="commission" options={{ title: 'Set up battery', presentation: 'modal' }} />
        <Stack.Screen name="scan" options={{ title: 'Scan battery label', presentation: 'modal' }} />
        <Stack.Screen name="account" options={{ title: 'Account' }} />
        <Stack.Screen name="diagnostics" options={{ title: 'Live diagnostics' }} />
        {/* Hidden: reached only through the seven-tap unlock in Settings > About. */}
        <Stack.Screen name="developer" options={{ title: '⚠️ Developer Mode — Bench Only' }} />
        <Stack.Screen name="history/[id]" options={{ title: 'History' }} />
        <Stack.Screen name="rests/[id]" options={{ title: 'Resting voltage' }} />
        <Stack.Screen name="rest/[id]" options={{ title: 'Rest' }} />
        <Stack.Screen name="problems" options={{ title: 'Problems & events', headerBackTitle: 'Settings' }} />
      </Stack>
    </LayoutRoot></SafeAreaProvider>
  );
}
