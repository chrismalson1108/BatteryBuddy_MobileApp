/**
 * The three hubs.
 *
 * ⚠️ THE GROUP PARENTHESES KEEP THE URLS UNCHANGED, WHICH IS WHY NOTHING ELSE
 * HAD TO MOVE. expo-router strips a (group) segment from the path, so these
 * screens are still "/", "/alerts" and "/settings" — every existing
 * router.push('/settings') and <Link href="/alerts"> keeps working, and the
 * deep-link surface is identical to before the tab bar existed.
 *
 * Four tabs. Trips is a place you dwell - a history you scroll and drill into -
 * rather than an action, which is the line the comment below draws.
 *
 * Three tabs, not five. Vehicles is the fleet, Alerts is the only thing that
 * ever needs attention without being asked for, and Settings holds the account.
 * Scanning, connecting and commissioning are ACTIONS reached from a vehicle,
 * not places you dwell — they stay modals on the root stack. A tab that opens a
 * camera is a button wearing a destination's clothes.
 */

import React from 'react';
import { Tabs } from 'expo-router';
import { useColorScheme } from 'react-native';

import { useAlertCounts } from '../../state/alertSelectors';
import { BellIcon, CarIcon, RouteIcon, SlidersIcon } from '../../ui/icons';
import { darkTheme, lightTheme } from '../../ui/theme';

export default function TabsLayout() {
  const scheme = useColorScheme();
  const t = scheme === 'dark' ? darkTheme : lightTheme;
  // ⚠️ UNRESOLVED ONLY. A badge that counts every alert ever raised is a number
  // that only goes up, which people learn to ignore — the point of the badge is
  // that clearing it is achievable.
  // ⚠️ E46: AND ONLY WHAT NEEDS ATTENTION ON A VEHICLE STILL IN THE FLEET (state/alertSelectors): warn and
  // critical, one per vehicle and kind. An archived vehicle's alert is never judged again, so it held the badge up
  // for good; an info row is not something to clear.
  const counts = useAlertCounts();
  const open = counts.attention;
  const critical = counts.critical > 0;

  return (
    <Tabs
      screenOptions={{
        headerStyle: { backgroundColor: t.surface },
        headerTintColor: t.text,
        headerTitleStyle: { fontWeight: '700' },
        tabBarStyle: { backgroundColor: t.surface, borderTopColor: t.border },
        tabBarActiveTintColor: t.accent,
        tabBarInactiveTintColor: t.textDim,
        tabBarLabelStyle: { fontSize: 11, fontWeight: '600' },
        sceneStyle: { backgroundColor: t.bg },
      }}
    >
      <Tabs.Screen
        name="index"
        options={{
          title: 'My vehicles',
          tabBarLabel: 'Vehicles',
          tabBarIcon: ({ color, focused }) => <CarIcon color={color} active={focused} />,
        }}
      />
      <Tabs.Screen
        name="trips"
        options={{
          title: 'Trips',
          tabBarLabel: 'Trips',
          tabBarIcon: ({ color, focused }) => <RouteIcon color={color} active={focused} />,
        }}
      />
      <Tabs.Screen
        name="alerts"
        options={{
          title: 'Alerts',
          tabBarLabel: 'Alerts',
          tabBarIcon: ({ color, focused }) => <BellIcon color={color} active={focused} />,
          tabBarBadge: open || undefined,
          // A critical alert is not the same colour of problem as a warning, and
          // the badge is the only part of it visible from another tab.
          tabBarBadgeStyle: { backgroundColor: critical ? t.bad : t.watch, color: '#fff', fontSize: 11 },
        }}
      />
      <Tabs.Screen
        name="settings"
        options={{
          title: 'Settings',
          tabBarLabel: 'Settings',
          tabBarIcon: ({ color, focused }) => <SlidersIcon color={color} active={focused} />,
        }}
      />
    </Tabs>
  );
}
