import React, { useCallback, useEffect, useState } from 'react';
import { movedBoardText } from '../../domain/vehicleView';
import { FlatList, View, Text, ActivityIndicator } from 'react-native';
import { useLocalSearchParams, useNavigation } from 'expo-router';
import { useRouter } from '../../ui/nav';

import { useApp } from '../../state/store';
import { boardOf } from '../../state/fleetSort';
import { Chemistry } from '../../device/contract';
import {
  clock, latestBest, latestSettledBest, noReadingReason, restSummaryLine, settlingLine, TRUE_REST_S, type Rest,
} from '../../domain/restReadings';
import { loadRestsQualified } from '../../lib/restsData';
import { hoursAfterStopText, restChargeHint, restChargeText, restTierPill } from '../../ui/restTier';
import { Body, Caption, Card, EmptyState, Pill, Row, Screen, SectionHeader, MoreText } from '../../ui/components';
import { TrendChart, type TrendPoint } from '../../ui/charts';
import { trendSummary } from '../../ui/chartA11y';
import { space, type as T, useTheme } from '../../ui/theme';
import { contentStyle, useLayout } from '../../ui/layout';
import { MeasuredWidth } from '../../ui/measure';
import { useRenderOnResume } from '../../lib/clock';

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
  // E36: the clock is read in this body, so it is read again when the app comes back to the foreground (lib/clock).
  useRenderOnResume();
  const router = useRouter();
  const nav = useNavigation();
  // E46 (spec A.8.12): the detail width, and the chart measures its own card instead of reading the window.
  const L = useLayout();
  const fleet = useApp((s) => s.fleet);
  const summary = fleet.find((f) => f.vehicle.id === id);
  const deviceId = boardOf(summary);
  const chem = (summary?.battery?.chemistry ?? Chemistry.Flooded) as Chemistry;
  const [rests, setRests] = useState<Rest[] | null>(null);
  // Rests of the earlier monitors merged into this vehicle (OPEN_WORK E20): one list, one chart, one newest reading.
  const [earlierRests, setEarlierRests] = useState<(Rest & { boardId: string })[]>([]);
  const earlierBoards = summary?.earlierBoards;
  const earlierKey = (earlierBoards ?? []).map((b) => `${b.deviceId}@${b.untilS}`).join('|');

  useEffect(() => {
    nav.setOptions({ title: summary ? `${summary.vehicle.name} resting voltage` : 'Resting voltage' });
  }, [nav, summary]);

  const load = useCallback(async () => {
    const past: (Rest & { boardId: string })[] = [];
    for (const b of earlierBoards ?? []) {
      if (b.deviceId === deviceId) continue;
      const q = await loadRestsQualified(b.deviceId, { chemistry: b.chemistry as Chemistry, untilEpoch: b.untilS });
      past.push(...q.rests.map((r) => ({ ...r, boardId: b.deviceId })));
    }
    setEarlierRests(past.sort((x, y) => y.startS - x.startS));
    if (!deviceId) { setRests([]); return; }
    // Plan B4.2: each rest's reading qualified (chemistry, voltage calibration), for its tier pill and charge.
    setRests((await loadRestsQualified(deviceId, { chemistry: summary?.battery ? chem : null, untilEpoch: summary?.movedBoard?.lastCrankS ?? null })).rests);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [deviceId, chem, summary?.battery, summary?.movedBoard?.lastCrankS, earlierKey]);
  // Re-read whenever a sync rebuilds the fleet, as history/[id] does.
  useEffect(() => { void load(); }, [load, fleet]);

  if (rests == null) {
    return <Screen><View style={{ padding: space.xl }}><ActivityIndicator /></View></Screen>;
  }
  const listed: (Rest & { boardId?: string })[] = [...rests, ...earlierRests];
  if (!listed.length) {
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
  const newest = latestBest(listed);
  const now = latestSettledBest(listed) ?? newest;
  // Not on a vehicle whose board has moved on: there is no "now" there, and the board has parked elsewhere since.
  const settlingNow = !summary?.movedBoard && newest && now && newest.rest.id !== now.rest.id && newest.best.kind === 'settling' ? newest : null;
  const nowSettling = now?.best.kind === 'settling';
  // A Best's charge is its qualified figure (plan B4.2, OCV-1): none where the qualifier withholds one, and
  // none for a temperature that was not measured (B1.6 - the qualifier refuses those too).
  const nowCharge = now ? restChargeText(now.best) : null;
  const nowHint = now ? restChargeHint(now.best) : null;
  // A touched point reads as its row does: the volts to the millivolt and the reading's own label, never a charge.
  const trend: TrendPoint[] = listed
    .filter((r) => r.best)
    .map((r) => ({ t: r.best!.atS, v: r.best!.volts, detail: `${r.best!.volts.toFixed(3)} V · ${r.best!.label}` }))
    .sort((a, b) => a.t - b.t);
  // The 65-minute prediction against a reading at 12 hours: the board's own
  // accuracy, measured on this battery.
  const at12 = listed.map((r) => r.check)
    .filter((c): c is NonNullable<Rest['check']> => !!c && (c.against.parkedS ?? c.against.quietS ?? 0) >= TRUE_REST_S - 300);
  const avg12 = at12.length ? at12.reduce((s, c) => s + c.deltaMv, 0) / at12.length : null;

  return (
    <Screen>
      <FlatList
        data={listed}
        keyExtractor={(r) => `${r.boardId ?? ''}:${r.id}`}
        contentContainerStyle={[contentStyle(L, 'detail'), { paddingTop: L.pad, gap: space.sm, paddingBottom: 60 }]}
        ListHeaderComponent={
          <View style={{ marginBottom: space.md, gap: space.sm }}>
            {now ? (
              <Card>
                {/* A vehicle whose board has moved on has no "now": this is the last one before it left. */}
                {summary?.movedBoard ? <Caption style={{ marginBottom: space.xs }}>{movedBoardText(summary.movedBoard)}</Caption> : null}
                <Caption>{summary?.movedBoard ? 'The last reading that counted here' : 'The reading that counts now'}</Caption>
                <Row style={{ alignItems: 'baseline', marginTop: 4 }} gap={space.sm}>
                  <Text style={[T.title, { color: t.text, fontVariant: ['tabular-nums'] }]}>{now.best.volts.toFixed(3)} V</Text>
                  {!nowSettling && nowCharge != null ? <Body dim>{nowCharge} charge</Body> : null}
                </Row>
                {!nowSettling && nowHint ? <Caption style={{ marginTop: 2 }}>{nowHint}</Caption> : null}
                <Caption style={{ marginTop: 2 }}>{now.best.label} · {clock(now.best.atS)}</Caption>
                {settlingNow ? (
                  <Caption style={{ marginTop: 2 }}>
                    {settlingLine(settlingNow.rest, settlingNow.best, Math.floor(Date.now() / 1000))
                      + (settlingNow.rest.ongoing ? ' - this stays the reading that counts until that one settles.'
                        : '. This stays the reading that counts.')}
                  </Caption>
                ) : null}
                <MoreText testID="rests-how-toggle" title="How this works" style={{ marginTop: space.sm }}>
                  <Caption>
                    The monitor predicts the resting voltage 65 minutes after the car stops. The battery keeps settling for
                    hours after that, so once it has sat for 4 hours the latest reading off the battery counts instead.
                  </Caption>
                </MoreText>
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
                <MeasuredWidth estimate={L.innerWidth('detail')}>
                  {(w) => (
                    <TrendChart testID="rests-chart" data={trend} width={w} height={L.chart.trend} color={t.good} unit="V"
                      axisFont={L.chart.tickFont} labelFont={L.chart.labelFont} dateTicks="auto" minTickSpacing={L.chart.minTickSpacing}
                      readout="top" interactive
                      // VoiceOver reads the plotted series (spec A.5): without a label the plot fell back to "Tap a point
                      // to see whose it is", and this chart is one series of one car's resting voltages.
                      accessibilityLabel={trendSummary({
                        title: 'Resting voltage', unit: 'V', points: trend.map((p) => ({ t: p.t, v: p.v })), seriesName: 'The reading that counted',
                      })} />
                  )}
                </MeasuredWidth>
              </Card>
            ) : null}
            <SectionHeader title={`${listed.length} rest${listed.length === 1 ? '' : 's'}`} />
          </View>
        }
        renderItem={({ item }) => {
          const b = item.best;
          // ⚠️ A READING STILL SETTLING IS SURFACE CHARGE, NOT CHARGE. An hour or
          // two after a drive the terminal sits 100-200 mV high and the curve
          // calls it 100 %, so the figure is muted and the percentage withheld.
          const settling = b?.kind === 'settling';
          const charge = b ? restChargeText(b) : null;
          const pill = restTierPill(b);
          // "N h after engine stop" (B4.2) where the label does not already say it (a 65-minute reading's does not).
          const when = b?.parkedS != null && !/after the engine stopped/.test(b.label) ? hoursAfterStopText(b.parkedS, item.engineOff) : null;
          const fromBoard = item.readings65.some((x) => x.source === 'board') || item.direct.some((d) => d.kind === 'board-12h');
          const rebuilt = item.readings65.some((x) => x.source === 'log' && x.volts != null);
          const fromPhone = item.direct.some((d) => d.kind === 'phone');
          return (
            <Card onPress={() => router.push(`/rest/${item.boardId ?? deviceId}:${item.id}?vehicle=${id}`)} style={{ paddingVertical: space.md }}>
              <Row style={{ justifyContent: 'space-between', alignItems: 'flex-start' }}>
                <View style={{ flex: 1 }}>
                  <Text style={[T.body, { color: t.text, fontWeight: '600' }]}>{clock(item.startS)}</Text>
                  <Caption>{restSummaryLine(item, Math.floor(Date.now() / 1000))}</Caption>
                </View>
                <View style={{ alignItems: 'flex-end' }}>
                  <Text style={[T.label, { color: b && !settling ? t.text : t.textDim, fontVariant: ['tabular-nums'] }]}>
                    {b ? `${b.volts.toFixed(3)} V` : '—'}
                  </Text>
                  {charge != null ? <Caption>{charge}</Caption> : null}
                </View>
              </Row>
              <Caption style={{ marginTop: 4 }}>{b ? `${b.label}${when ? ` · ${when}` : ''}` : noReadingReason(item)}</Caption>
              {item.check ? (
                <Caption style={{ marginTop: 2 }}>
                  {`65-min ${item.check.predicted.volts!.toFixed(3)} V → ${item.check.against.volts.toFixed(3)} V later `
                    + `(${item.check.deltaMv > 0 ? '+' : ''}${item.check.deltaMv.toFixed(0)} mV)`}
                </Caption>
              ) : null}
              <Row gap={6} style={{ marginTop: space.sm, flexWrap: 'wrap' }}>
                {/* Plan B4.2 (OCV-1): the reading's own tier replaces "Settled" and "Rested 4 h+ - may read high". */}
                {pill ? <Pill label={pill.label} color={pill.tone === 'good' ? t.good : pill.tone === 'watch' ? t.watch : t.unknown} filled={pill.filled} /> : null}
                {b?.kind === 'prediction' ? <Pill label="65-min reading" color={t.watch} /> : null}
                {/* E46 copy row 59: where the reading came from, in words. */}
                {fromBoard ? <Pill label="From monitor" color={t.textDim} filled={false} /> : null}
                {rebuilt ? <Pill label="Rebuilt" color={t.textDim} filled={false} /> : null}
                {fromPhone ? <Pill label="From phone" color={t.textDim} filled={false} /> : null}
              </Row>
            </Card>
          );
        }}
      />
    </Screen>
  );
}
