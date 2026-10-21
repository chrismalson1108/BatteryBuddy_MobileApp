import React, { useCallback, useEffect, useState } from 'react';
import { FlatList, View, Text, useWindowDimensions, ActivityIndicator } from 'react-native';
import { useLocalSearchParams, useNavigation, useRouter } from 'expo-router';

import { useApp } from '../../state/store';
import { Chemistry } from '../../device/contract';
import { impliedSocPct } from '../../domain/estimation';
import {
  clock, latestBest, latestSettledBest, noReadingReason, restSummaryLine, settledFully, settlingLine, TRUE_REST_S, unsettledHint, type Rest,
} from '../../domain/restReadings';
import { loadRests } from '../../lib/restsData';
import { Body, Caption, Card, EmptyState, Pill, Row, Screen, SectionHeader } from '../../ui/components';
import { TrendChart, type TrendPoint } from '../../ui/charts';
import { space, type as T, useTheme } from '../../ui/theme';

/**
 * Every rest for one vehicle - the resting-voltage (OCV) history, built the
 * way the crank history is (build 47, docs/PLAN_OCV_READINGS_2026-10-02.md).
 *
 * ⚠️ ONE ROW PER TIME THE CAR WAS PARKED, NOT PER BOARD READING. The board
 * restarts its measurement after every load, so one night in Luke's driveway
 * is four board measurements, three of them refused; listing those as four
 * readings would bury the one number the row exists for - the reading that
 * counts, which after four hours parked is the latest one off the battery.
 */
export default function RestsScreen() {
  const { id } = useLocalSearchParams<{ id: string }>();
  const t = useTheme();
  const router = useRouter();
  const nav = useNavigation();
  const { width } = useWindowDimensions();
  const fleet = useApp((s) => s.fleet);
  const summary = fleet.find((f) => f.vehicle.id === id);
  const deviceId = summary?.device?.device_id ?? null;
  const chem = (summary?.battery?.chemistry ?? Chemistry.Flooded) as Chemistry;
  const [rests, setRests] = useState<Rest[] | null>(null);

  useEffect(() => {
    nav.setOptions({ title: summary ? `${summary.vehicle.name} resting voltage` : 'Resting voltage' });
  }, [nav, summary]);

  const load = useCallback(async () => {
    if (!deviceId) { setRests([]); return; }
    setRests(await loadRests(deviceId));
  }, [deviceId]);
  // Re-read whenever a sync rebuilds the fleet, as history/[id] does.
  useEffect(() => { void load(); }, [load, fleet]);

  if (rests == null) {
    return <Screen><View style={{ padding: space.xl }}><ActivityIndicator /></View></Screen>;
  }
  if (!rests.length) {
    return (
      <Screen>
        <EmptyState
          title="No resting readings yet"
          body="Once the car has been parked for an hour, the monitor measures the battery's resting voltage on its own. It appears here after the phone next syncs."
        />
      </Screen>
    );
  }

  // ⚠️ THE HEADER QUOTES A SETTLED READING (R2), like the rows below that
  // mute a settling one: after a drive the newest rest is surface charge. A
  // newer rest still settling is named under the header instead.
  const newest = latestBest(rests);
  const now = latestSettledBest(rests) ?? newest;
  const settlingNow = newest && now && newest.rest.id !== now.rest.id && newest.best.kind === 'settling' ? newest : null;
  const nowSettling = now?.best.kind === 'settling';
  // A Best whose temperature was not measured has no percentage (plan B1.6).
  const pct = (v: number, tempC: number | null, tempValid = true) => impliedSocPct(v, chem, tempC, tempValid);
  const trend: TrendPoint[] = rests
    .filter((r) => r.best)
    .map((r) => ({ t: r.best!.atS, v: r.best!.volts }))
    .sort((a, b) => a.t - b.t);
  // The 65-minute prediction against a reading at 12 hours: the board's own
  // accuracy, measured on this battery.
  const at12 = rests.map((r) => r.check)
    .filter((c): c is NonNullable<Rest['check']> => !!c && (c.against.parkedS ?? c.against.quietS ?? 0) >= TRUE_REST_S - 300);
  const avg12 = at12.length ? at12.reduce((s, c) => s + c.deltaMv, 0) / at12.length : null;

  return (
    <Screen>
      <FlatList
        data={rests}
        keyExtractor={(r) => r.id}
        contentContainerStyle={{ padding: space.lg, gap: space.sm, paddingBottom: 60 }}
        ListHeaderComponent={
          <View style={{ marginBottom: space.md, gap: space.sm }}>
            {now ? (
              <Card>
                <Caption>The reading that counts now</Caption>
                <Row style={{ alignItems: 'baseline', marginTop: 4 }} gap={space.sm}>
                  <Text style={[T.title, { color: t.text, fontVariant: ['tabular-nums'] }]}>{now.best.volts.toFixed(3)} V</Text>
                  {!nowSettling && pct(now.best.volts, now.best.tempC, now.best.tempValid) != null
                    ? <Body dim>{pct(now.best.volts, now.best.tempC, now.best.tempValid)}% charge{settledFully(now.best) || now.best.kind !== 'direct' ? '' : ` · ${unsettledHint(now.best)}`}</Body> : null}
                </Row>
                <Caption style={{ marginTop: 2 }}>{now.best.label} · {clock(now.best.atS)}</Caption>
                {settlingNow ? (
                  <Caption style={{ marginTop: 2 }}>
                    {settlingLine(settlingNow.rest, settlingNow.best, Math.floor(Date.now() / 1000))
                      + (settlingNow.rest.ongoing ? ' - this stays the reading that counts until that one settles.'
                        : '. This stays the reading that counts.')}
                  </Caption>
                ) : null}
                <Caption style={{ marginTop: space.sm }}>
                  The monitor predicts the resting voltage 65 minutes after the car stops. The battery keeps settling for
                  hours after that, so once it has sat for 4 hours the latest reading off the battery counts instead.
                </Caption>
              </Card>
            ) : null}
            {avg12 != null ? (
              <Card>
                <Caption>How good the 65-minute prediction was</Caption>
                <Body style={{ marginTop: 4 }}>
                  {`${avg12 > 0 ? '+' : ''}${avg12.toFixed(0)} mV on average against the reading 12 hours later, `
                    + `over ${at12.length} rest${at12.length === 1 ? '' : 's'}`}
                  {avg12 < 0 ? ' - the prediction read high.' : avg12 > 0 ? ' - the prediction read low.' : '.'}
                </Body>
                <Caption style={{ marginTop: 4 }}>
                  About 8 mV is 1% of charge, so this is how far the board's own figure was from the battery's.
                </Caption>
              </Card>
            ) : null}
            {trend.length >= 3 ? (
              <Card>
                <Caption style={{ marginBottom: space.sm }}>The reading that counted, rest by rest</Caption>
                <TrendChart data={trend} width={width - space.lg * 4} color={t.good} unit="V" />
              </Card>
            ) : null}
            <SectionHeader title={`${rests.length} rest${rests.length === 1 ? '' : 's'}`} />
          </View>
        }
        renderItem={({ item }) => {
          const b = item.best;
          // ⚠️ A READING STILL SETTLING IS SURFACE CHARGE, NOT CHARGE. An hour or
          // two after a drive the terminal sits 100-200 mV high and the curve
          // calls it 100 %, so the figure is muted and the percentage withheld.
          const settling = b?.kind === 'settling';
          const charge = b && !settling ? pct(b.volts, b.tempC, b.tempValid) : null;
          const fromBoard = item.readings65.some((x) => x.source === 'board') || item.direct.some((d) => d.kind === 'board-12h');
          const rebuilt = item.readings65.some((x) => x.source === 'log' && x.volts != null);
          const fromPhone = item.direct.some((d) => d.kind === 'phone');
          return (
            <Card onPress={() => router.push(`/rest/${deviceId}:${item.id}`)} style={{ paddingVertical: space.md }}>
              <Row style={{ justifyContent: 'space-between', alignItems: 'flex-start' }}>
                <View style={{ flex: 1 }}>
                  <Text style={[T.body, { color: t.text, fontWeight: '600' }]}>{clock(item.startS)}</Text>
                  <Caption>{restSummaryLine(item)}</Caption>
                </View>
                <View style={{ alignItems: 'flex-end' }}>
                  <Text style={[T.label, { color: b && !settling ? t.text : t.textDim, fontVariant: ['tabular-nums'] }]}>
                    {b ? `${b.volts.toFixed(3)} V` : '—'}
                  </Text>
                  {charge != null ? <Caption>{charge}%</Caption> : null}
                </View>
              </Row>
              <Caption style={{ marginTop: 4 }}>{b ? b.label : noReadingReason(item)}</Caption>
              {item.check ? (
                <Caption style={{ marginTop: 2 }}>
                  {`65-min ${item.check.predicted.volts!.toFixed(3)} V → ${item.check.against.volts.toFixed(3)} V later `
                    + `(${item.check.deltaMv > 0 ? '+' : ''}${item.check.deltaMv.toFixed(0)} mV)`}
                </Caption>
              ) : null}
              <Row gap={6} style={{ marginTop: space.sm, flexWrap: 'wrap' }}>
                {b && settledFully(b) ? <Pill label="Settled" color={t.good} /> : null}
                {b?.kind === 'direct' && !settledFully(b) ? <Pill label="Rested 4 h+ · may read high" color={t.good} filled={false} /> : null}
                {b?.kind === 'prediction' ? <Pill label="65-min reading" color={t.watch} /> : null}
                {b?.kind === 'settling' ? <Pill label="Still settling" color={t.unknown} /> : null}
                {fromBoard ? <Pill label="Board" color={t.textDim} filled={false} /> : null}
                {rebuilt ? <Pill label="Rebuilt" color={t.textDim} filled={false} /> : null}
                {fromPhone ? <Pill label="Phone" color={t.textDim} filled={false} /> : null}
              </Row>
            </Card>
          );
        }}
      />
    </Screen>
  );
}
