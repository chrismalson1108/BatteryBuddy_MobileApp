/**
 * Battery and monitor (E46 spec A.8.2; E32, Chris 2026-11-10: "the battery and monitor part not as a drop down and there
 * all the time"). Always open, below the closed rows; Manage this vehicle stays the last drop-down.
 *
 * ⚠️ DISCONNECT LIVES HERE, AND ASKS FIRST. The old connection banner disconnected on a tap of "Live"; now the only way
 * to end the link from this screen is this named button, behind a destructive confirmation (spec A.10 "No accidental
 * disconnect").
 *
 * The Monitor ID and the baseline resistance moved to Technical details > For testers. No clock is read here: the age
 * is worked out from `nowS`.
 */
import React from 'react';
import { Alert, Pressable, View } from 'react-native';

import { CHEMISTRY_LABEL, Chemistry } from '../../device/contract';
import { Body, Button, Caption, Card, KeyValue, Pill, Row, SectionHeader } from '../components';
import { space, type Theme } from '../theme';

export interface BatteryRowFields {
  chemistry: number | null; rated_cca: number | null; rated_ah: number | null; group_size: string | null;
  brand: string | null; installed_at: number | null;
}

export const DISCONNECT_TITLE = 'Disconnect from the monitor?';
export const DISCONNECT_BODY = "Live readings stop, and this device won't reconnect by itself until you tap Connect.";

/** "Nov 16, 2026": the day, always with its year. */
const installedDay = (s: number) => new Date(s * 1000).toLocaleDateString([], { month: 'short', day: 'numeric', year: 'numeric' });

export function BatteryAndMonitor({
  t, battery, firmware, updateVersion, isLive, nowS, onEdit, onFirmware, onDisconnect, atColumnTop = false,
}: {
  t: Theme;
  /** It heads the right column of `vehicle-columns` (L.twoColumn): the header's top margin is dropped, so the column
   *  starts level with Last start instead of one `space.lg` below it. */
  atColumnTop?: boolean;
  battery: BatteryRowFields | null;
  /** The board's firmware version (the device row), or null. */
  firmware: string | null;
  /** A newer firmware version for this board's channel, when one is available. */
  updateVersion: string | null;
  isLive: boolean;
  nowS: number;
  onEdit: () => void;
  onFirmware: () => void;
  /** Called only after the destructive button of the confirmation. */
  onDisconnect: () => void;
}) {
  const confirmDisconnect = () => {
    Alert.alert(DISCONNECT_TITLE, DISCONNECT_BODY, [
      { text: 'Cancel', style: 'cancel' },
      { text: 'Disconnect', style: 'destructive', onPress: onDisconnect },
    ]);
  };
  // ⚠️ THE FIRMWARE ROW IS ALWAYS TAPPABLE, AND CARRIES THE DEVICE (the screen passes onFirmware with its id): it was
  // reachable only through the Update pill, and a bare push fell back to the oldest board ever paired.
  const firmwareRow = firmware ? (
    <Pressable onPress={onFirmware} accessibilityRole="button"
      accessibilityLabel={`Monitor firmware v${firmware}, tap to check for updates`}>
      <KeyValue k="Monitor firmware" v={`v${firmware}  ›`} />
    </Pressable>
  ) : null;
  // Only 'available' says anything: a permanent "firmware OK" line is noise. The update screen reports a failed check.
  const update = updateVersion ? (
    <Pressable onPress={onFirmware} accessibilityRole="button">
      <Row style={{ marginTop: space.sm, alignItems: 'center', gap: space.xs }}>
        <Pill label="Update" color={t.accent} />
        <Caption>v{updateVersion} is available</Caption>
      </Row>
    </Pressable>
  ) : null;
  return (
    <View testID="vehicle-battery">
      <View style={{ marginTop: atColumnTop ? -space.lg : 0 }}>
        <SectionHeader title="Battery and monitor" action={(
          // A 44-pt link button (spec A.8.2): a link Button has no horizontal padding, so "Edit" alone was 28 pt wide.
          <Button label="Edit" variant="link" fullWidth={false} onPress={onEdit} accessibilityLabel="Edit the battery"
            style={{ minWidth: 44, justifyContent: 'flex-end' }} />
        )} />
      </View>
      <Card>
        {battery ? (
          <>
            <KeyValue k="Type" v={CHEMISTRY_LABEL[(battery.chemistry ?? 0) as Chemistry]} />
            {/* The spec's row order (A.8.2): Type, Rated cold cranking amps, Capacity, Brand, Group size. The rating in
                amps ("550 A"): the row's label already says cold cranking amps, and "CCA" is not a Glance word (A.2.3). */}
            <KeyValue k="Rated cold cranking amps" v={battery.rated_cca ? `${battery.rated_cca} A` : '—'} />
            <KeyValue k="Capacity" v={battery.rated_ah ? `${battery.rated_ah} Ah` : '—'} />
            {battery.brand ? <KeyValue k="Brand" v={battery.brand} /> : null}
            {battery.group_size ? <KeyValue k="Group size" v={battery.group_size} /> : null}
            <KeyValue k="Installed" v={battery.installed_at ? installedDay(battery.installed_at) : '—'} />
            {battery.installed_at ? (
              <KeyValue k="Age" v={`${((nowS - battery.installed_at) / (365.25 * 86400)).toFixed(1)} years`} />
            ) : null}
            {firmwareRow}
            {update}
          </>
        ) : (
          <>
            <Body dim>No battery configured for this vehicle.</Body>
            {/* With no battery set up, the way to the firmware screen is here too, and so is the update notice. */}
            {firmwareRow}
            {update}
          </>
        )}
        {isLive ? (
          <View style={{ marginTop: space.md }}>
            <Button testID="vehicle-disconnect" label="Disconnect from monitor" variant="ghost" onPress={confirmDisconnect} />
          </View>
        ) : null}
      </Card>
    </View>
  );
}
