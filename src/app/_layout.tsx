import React, { useEffect } from 'react';
import { Stack } from 'expo-router';
import { StatusBar } from 'expo-status-bar';
import { SafeAreaProvider } from 'react-native-safe-area-context';
import { useColorScheme } from 'react-native';

import { useApp } from '../state/store';
import { darkTheme, lightTheme } from '../ui/theme';

export default function RootLayout() {
  const scheme = useColorScheme();
  const t = scheme === 'dark' ? darkTheme : lightTheme;
  const init = useApp((s) => s.init);

  useEffect(() => { void init(); }, [init]);

  return (
    <SafeAreaProvider>
      <StatusBar style={scheme === 'dark' ? 'light' : 'dark'} />
      <Stack
        screenOptions={{
          headerStyle: { backgroundColor: t.surface },
          headerTintColor: t.text,
          headerTitleStyle: { fontWeight: '700' },
          contentStyle: { backgroundColor: t.bg },
        }}
      >
        <Stack.Screen name="index" options={{ title: 'My vehicles' }} />
        <Stack.Screen name="vehicle/[id]" options={{ title: '' }} />
        <Stack.Screen name="crank/[id]" options={{ title: 'Crank event' }} />
        <Stack.Screen name="connect" options={{ title: 'Add a monitor', presentation: 'modal' }} />
        <Stack.Screen name="commission" options={{ title: 'Set up battery', presentation: 'modal' }} />
        <Stack.Screen name="scan" options={{ title: 'Scan battery label', presentation: 'modal' }} />
        <Stack.Screen name="alerts" options={{ title: 'Alerts' }} />
        <Stack.Screen name="settings" options={{ title: 'Settings' }} />
        <Stack.Screen name="diagnostics" options={{ title: 'Live diagnostics' }} />
        <Stack.Screen name="history/[id]" options={{ title: 'History' }} />
      </Stack>
    </SafeAreaProvider>
  );
}
