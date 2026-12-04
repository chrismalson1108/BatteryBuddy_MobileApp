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

const DAY_S = 86_400;
/**
 * The battery's age in the unit a person would say it in: "17 days" for a battery fitted this month, "5 months" under
 * two years, "3.4 years" after. ⚠️ NOT "0.0 years": a battery fitted 17 days ago read as no age at all (E46 QA defect
 * 19). Whole days and months are floored, so it never reads older than it is. A negative span (an install date after
 * the clock) reads "0 days".
 */
export function batteryAgeText(ageS: number): string {
  const days = Math.max(0, Math.floor(ageS / DAY_S));
  if (days < 60) return `${days} day${days === 1 ? '' : 's'}`;
  const months = Math.floor(days / 30.4375);
  if (months < 24) return `${months} months`;
  return `${(ageS / (365.25 * DAY_S)).toFixed(1)} years`;
}

/** "Nov 16, 2026": the day, always with its year. */
const installedDay = (s: number) => new Date(s * 1000).toLocaleDateString([], { month: 'short', day: 'numeric', year: 'numeric' });

export function BatteryAndMonitor({
  t, battery, firmware, updateVersion, isLive, nowS, onEdit, onFirmware, onDisconnect, atColumnTop = false,
}: {
  t: Theme;
  /** It heads the right column of `vehicle-columns` (L.twoColumn): the header moves inside the card, as its first line,
   *  so the card's top is level with Last start's. */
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
  const header = (
    <SectionHeader title="Battery and monitor" action={(
      // A 44-pt link button (spec A.8.2): a link Button has no horizontal padding, so "Edit" alone was 28 pt wide.
      <Button label="Edit" variant="link" fullWidth={false} onPress={onEdit} accessibilityLabel="Edit the battery"
        style={{ minWidth: 44, justifyContent: 'flex-end' }} />
    )} />
  );
  return (
    <View testID="vehicle-battery">
      {/* ⚠️ AT THE TOP OF A COLUMN THE HEADER IS THE CARD'S FIRST LINE, as the A.8.2 expanded wireframe draws it
          ("│ BATTERY AND MONITOR     Edit │"). Above the card it put the card's top about 57 pt below Last start's, in
          the row beside it (E46 QA defect 10). Stacked (one column), it stays a section header above the card. */}
      {atColumnTop ? null : header}
      <Card>
        {atColumnTop ? <View style={{ marginTop: -space.lg }}>{header}</View> : null}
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
              <KeyValue k="Age" v={batteryAgeText(nowS - battery.installed_at)} />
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
