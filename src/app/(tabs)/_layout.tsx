/**
 * The three hubs.
 *
 * ⚠️ THE GROUP PARENTHESES KEEP THE URLS UNCHANGED, WHICH IS WHY NOTHING ELSE
 * HAD TO MOVE. expo-router strips a (group) segment from the path, so these
 * screens are still "/", "/alerts" and "/settings" — every existing
 * router.push('/settings') and <Link href="/alerts"> keeps working, and the
 * deep-link surface is identical to before the tab bar existed.
 *
 * Four tabs. Drives (E46: renamed from "Trips", one word per concept; the URL
 * stays /trips) is a place you dwell - a history you scroll and drill into -
 * rather than an action, which is the line the comment below draws.
 *
 * E46 (spec A.2.1): the bar stays at every size. From 600 pt the labels sit
 * beside the icons and the items are GROUPED in the middle (paddingHorizontal
 * L.tabBar.sidePad), not spread 258 pt apart on a 13" iPad.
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
import { useSafeAreaInsets } from 'react-native-safe-area-context';

import { useApp } from '../../state/store';
import { useAlertCounts, useOpenAlerts } from '../../state/alertSelectors';
import { attentionCounts } from '../../ui/alertDisplay';
import { useNowS } from '../../ui/clock';
import { FleetAddButton } from '../../ui/fleet/FleetAddButton';
import { BellIcon, CarIcon, RouteIcon, SlidersIcon } from '../../ui/icons';
import { useLayout } from '../../ui/layout';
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
  // E46 A.8.7: the badge is attentionCounts' warn + critical rows of vehicles in the fleet (over the store's open alerts,
  // one per vehicle and kind), never info. Its colours are the token pairs that pass contrast: onDanger on dangerFill
  // when any is critical, else onWatch on watch (it was white on amber, 2.49:1).
  const openAlerts = useOpenAlerts();
  const fleet = useApp((s) => s.fleet);
  const nowS = useNowS();
  const L = useLayout();
  const insets = useSafeAreaInsets();
  const badge = counts.attention > 0 ? attentionCounts(openAlerts, fleet, nowS) : null;
  const open = badge?.badge ?? 0;
  const critical = !!badge?.anyCritical;
  // Grouped from 600 pt; never inside a landscape safe area (the bar's own padding, which tabBarStyle replaces).
  const sidePad = Math.max(L.tabBar.sidePad, insets.left, insets.right);

  return (
    <Tabs
      screenOptions={{
        headerStyle: { backgroundColor: t.surface },
        headerTintColor: t.text,
        headerTitleStyle: { fontWeight: '700' },
        // iOS navigation titles do not grow with Dynamic Type; at accessibility sizes "My vehicles" was clipped to "My
        // vehicl" over the cards (seen on a 390-pt simulator, AX3XL). The content below scales; the tab labels already opt out.
        headerTitleAllowFontScaling: false,
        tabBarStyle: { backgroundColor: t.surface, borderTopColor: t.border, paddingHorizontal: sidePad },
        tabBarLabelPosition: L.tabBar.labelPosition,
        // The brand green as TEXT (goodText), which passes 4.5:1; the fill green does not.
        tabBarActiveTintColor: t.goodText,
        tabBarInactiveTintColor: t.textDim,
        tabBarLabelStyle: { fontSize: L.tabBar.labelSize, fontWeight: '600' },
        sceneStyle: { backgroundColor: t.bg },
      }}
    >
      <Tabs.Screen
        name="index"
        options={{
          title: 'My vehicles',
          tabBarLabel: 'Vehicles',
          headerRight: () => <FleetAddButton color={t.text} />,
          tabBarIcon: ({ color, focused }) => <CarIcon color={color} active={focused} />,
        }}
      />
      <Tabs.Screen
        name="trips"
        options={{
          title: 'Drives',
          tabBarLabel: 'Drives',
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
          tabBarBadgeStyle: critical
            ? { backgroundColor: t.dangerFill, color: t.onDanger, fontSize: 11 }
            : { backgroundColor: t.watch, color: t.onWatch, fontSize: 11 },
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
