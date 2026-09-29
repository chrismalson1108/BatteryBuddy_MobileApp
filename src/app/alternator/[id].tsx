/**
 * The charging system, per vehicle. Addressed by VEHICLE id, like history/[id].
 *
 * ⚠️ BUILT FROM WHAT IS ALREADY MEASURED (OPEN_WORK §S, steps 11a-11c). The
 * figures come from the board's own 10 s log over each derived drive, plus the
 * post-start peaks each crank record carries - the two that used to be filed
 * under cranking. Ripple is stated as not measured, with the reason, because
 * the present ADC configuration would publish a number that is wrong exactly
 * where the shop test is run. See domain/alternator.ts.
 */
import React, { useCallback, useEffect, useState } from 'react';
import { ScrollView, Pressable } from 'react-native';
import { useFocusEffect, useLocalSearchParams, useNavigation, useRouter } from 'expo-router';

import * as DB from '../../db';
import { useApp } from '../../state/store';
import type { CrankEvent } from '../../device/contract';
import { deriveTrips } from '../../domain/trips';
import { summarizeAlternator, type AlternatorSummary } from '../../domain/alternator';
import { ALTERNATOR_OK } from '../../domain/chemistry';
import { humanDuration, whenLabel } from '../(tabs)/trips';
import { Body, Caption, Card, Divider, Heading, KeyValue, Row, Screen, SectionHeader, Stat } from '../../ui/components';
import { space, useTheme } from '../../ui/theme';

const volts = (v: number | null) => (v != null ? `${v.toFixed(2)} V` : '—');
const amps = (a: number | null) => (a != null ? `${a.toFixed(0)} A` : '—');

export default function AlternatorScreen() {
  const { id } = useLocalSearchParams<{ id: string }>();
  const t = useTheme();
  const router = useRouter();
  const nav = useNavigation();
  const fleet = useApp((s) => s.fleet);
  const summary = fleet.find((f) => f.vehicle.id === id);
  const deviceId = summary?.device?.device_id ?? null;
  // ⚠️ EVERY CURRENT HERE CARRIES THE UN-ZEROED OFFSET until `zero` has run
  // (CLAUDE.md, HARDWARE_FINDINGS.md). Voltages do not.
  const zeroed = summary?.device?.zeroed === 1;

  const [alt, setAlt] = useState<AlternatorSummary | null>(null);
  const [lastCrank, setLastCrank] = useState<CrankEvent | null>(null);

  useEffect(() => {
    nav.setOptions({ title: summary ? `${summary.vehicle.name} alternator` : 'Alternator' });
  }, [nav, summary]);

  const load = useCallback(async () => {
    if (!deviceId) return;
    const log = await DB.listSamples(deviceId, 0);
    const cranks = await DB.listCranks(deviceId, 500, null);
    setAlt(summarizeAlternator(deriveTrips(deviceId, log, cranks), log));
    setLastCrank(cranks.find((c) => c.vMax != null || c.iMax != null) ?? null);
  }, [deviceId]);

  useFocusEffect(useCallback(() => { void load(); }, [load]));

  const lowAvg = alt?.meanChargingV != null && alt.meanChargingV < ALTERNATOR_OK.min;
  const highMax = alt?.maxV != null && alt.maxV > ALTERNATOR_OK.max;

  return (
    <Screen>
      <ScrollView contentContainerStyle={{ padding: space.lg, gap: space.md, paddingBottom: 60 }}>
        <SectionHeader title="Across every drive" />
        <Card>
          <Row gap={space.lg}>
            <Stat label="Average" value={alt?.meanChargingV != null ? alt.meanChargingV.toFixed(2) : '—'} unit="V"
                  color={lowAvg ? t.watch : undefined} hint="while charging" />
            <Stat label="Highest" value={alt?.maxV != null ? alt.maxV.toFixed(2) : '—'} unit="V"
                  color={highMax ? t.bad : undefined} />
            <Stat label="Lowest" value={alt?.minV != null ? alt.minV.toFixed(2) : '—'} unit="V"
                  hint="engine running" />
          </Row>
          <Divider />
          <Row gap={space.lg}>
            <Stat label="Loaded output" value={alt?.worstLoadedV != null ? alt.worstLoadedV.toFixed(2) : '—'} unit="V"
                  hint="at peak charge, worst drive" />
            <Stat label="Peak charge" value={alt?.peakChargeA != null ? alt.peakChargeA.toFixed(0) : '—'} unit="A"
                  hint={zeroed ? undefined : '± 0.2 A, not zeroed'} />
          </Row>
          <Caption style={{ marginTop: space.sm }}>
            A healthy alternator holds {ALTERNATOR_OK.min}–{ALTERNATOR_OK.max} V. "Loaded output" is the voltage at
            the moment the battery was taking the most charge - the regulator under its heaviest recharge load.
          </Caption>
          {lowAvg ? (
            <Caption style={{ marginTop: space.xs, color: t.watch }}>
              The average is below {ALTERNATOR_OK.min} V. Worth a look if it repeats across drives.
            </Caption>
          ) : null}
          {highMax ? (
            <Caption style={{ marginTop: space.xs, color: t.bad }}>
              A reading above {ALTERNATOR_OK.max} V was recorded. Sustained, that is a regulator fault.
            </Caption>
          ) : null}
        </Card>

        {/* ⚠️ MOVED HERE FROM THE CRANK SCREEN. vMax and iMax are captured in the
            seconds after the engine catches - they describe the alternator
            coming up, not the start. */}
        <SectionHeader title="Right after the last start" />
        <Card>
          <KeyValue k="Highest voltage" v={volts(lastCrank?.vMax ?? null)} />
          <KeyValue k="Peak charge current" v={amps(lastCrank?.iMax ?? null)} />
          <Caption>From the crank record: the alternator's first seconds, refilling what the starter took.</Caption>
        </Card>

        <SectionHeader title="Ripple" />
        <Card>
          <Body dim>Not measured yet.</Body>
          <Caption style={{ marginTop: space.xs }}>
            Alternator ripple is several kilohertz at driving speed. The monitor's converter is currently set to
            filter above about 1 kHz, so above ~1200 rpm a failing diode would read as a clean alternator. A
            ripple figure will appear once the monitor can capture it at a faster rate; until then no number is
            better than a reassuring wrong one.
          </Caption>
        </Card>

        <SectionHeader title={alt?.drives.length ? `${alt.drives.length} drive${alt.drives.length === 1 ? '' : 's'}` : 'Drives'} />
        {!alt?.drives.length ? (
          <Card><Body dim>No drives recorded yet. Figures appear after the alternator has run for a couple of minutes.</Body></Card>
        ) : alt.drives.map((d) => (
          <Pressable key={d.tripId} onPress={() => router.push(`/trip/${encodeURIComponent(d.tripId)}`)}
            accessibilityRole="button" accessibilityLabel={`Drive on ${whenLabel(d.startedAt)}`}>
            <Card>
              <Row style={{ justifyContent: 'space-between', alignItems: 'baseline' }}>
                <Heading>{whenLabel(d.startedAt)}</Heading>
                <Body dim>{humanDuration(d.durationS)}</Body>
              </Row>
              <KeyValue k="Average while charging" v={volts(d.meanChargingV)} />
              <KeyValue k="Highest / lowest" v={`${volts(d.maxV)} / ${volts(d.minV)}`} />
              <KeyValue k="Loaded output" v={volts(d.loadedV)} />
              <KeyValue k="Peak charge" v={amps(d.peakChargeA)} />
            </Card>
          </Pressable>
        ))}
      </ScrollView>
    </Screen>
  );
}
