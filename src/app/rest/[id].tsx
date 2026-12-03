import React, { useCallback, useEffect, useMemo, useState } from 'react';
import { ScrollView, View, Text, Pressable, ActivityIndicator } from 'react-native';
import { useLocalSearchParams, useNavigation } from 'expo-router';

import { useApp } from '../../state/store';
import { boardsOf, summaryForBoard } from '../../state/fleetSort';
import { Chemistry } from '../../device/contract';
import { impliedSocPct } from '../../domain/estimation';
import { OCV_MAX_DECAY_RATIO, OCV_WINDOWS_MIN, restPointsFrom, type RestPoint } from '../../domain/ocvFit';
import { ocvMethods, restVoltageMethods } from '../../domain/methods';
import { restEma } from '../../domain/ocvEma';
import {
  clock, directLabel, findRest, hoursText, mainReading65, noReadingReason, REFUSAL_TEXT, restInProgress, restSummaryLine, settledFully, unsettledHint,
  type DirectReading, type Reading65, type Rest, type Verdict,
} from '../../domain/restReadings';
import { loadRestsQualified, type QualifiedRests } from '../../lib/restsData';
import { projectionsForRests } from '../../domain/ocvProjection';
import { hoursAfterStopText, restChargeHint, restChargeText, restSocQ, restTierPill } from '../../ui/restTier';
import { MethodComparison } from '../../ui/MethodComparison';
import { measuredTempText, TEMP_NOT_MEASURED_TEXT } from '../../domain/measuredTemp';
import { restOcvExclusion } from '../../domain/vehicleView';
import { Body, Caption, Card, Divider, EmptyState, Pill, Row, Screen, SectionHeader, Stat } from '../../ui/components';
import { RestCurveChart } from '../../ui/charts';
import { radius, space, type as T, useTheme } from '../../ui/theme';
import { contentStyle, useLayout } from '../../ui/layout';
import { MeasuredWidth } from '../../ui/measure';
import { useRenderOnResume } from '../../lib/clock';

/**
 * One rest: every resting-voltage reading taken while the car sat, how the
 * board's 65-minute reading was worked out, and the curve it came from
 * (build 47, docs/PLAN_OCV_READINGS_2026-10-02.md). The crank detail screen's
 * counterpart for the OTHER measurement this board makes.
 */
export default function RestDetailScreen() {
  // E36: the clock is read in this body, so it is read again when the app comes back to the foreground (lib/clock).
  useRenderOnResume();
  const { id, at, vehicle } = useLocalSearchParams<{ id: string; at?: string; vehicle?: string }>();
  const [deviceId, restId] = (id ?? '').split(':');
  // The reading the link was made from (findRest): the vehicle screen's rests
  // come from a 24 h window, so its id can name a rest this screen never builds.
  const atS = at != null && at !== '' ? Number(at) : null;
  const t = useTheme();
  const nav = useNavigation();
  // E46 (spec A.8.12): the detail width; the curves measure their own cards instead of reading the window.
  const L = useLayout();
  const fleet = useApp((s) => s.fleet);
  const summary = fleet.find((f) => f.vehicle.id === vehicle) ?? summaryForBoard(fleet, deviceId);
  const untilS = boardsOf(summary).find((b) => b.deviceId === deviceId)?.untilS ?? summary?.movedBoard?.lastCrankS ?? null;
  const chem = (summary?.earlierBoards?.find((b) => b.deviceId === deviceId && deviceId !== summary?.device?.device_id)?.chemistry
    ?? summary?.battery?.chemistry ?? Chemistry.Flooded) as Chemistry;
  const [rest, setRest] = useState<Rest | null | undefined>(undefined);
  const [loaded, setLoaded] = useState<QualifiedRests | null>(null);
  const [open, setOpen] = useState<number>(0);

  const load = useCallback(async () => {
    if (!deviceId) { setRest(null); return; }
    // Plan B4.2: every Best qualified (chemistry, voltage calibration) and the B1.6 verdicts passed on.
    const q = await loadRestsQualified(deviceId, { chemistry: summary?.battery ? chem : null, untilEpoch: untilS });
    setLoaded(q);
    setRest(findRest(q.rests, restId, atS));
  }, [deviceId, restId, atS, chem, summary?.battery, untilS]);
  useEffect(() => { void load(); }, [load, fleet]);
  // The tracking average (ocvEma.ts): shown beside the 65-minute reading,
  // never picked. Memoised before the early returns - it walks the whole log.
  const ema = useMemo(() => (rest ? restEma(rest) : null), [rest]);
  // The 6-hour projection (plan B3.1 OCV-2, wired here by B4.2): prequential over every rest of this
  // board, neighbours never across a trend boundary. A comparison row only - never primary, never a percentage.
  const proj = useMemo(() => {
    if (!rest || !loaded) return undefined;
    const i = loaded.rests.findIndex((r) => r.id === rest.id);
    if (i < 0) return null;
    try {
      return projectionsForRests(loaded.rests, { annotations: loaded.annotations, deviceId, tempRows: loaded.tempRows })[i] ?? null;
    } catch { return null; }
  }, [rest, loaded, deviceId]);

  useEffect(() => {
    nav.setOptions({ title: rest ? `Rest · ${new Date(rest.startS * 1000).toLocaleDateString([], { month: 'short', day: 'numeric' })}` : 'Rest' });
  }, [nav, rest]);

  if (rest === undefined) {
    return <Screen><View style={{ padding: space.xl }}><ActivityIndicator /></View></Screen>;
  }
  if (rest === null) {
    return <Screen><EmptyState title="Rest not found" body="It may be older than what this phone keeps. Go back and pick it from the list again." /></Screen>;
  }

  const chartW = L.innerWidth('detail');
  const best = rest.best;
  // A reading whose temperature was not measured has no percentage (plan B1.6). The verdict is REQUIRED
  // (B3.3): every caller passes the real one - Best.tempValid, or loadRestsQualified's tempValidAt.
  const pct = (v: number, tempC: number | null, tempValid: boolean) => impliedSocPct(v, chem, tempC, tempValid);
  const tempValidAt = loaded?.tempValidAt ?? (() => false);
  const qctx = { voltsCalibrated: loaded?.voltsCalibrated ?? false, chem };
  const bestQ = restSocQ(best);
  // Review round 3: the figure is the qualifier's own display (displayText, D2 / B1.5) - '≈' on Estimated
  // and Rough, Rough to the nearest 5 % - the same text the rests list shows (restChargeText). Null when
  // settling, withheld or unqualified.
  const bestText = restChargeText(best);
  const bestPill = restTierPill(best);
  // B3.1's single rest clock: the time since the stop the log saw; with no log, the board's own rest count.
  const bestWhen = !best ? null : best.parkedS != null ? hoursAfterStopText(best.parkedS, rest.engineOff)
    : best.restedS != null ? `${hoursText(best.restedS)} at rest (the monitor's own count)` : null;
  // The 65-minute reading the page is about: the one the check compares,
  // else the first one that lines up with the log.
  const main: Reading65 | null = mainReading65(rest);

  /* ---- curves ---------------------------------------------------------- */
  const first70 = main && rest.hasLog
    ? rest.rows
      .filter((r) => r.epoch_s >= main.startS && r.epoch_s <= main.startS + 70 * 60)
      .map((r) => ({ x: (r.epoch_s - main.startS) / 60, v: r.volts }))
    : [];
  // ⚠️ STOP AT THE LAST QUIET READING WHEN THE ENGINE ENDED THE REST. The
  // rows after it are somebody getting in and the starter (a 250 mV dip on
  // 09-30), which stretched the axis until the rest itself was a flat line.
  const lastQuiet = rest.endedByEngine
    ? rest.direct.filter((d) => d.kind === 'latest').map((d) => d.atS)[0] ?? null
    : null;
  const plotRows = lastQuiet != null ? rest.rows.filter((r) => r.epoch_s <= lastQuiet) : rest.rows;
  const whole = stride(plotRows, 600).map((r) => ({ x: (r.epoch_s - rest.startS) / 3600, v: r.volts }));
  const wholeSpanH = plotRows.length ? (plotRows[plotRows.length - 1].epoch_s - rest.startS) / 3600 : 0;
  // The method comparison's points (plan B3.1): the WHOLE rest, t from the
  // engine stop, loads and the 30 minutes after each left out (ocvFit
  // quietPoints; the car's own shutdown draw after a stop known to 30 s starts
  // no recovery exclusion) and every temperature judged (restPointsFrom) - the
  // same conversion the vehicle screen's currentRest uses, so one rest gives the
  // same estimates on both screens.
  // B3.1 hand-off: every temperature judged on the whole log (frozen runs) and on the annotations too.
  const stretch: RestPoint[] = rest.hasLog
    ? restPointsFrom(rest.rows, rest.startS, {
      stopObserved: rest.engineOff, stopGapS: rest.stopGapS ?? null,
      ...(loaded ? { judgeRows: loaded.tempRows.map((r) => ({ ...r, amps: null })), tempInvalidAt: loaded.tempInvalidAt } : {}),
    })
    : [];

  // ⚠️ B5.5 (NEW-1): THE VEHICLE SCREEN'S OCV-PANEL RULE ON THE SAME REST. A live window excluding 'ocv' over the
  // points the estimates use (t is minutes from rest.startS) withholds every estimate, as the vehicle screen does.
  // A reduce, not Math.max(...points): a spread of a long rest runs into the engine's argument cap.
  const stretchLastS = stretch.length ? rest.startS + stretch.reduce((m, p) => (p.t > m ? p.t : m), -Infinity) * 60 : null;
  const stretchExcluded = stretchLastS != null && loaded
    ? restOcvExclusion(loaded.annotations, deviceId, stretchLastS, stretchLastS - rest.startS, null) : null;
  // B5.5 (review round 6): in progress by the vehicle screen's freshness rule (restReadings.restInProgress), not
  // `rest.ongoing` alone: a rest whose log ended weeks ago is not "so far", and ocvEstimates treats its measured-12 h
  // row that ends in the window as refused, not "not yet" (its `refusal`; ocvMethods passes the volts only).
  const restNowS = Math.floor(Date.now() / 1000);
  const restLive = restInProgress(rest, restNowS);

  /* ---- every reading, in order ----------------------------------------- */
  type Item = { atS: number; title: string; sub: string | null; value: string | null; counts: boolean; tone: string };
  const items: Item[] = [];
  // "N h after engine stop" on every reading (B4.2), on B3.1's rest clock; nothing to say with no log.
  const since = (atS: number, parkedS?: number | null) => (parkedS != null || rest.hasLog
    ? hoursAfterStopText(parkedS ?? (atS - rest.startS), rest.engineOff) : null);
  const joinSub = (...xs: (string | null)[]) => xs.filter(Boolean).join(' · ') || null;
  // " · 20 °C" for a measured temperature, " · temperature not measured" otherwise (loadRestsQualified's
  // verdict, which refuses when it cannot be reached), nothing with no temperature.
  const tempNote = (atS: number, tempC: number | null) => {
    const tt = measuredTempText(tempC, tempC != null && tempValidAt(atS, tempC));
    return tt ? ` · ${tt}` : '';
  };
  for (const r of rest.readings65) {
    items.push({
      atS: r.atS,
      title: reading65Title(r),
      sub: joinSub(since(r.atS), reading65Sub(r, tempValidAt)),
      value: r.volts != null ? `${r.volts.toFixed(3)} V` : '—',
      counts: !!best && best.kind !== 'direct' && best.atS === r.atS && best.volts === r.volts,
      tone: r.volts != null ? t.watch : t.textFaint,
    });
  }
  for (const d of rest.direct) {
    items.push({
      atS: d.atS,
      title: directTitle(d),
      // directLabel already reads "N h after the engine stopped" (or "after N h at rest" with no log).
      // B5.4 (D9): the reading's temperature only when it is a measurement (its own B1.6 verdict), never a
      // stuck sensor's "20 °C" beside "temperature not measured".
      sub: `${directLabel(d, rest.engineOff)}${tempNote(d.atS, d.tempC)}`,
      value: `${d.volts.toFixed(3)} V`,
      counts: !!best && best.kind !== 'prediction' && best.atS === d.atS && best.volts === d.volts,
      tone: t.good,
    });
  }
  for (const l of rest.loads) {
    items.push({
      atS: l.atS,
      title: `Drew ${l.peakA.toFixed(1)} A`,
      sub: `for ${l.durationS < 90 ? `${Math.max(10, Math.round(l.durationS))} s` : `${Math.round(l.durationS / 60)} min`} - the board starts its rest over`,
      value: null, counts: false, tone: t.bad,
    });
  }
  items.sort((a, b) => a.atS - b.atS);

  // Plan B1.6 (review note): both readings sit in this rest, so a rest whose
  // reading that counts is at a temperature that was not measured (stuck,
  // frozen, annotated) gives no points either - the delta of two conversions
  // at one stuck value is still two conversions nobody can stand behind.
  // B4.2: each reading's own verdict as well (loadRestsQualified tempValidAt: the log's frozen runs and
  // the annotations), never a literal true.
  // B5.5: and none from a rest a data-quality window excludes (restsData.withRestExclusions, the vehicle screen's rule).
  const restTempOk = best != null && best.tempValid && !best.restExcluded;
  const checkPts = rest.check
    ? (() => {
      const pr = rest.check.predicted;
      const ag = rest.check.against;
      const a = pct(pr.volts!, pr.tempC, restTempOk && tempValidAt(pr.atS, pr.tempC));
      const b = pct(ag.volts, ag.tempC, restTempOk && tempValidAt(ag.atS, ag.tempC));
      return a != null && b != null ? b - a : null;
    })()
    : null;

  return (
    <Screen>
      <ScrollView contentContainerStyle={[contentStyle(L, 'detail'), { paddingTop: L.pad, gap: space.md, paddingBottom: 60 }]}>
        {/* ---- the reading that counts -------------------------------- */}
        <Card>
          <Caption>{restSummaryLine(rest, restNowS)}</Caption>
          {best ? (
            <>
              <Row style={{ marginTop: space.sm }} gap={space.lg}>
                <Stat label="Resting voltage" value={best.volts.toFixed(3)} unit="V" />
                {/* A reading still settling is surface charge: no percentage. */}
                {/* Plan B4.2 (OCV-1): the charge is the reading's qualified figure - its tier and range - and
                    no number where the qualifier withholds one. */}
                <Stat
                  label="Implies"
                  value={bestText != null ? bestText.replace(/%$/, '') : '—'}
                  unit={bestText != null ? '%' : undefined}
                  hint={best.kind === 'settling' ? 'still settling - reads high'
                    : best.restExcluded ? `withheld - ${best.restExcluded}`
                    : !best.tempValid ? (best.pctWithheld ?? 'temperature not measured')
                    : bestQ ? (restChargeHint(best) ?? 'charge')
                    : pct(best.volts, best.tempC, best.tempValid) == null ? 'chemistry unknown'
                    : best.kind === 'direct' && !settledFully(best) ? `charge - ${unsettledHint(best)}` : 'charge'}
                />
                <Stat
                  label="Rested"
                  value={best.restedS != null ? hoursText(best.restedS).replace(' h', '') : '—'}
                  unit={best.restedS != null ? 'h' : undefined}
                  hint={best.tempC != null ? (best.tempValid ? `at ${best.tempC.toFixed(0)} °C` : TEMP_NOT_MEASURED_TEXT) : undefined}
                />
              </Row>
              <Row gap={6} style={{ marginTop: space.sm, flexWrap: 'wrap', alignItems: 'center' }}>
                {bestPill ? <Pill label={bestPill.label} color={bestPill.tone === 'good' ? t.good : bestPill.tone === 'watch' ? t.watch : t.unknown} filled={bestPill.filled} /> : null}
                {bestWhen ? <Caption>{bestWhen}</Caption> : null}
              </Row>
              <Caption style={{ marginTop: space.sm }}>{best.label} · {clock(best.atS)}</Caption>
              {rest.check ? (
                <Body style={{ marginTop: space.sm }}>
                  {`The 65-minute reading was ${rest.check.predicted.volts!.toFixed(3)} V. `
                    + `${capitalise(whenText(rest.check.against, rest.engineOff))} the battery read `
                    + `${rest.check.against.volts.toFixed(3)} V, ${Math.abs(rest.check.deltaMv).toFixed(0)} mV `
                    + `${rest.check.deltaMv < 0 ? 'lower' : 'higher'}`
                    + (checkPts != null && checkPts !== 0 ? ` (${Math.abs(checkPts)} point${Math.abs(checkPts) === 1 ? '' : 's'} of charge)` : '')
                    + (best.kind === 'direct' ? ', so the later reading is the one used.' : '.')}
                </Body>
              ) : null}
            </>
          ) : (
            <Body style={{ marginTop: space.sm }}>{noReadingReason(rest)}.</Body>
          )}
        </Card>

        {/* ---- the 65-minute reading beside the tracking average -------- *
         * ⚠️ TWO METHODS, NO WINNER PICKED - the tempMethods precedent. The
         * board's reading is frozen at 65 minutes; the EMA follows the
         * battery to its last quiet reading. "The reading that counts" above
         * is chosen by its own rule and this panel does not change it. */}
        {main?.volts != null || ema ? (
          <MethodComparison
            title="Resting voltage, two ways"
            methods={restVoltageMethods(main, ema, proj, qctx)}
            hint={emaHint(main, ema)}
          />
        ) : null}

        {/* ---- every reading ------------------------------------------- */}
        <SectionHeader title="Every reading in this rest" />
        <Card>
          {items.map((it, i) => (
            <View key={i}>
              {i ? <Divider /> : null}
              <Row style={{ justifyContent: 'space-between', alignItems: 'flex-start', paddingVertical: 4 }}>
                <View style={{ flex: 1, flexShrink: 1 }}>
                  <Row gap={6} style={{ alignItems: 'center' }}>
                    <View style={{ width: 8, height: 8, borderRadius: 4, backgroundColor: it.tone }} />
                    <Text style={[T.body, { color: t.text, fontWeight: '600', flexShrink: 1 }]}>{it.title}</Text>
                  </Row>
                  <Caption style={{ marginTop: 2 }}>{clock(it.atS)}{it.sub ? ` · ${it.sub}` : ''}</Caption>
                </View>
                <View style={{ alignItems: 'flex-end', gap: 4, flexShrink: 0 }}>
                  {it.value ? <Text style={[T.label, { color: t.text, fontVariant: ['tabular-nums'] }]}>{it.value}</Text> : null}
                  {it.counts ? <Pill label="Counts" color={t.good} /> : null}
                </View>
              </Row>
            </View>
          ))}
        </Card>

        {/* ---- the 65-minute measurement(s) ----------------------------- */}
        {rest.readings65.length ? (
          <SectionHeader title={rest.readings65.length === 1 ? 'How the 65-minute reading works' : 'The 65-minute measurements'} />
        ) : null}
        {rest.readings65.map((r, i) => (
          <Card key={`w${i}`}>
            <Pressable onPress={() => setOpen(open === i ? -1 : i)} accessibilityRole="button"
              accessibilityLabel={`${reading65Title(r)}, ${clock(r.atS)}. Tap for the workings.`}>
              <Row style={{ justifyContent: 'space-between' }}>
                <Text style={[T.body, { color: t.text, fontWeight: '600', flexShrink: 1 }]}>{reading65Title(r)}</Text>
                <Caption>{clock(r.atS)}</Caption>
              </Row>
            </Pressable>
            {open === i ? <Workings r={r} /> : null}
          </Card>
        ))}

        {/* ---- the curve ------------------------------------------------ */}
        {first70.length >= 2 && main ? (
          <>
            <SectionHeader title="The first 70 minutes" />
            <Card>
              <MeasuredWidth estimate={chartW}>
                {(w) => (
                  <RestCurveChart
                    points={first70}
                    width={w}
                    height={L.chart.restCurve}
                    axisFont={L.chart.tickFont}
                    xMax={70}
                    xUnit="min"
                    rangeFromX={OCV_WINDOWS_MIN[0][0]}
                    bands={OCV_WINDOWS_MIN.map(([a, b], k) => ({
                      x0: a, x1: b, v: main.windows ? main.windows[k] : null, label: `V${k}`,
                    }))}
                    lines={[
                      ...(main.volts != null ? [{ v: main.volts, color: t.watch, label: '65-min reading', dashed: true }] : []),
                      ...(best && best.kind === 'direct' ? [{ v: best.volts, color: t.good, label: 'The reading that counts' }] : []),
                    ]}
                  />
                )}
              </MeasuredWidth>
              <Caption style={{ marginTop: space.sm }}>
                The shaded bands are the three 20-minute averages the board takes; the first five minutes are skipped
                while the surface charge collapses. Minutes count from {clock(main.startS)}.
              </Caption>
            </Card>
          </>
        ) : null}
        {rest.hasLog && whole.length >= 2 && wholeSpanH > 70 / 60 ? (
          <>
            <SectionHeader title="The whole rest" />
            <Card>
              <MeasuredWidth estimate={chartW}>
                {(w) => (
                  <RestCurveChart
                    points={whole}
                    width={w}
                    height={L.chart.restCurve}
                    axisFont={L.chart.tickFont}
                    xMax={wholeSpanH}
                    xUnit="h"
                    rangeFromX={rest.engineOff ? 10 / 60 : 0}
                    marks={[
                      ...rest.readings65.filter((r) => r.volts != null && r.aligned !== false)
                        .map((r) => ({ x: (r.atS - rest.startS) / 3600, v: r.volts!, color: t.watch })),
                      ...rest.direct.filter((d) => d.atS >= rest.startS)
                        .map((d) => ({ x: (d.atS - rest.startS) / 3600, v: d.volts, color: t.good })),
                    ]}
                    ticks={rest.loads.map((l) => ({ x: (l.atS - rest.startS) / 3600, color: t.bad }))}
                    lines={[
                      ...(main?.volts != null ? [{ v: main.volts, color: t.watch, label: '65-min reading', dashed: true }] : []),
                      ...(ema ? [{ v: ema.volts, color: t.textDim, label: 'Tracking average', dashed: true }] : []),
                      ...(best && best.kind === 'direct' ? [{ v: best.volts, color: t.good, label: 'The reading that counts' }] : []),
                    ]}
                  />
                )}
              </MeasuredWidth>
              <Caption style={{ marginTop: space.sm }}>
                Hours since the engine stopped{rest.engineOff ? '' : ' (the log on this phone starts partway through)'}.
                Part of the slide is the battery settling, part the car's own draw, and part the engine bay cooling.
              </Caption>
            </Card>
          </>
        ) : null}

        {/* ---- other methods, on THIS rest ------------------------------ */}
        {stretch.length >= 20 && stretchExcluded ? (
          <Card>
            <Caption>Other ways to predict it</Caption>
            <Caption style={{ marginTop: space.xs, color: t.watch }}>
              {`Withheld: this rest is ${stretchExcluded}, so no open-circuit voltage is estimated from it.`}
            </Caption>
          </Card>
        ) : stretch.length >= 20 ? (
          <MethodComparison
            title="Other ways to predict it"
            methods={ocvMethods(stretch, { ongoing: restLive, ...qctx })}
            hint={`Each predicts the voltage 12 hours after ${rest.engineOff ? 'the engine stopped' : 'the log on this phone began (the engine stop was not seen, so every time here is counted from the first logged reading)'} - at 25 °C, except the CDR row as specified and the raw measured row, which are raw terminal volts - from the ${stretch.length} logged readings since ${clock(rest.startS)}. Loads and the 30 minutes after each are left out. Tap a row for what it assumes.`}
          />
        ) : null}

        {/* ---- checks --------------------------------------------------- */}
        {rest.notes.length ? (
          <>
            <SectionHeader title="Notes" />
            <Card>
              {rest.notes.map((n, i) => (
                <Caption key={i} style={{ marginTop: i ? space.sm : 0 }}>{n}</Caption>
              ))}
            </Card>
          </>
        ) : null}
      </ScrollView>
    </Screen>
  );
}

/** Under the two-way panel: when the average was read, what disturbed it, and the gap between the two. */
function emaHint(r65: Reading65 | null, ema: ReturnType<typeof restEma>): string {
  if (!ema) return 'No tracking average: this phone holds no quiet logged readings for this rest.';
  const parts = [`The tracking average is as of ${clock(ema.atS)}, ${hoursText(ema.parkedS)} after the engine stopped`];
  if (ema.restarts) parts.push(`started again at ${clock(ema.sinceS)} after a wake-up too big to pause across`);
  else if (ema.paused) parts.push(`paused across ${ema.paused === 1 ? 'one short wake-up' : `${ema.paused} short wake-ups`}`);
  let s = parts.join('; ') + '.';
  if (r65?.volts != null) {
    const mv = (ema.volts - r65.volts) * 1000;
    s += ` It reads ${Math.abs(mv).toFixed(0)} mV ${mv < 0 ? 'below' : 'above'} the 65-minute reading.`;
  }
  return s + ' Tap a row for how each is worked out.';
}

/** One 65-minute reading's workings: the three windows, the steps, the verdict. */
function Workings({ r }: { r: Reading65 }) {
  const t = useTheme();
  const w = r.windows;
  const lw = r.logWindows;
  const showLog = r.source === 'board' && lw != null;
  const d1 = w ? (w[1] - w[0]) * 1000 : null;
  const d2 = w ? (w[2] - w[1]) * 1000 : null;
  const k = d1 != null && d2 != null && Math.abs(d1) > 1e-9 ? Math.abs(d2) / Math.abs(d1) : null;
  return (
    <View style={{ marginTop: space.sm, padding: 10, borderRadius: radius.md, backgroundColor: t.surfaceAlt }}>
      {w ? (
        <>
          <Row style={{ justifyContent: 'space-between' }}>
            <Caption style={{ flex: 1 }}>Window</Caption>
            <Caption style={{ width: 70, textAlign: 'right' }}>{r.source === 'board' ? 'Board' : 'Log'}</Caption>
            {showLog ? <Caption style={{ width: 70, textAlign: 'right' }}>Log</Caption> : null}
          </Row>
          {w.map((v, i) => (
            <Row key={i} style={{ justifyContent: 'space-between', marginTop: 2 }}>
              <Body dim style={{ flex: 1 }}>{`V${i} · ${OCV_WINDOWS_MIN[i][0]}–${OCV_WINDOWS_MIN[i][1]} min`}</Body>
              <Body style={{ width: 70, textAlign: 'right', fontVariant: ['tabular-nums'] }}>{v.toFixed(4)}</Body>
              {showLog ? <Body dim style={{ width: 70, textAlign: 'right', fontVariant: ['tabular-nums'] }}>{lw![i].toFixed(4)}</Body> : null}
            </Row>
          ))}
          <Caption style={{ marginTop: space.sm }}>
            {`Steps ${fmtMv(d1!)}, then ${fmtMv(d2!)}`}
            {k != null ? ` · the second is ${k.toFixed(2)} of the first` : ''}
          </Caption>
        </>
      ) : (
        <Caption>The board did not send its window averages for this reading (firmware before 0.22).</Caption>
      )}
      <Caption style={{ marginTop: space.sm, color: t.text }}>{verdictText(r, k)}</Caption>
      {r.todayVerdict?.kind === 'refused' && r.verdict && r.verdict.kind !== 'refused' ? (
        <Caption style={{ marginTop: space.xs, color: t.watch }}>
          {`Today's firmware would refuse this one: ${REFUSAL_TEXT[r.todayVerdict.why]}.`}
        </Caption>
      ) : null}
      {r.source === 'board' && r.aligned === false ? (
        <Caption style={{ marginTop: space.xs, color: t.watch }}>
          Its times do not line up with the board's own log, so the log cannot check it.
        </Caption>
      ) : null}
      {r.windowsAgree === true ? (
        <Caption style={{ marginTop: space.xs }}>The logged readings give the same windows to within 3 mV.</Caption>
      ) : null}
    </View>
  );
}

function fmtMv(mv: number): string {
  return `${mv > 0 ? '+' : ''}${mv.toFixed(1)} mV`;
}

function reading65Title(r: Reading65): string {
  if (r.source === 'board') {
    if (r.verdict?.kind === 'settled') return 'Board · 65-min reading (settled)';
    if (r.verdict?.kind === 'fitted') return 'Board · 65-min prediction';
    return 'Board · 65-min reading';
  }
  if (r.boardFate === 'refused') return 'Board measured, published nothing';
  if (r.volts == null) return 'No 65-min reading';
  return 'Rebuilt from the log · 65-min';
}

function reading65Sub(r: Reading65, tempValidAt: (epochS: number, tempC: number | null) => boolean): string | null {
  if (r.source === 'board') {
    const parts: string[] = [];
    // B5.4 (D9): judged at the reading's own time; a temperature that is not a measurement is said as such.
    const tt = measuredTempText(r.tempC, r.tempC != null && tempValidAt(r.atS, r.tempC));
    if (tt) parts.push(tt);
    if (r.aligned === false) parts.push('does not line up with the log');
    return parts.length ? parts.join(' · ') : null;
  }
  if (r.boardFate === 'refused') return 'its rules turned this curve down';
  if (r.verdict?.kind === 'refused') return REFUSAL_TEXT[r.verdict.why];
  return 'the board\'s own result is not on this phone';
}

function verdictText(r: Reading65, k: number | null): string {
  const v: Verdict | null = r.verdict;
  const lead = r.boardFate === 'refused'
    ? 'The board ran this measurement and published nothing. From the logged readings: '
    : '';
  if (!v) return 'The board did not say which method it used.';
  return capitalise(verdictBody(r, v, k, lead));
}

function capitalise(s: string): string { return s.charAt(0).toUpperCase() + s.slice(1); }

function verdictBody(r: Reading65, v: Verdict, k: number | null, lead: string): string {
  if (v.kind === 'settled') {
    return `${lead}both steps were under 4 mV and not speeding up - the battery had stopped moving - so ${r.source === 'board' ? 'the board took' : 'it would take'} V2, `
      + `${v.volts.toFixed(3)} V, as the resting voltage. A measurement at 65 minutes, not a prediction.`
      + (r.boardFate === 'refused' ? ' The board averages every reading at full resolution where the log keeps one every 10 s, and on its numbers this one did not pass.' : '');
  }
  if (v.kind === 'fitted') {
    return `${lead}the steps were shrinking${k != null ? ` (${k.toFixed(2)}, under the ${OCV_MAX_DECAY_RATIO.toFixed(2)} the board requires)` : ''}, `
      + `so it solves for where the curve is heading: (V0·V2 − V1²) / (V0 − 2·V1 + V2) = ${v.volts.toFixed(3)} V.`;
  }
  return `${lead}no reading - ${REFUSAL_TEXT[v.why]}.`;
}

/** "11 h after the engine stopped" / "after 4.5 h at rest". */
function whenText(d: DirectReading, engineOff: boolean): string {
  if (d.parkedS != null) return `${engineOff ? '' : 'more than '}${hoursText(d.parkedS)} after the engine stopped`;
  return `after ${hoursText(d.quietS ?? 0)} at rest`;
}

function directTitle(d: DirectReading): string {
  switch (d.kind) {
    case 'board-12h': return 'Board · after a 12-hour rest';
    case 'latest': return 'From the log · latest quiet reading';
    case 'at-12h': return 'From the log · 12 hours parked';
    case 'phone': return 'Phone · while connected';
  }
}

/** Every n-th row, keeping the last, so a 15-hour rest draws in a few hundred points. */
function stride<T>(rows: T[], max: number): T[] {
  if (rows.length <= max) return rows;
  const step = Math.ceil(rows.length / max);
  const out = rows.filter((_, i) => i % step === 0);
  if (out[out.length - 1] !== rows[rows.length - 1]) out.push(rows[rows.length - 1]);
  return out;
}
