/**
 * Settings › Permissions (E41): everything the app can use, its state, and one button each to turn it on.
 *
 * Chris, 2026-11-12: "I want to be able to just go into settings and then enable everything that the mobile app could
 * use to be using it at its fullest potential." Every button goes through lib/permissions enablePermission - the
 * system prompt when iOS has not asked, Settings when it has - because iOS shows a permission's row in Settings only
 * once the app has asked for it, and a button that only opened Settings led to a page with nothing to switch on.
 *
 * ⚠️ ONLY WHAT THE APP CAN READ IS SHOWN AS ON OR OFF. Background App Refresh has no reader in this binary (nothing
 * installed calls backgroundRefreshStatus, and adding one is a native change), so it is described, not given a status.
 */
import React, { useCallback, useState } from 'react';
import { Pressable, Text, View } from 'react-native';
import { useFocusEffect } from 'expo-router';

import {
  PERMISSION_INFO, PERMISSION_ORDER, accessLabel, enableAll, enableAllSummary, enablePermission, openAppSettings,
  readAllPermissions, type Access, type PermissionKey, type PermissionSnapshot,
} from '../lib/permissions';
import { useOnResume } from '../lib/clock';
import { Body, Button, Caption, Card, Chevron, Divider, KeyValue, MAX_FONT_SCALE } from './components';
import { Glyph } from './icons';
import { MEASURE } from './layout';
import { space, type as T, useTheme } from './theme';

/**
 * True when every permission the app's features need is fully on: Bluetooth (the monitor), Location "Always" with
 * Precise Location not off (drive routes) and the camera (the battery label). Notifications are left out: the app sends
 * none yet (see permissionNote), so nothing waits on them. Only then may Settings collapse the card (spec A.8.8).
 */
export function permissionsAllOn(snap: PermissionSnapshot | null): boolean {
  if (!snap) return false;
  return snap.bluetooth === 'granted' && snap.camera === 'granted' && snap.location === 'always' && snap.precise !== false;
}

/**
 * The collapsed row's words: only ever said when permissionsAllOn. ⚠️ "ALLOWED", NOT "ON" (spec A.8.8 item 1 said
 * "on"): lib/permissions bleAccess reads a phone with its Bluetooth radio switched off as 'granted' (the permission is
 * allowed; the radio is the connect screen's business), so "Bluetooth ... are on" would be a claim the snapshot cannot
 * make. "Allowed" is the full card's own word for that state (accessLabel).
 */
export const PERMISSIONS_ON_TEXT = 'Bluetooth, Location and Camera are allowed';

/** The button under one permission, or none when there is nothing left the app can do for it. */
export function permissionAction(key: PermissionKey, a: Access, precise: boolean | null): string | null {
  switch (a) {
    case 'undetermined':
      return key === 'bluetooth' ? 'Allow Bluetooth' : `Allow ${PERMISSION_INFO[key].title.toLowerCase()}`;
    case 'while-using': return 'Allow "Always"';
    case 'always': return precise === false ? 'Open Settings' : null;
    case 'granted': return null;
    case 'unavailable': return key === 'location' ? 'Open Settings' : null;
    default: return 'Open Settings';
  }
}

/** The line under a permission's purpose that says what its state means here, if anything. */
function permissionNote(key: PermissionKey, a: Access, precise: boolean | null): string | null {
  if (key === 'location') {
    if ((a === 'always' || a === 'while-using') && precise === false) {
      return 'Precise Location is off, so every fix is too coarse to draw and no route is recorded. Switch it on in Settings › BatteryBuddy › Location.';
    }
    if (a === 'while-using') return 'With "While Using" the route stops whenever the phone is locked. The drive itself is always recorded by the monitor.';
    if (a === 'unavailable') return 'Location Services is off for the whole phone: Settings › Privacy & Security › Location Services.';
    return null;
  }
  if (key === 'notifications') {
    // ⚠️ THE APP SENDS NONE YET (OPEN_WORK "Push / local notifications are NOT implemented"). Saying what allowing
    // them does today is the honest version of this row.
    return 'BatteryBuddy does not send notifications yet - alerts show in the app. Allowing them now lets them reach you once it does.';
  }
  if (key === 'bluetooth' && a === 'unavailable') return 'This phone has no Bluetooth the app can use.';
  return null;
}

/**
 * `collapsible` (Settings): when every needed permission is on, the card is one row, "Bluetooth, Location and Camera are
 * allowed" (PERMISSIONS_ON_TEXT), with Review (settings-permissions-toggle) opening the full card. ⚠️ ONLY THEN:
 * anything that needs attention - not asked, refused, "While Using", Precise Location off, or not read yet - shows the
 * whole card open, as before.
 */
export function PermissionsCard({ collapsible = false }: { collapsible?: boolean } = {}) {
  const t = useTheme();
  const [snap, setSnap] = useState<PermissionSnapshot | null>(null);
  const [busy, setBusy] = useState<PermissionKey | 'all' | null>(null);
  const [line, setLine] = useState<string | null>(null);
  const [reviewing, setReviewing] = useState(false);

  // Re-read on focus and on return to the foreground: the person comes back here from a prompt or from iOS Settings.
  const refresh = useCallback(() => { void readAllPermissions().then(setSnap).catch(() => {}); }, []);
  useFocusEffect(refresh);
  useOnResume(refresh);

  const enableOne = async (key: PermissionKey) => {
    setBusy(key);
    setLine(null);
    try { await enablePermission(key); } catch { /* the read below says where it stands */ } finally {
      setBusy(null);
      refresh();
    }
  };
  const turnOnEverything = async () => {
    setBusy('all');
    try { setLine(enableAllSummary(await enableAll())); } catch { /* read below */ } finally {
      setBusy(null);
      refresh();
    }
  };

  // Coloured TEXT takes the *Text tokens (spec A.4.2): the good / watch fills are 2.3-2.5:1 on a light surface.
  const colorOf = (a: Access, precise: boolean | null) =>
    (a === 'always' || a === 'granted') && precise !== false ? t.goodText
      : a === 'unavailable' ? undefined
        : t.watchText;

  const collapsed = collapsible && permissionsAllOn(snap);
  const summaryRow = collapsed ? (
    <Pressable
      testID="settings-permissions-toggle"
      accessibilityRole="button"
      accessibilityState={{ expanded: reviewing }}
      accessibilityLabel={`${PERMISSIONS_ON_TEXT}. ${reviewing ? 'Hide' : 'Review'}`}
      onPress={() => setReviewing((v) => !v)}
      style={({ pressed }) => ({ minHeight: 44, flexDirection: 'row', alignItems: 'center', gap: space.sm, opacity: pressed ? 0.7 : 1 })}
    >
      <Glyph name="check" color={t.goodText} />
      <Text maxFontSizeMultiplier={MAX_FONT_SCALE} style={[T.subhead, { color: t.text, flex: 1, maxWidth: MEASURE }]}>{PERMISSIONS_ON_TEXT}</Text>
      <Text maxFontSizeMultiplier={MAX_FONT_SCALE} style={[T.label, { color: t.link, fontSize: 15 }]}>{reviewing ? 'Hide' : 'Review'}</Text>
      <Chevron open={reviewing} color={t.link} size={11} />
    </Pressable>
  ) : null;
  if (collapsed && !reviewing) return <Card testID="permissions-card-collapsed">{summaryRow}</Card>;

  return (
    <Card testID="permissions-card">
      {summaryRow ? <View style={{ marginBottom: space.sm }}>{summaryRow}</View> : null}
      <Button testID="permissions-enable-all" label="Turn on everything" loading={busy === 'all'} disabled={busy != null && busy !== 'all'}
        onPress={() => { void turnOnEverything(); }} />
      {line ? <Caption testID="permissions-enable-all-result" style={{ marginTop: space.sm, maxWidth: MEASURE }}>{line}</Caption> : null}
      <Caption style={{ marginTop: space.sm, maxWidth: MEASURE }}>
        Asks for each one iOS has not asked about yet, one at a time, and opens Settings once for any that were switched off.
      </Caption>
      {PERMISSION_ORDER.map((key) => {
        const a: Access | null = snap ? snap[key] : null;
        const precise = key === 'location' ? (snap?.precise ?? null) : null;
        const action = a ? permissionAction(key, a, precise) : null;
        const note = a ? permissionNote(key, a, precise) : null;
        return (
          <View key={key} testID={`permission-${key}`}>
            <Divider />
            <KeyValue k={PERMISSION_INFO[key].title} v={a ? accessLabel(key, a) : '—'} color={a ? colorOf(a, precise) : undefined} />
            <Caption style={{ maxWidth: MEASURE }}>{PERMISSION_INFO[key].purpose}</Caption>
            {note ? <Caption style={{ marginTop: 4, maxWidth: MEASURE }}>{note}</Caption> : null}
            {action ? (
              <Button testID={`permission-${key}-enable`} label={action} variant="secondary" style={{ marginTop: space.sm }}
                loading={busy === key} disabled={busy != null && busy !== key}
                onPress={() => { void enableOne(key); }} />
            ) : null}
          </View>
        );
      })}
      <Divider />
      <Body style={{ fontWeight: '600', marginTop: space.xs }}>Only in iOS Settings</Body>
      <Caption style={{ marginTop: 4, maxWidth: MEASURE }}>
        Background App Refresh: leave it on for BatteryBuddy. With it off, iOS does not wake the app when the car leaves
        where it was parked, so a drive begun with the app closed gets no route. The app cannot read this switch, so it
        is not shown as on or off here.
      </Caption>
      <Caption style={{ marginTop: 4, maxWidth: MEASURE }}>
        Location "Always" with Precise Location on: both are needed for a route to record with the phone in a pocket.
      </Caption>
      <Button testID="permissions-open-settings" label="Open iOS Settings" variant="ghost" style={{ marginTop: space.md }}
        onPress={() => { void openAppSettings(); }} />
    </Card>
  );
}
