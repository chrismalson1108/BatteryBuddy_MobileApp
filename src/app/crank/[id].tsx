import React, { useEffect, useRef, useState } from 'react';
import { ScrollView, View, Text, Alert } from 'react-native';
import { useLocalSearchParams, useNavigation } from 'expo-router';

import * as DB from '../../db';
import { markCrankContext, markFrozenTemps } from '../../lib/tempHealth';
import { deviceTimeline, pooledSeq } from '../../state/fleetHealth';
import { fetchCloudWaveform } from '../../lib/sync';
import { resolveCrankTrace } from '../../lib/crankTrace';
import { useApp } from '../../state/store';
import { summaryForBoard } from '../../state/fleetSort';
import { loadPastBatteries } from '../../lib/pastBatteries';
import type { RestedAnchor } from '../../domain/sohEstimation';
import { exportCrank } from '../../lib/export';
import { logError } from '../../lib/eventLog';
import { CFlag, Chemistry, type CrankEvent, type WaveformPoint } from '../../device/contract';
import {
  CDR_CHECKED_MIN_C, CRANK_R_UNCERTAINTY, displaySoh, internalResistance, loadedStart, measurementRefusal, measurementRefusalHint, notAStart, NOT_A_START_TEXT,
  partlyRecorded, PARTLY_RECORDED_TEXT, resistanceAt25C_Cdr, restedAnchorBefore, type GradedCrank, type MeasurementRefusal } from '../../domain/estimation';
import { crankQuality, crankVerdict, isWeakCrank, unjudgedDipV } from '../../domain/crankQuality';
import { CRANK_FLOOR_V } from '../../domain/chemistry';
import { crankRTerms, impliedCcaRange } from '../../domain/bands';
import { CCA_DERATE } from '../../domain/sohReference';
import { qualify, type Qualified } from '../../domain/qualifier';
import { tierWord } from '../../domain/socCharge';
import { crankRRefusal } from '../../domain/crankRRefusal';
import {
  crankFormula, crankShown, crankTierHint, healthUseText, loadedStartText, r25Temperature, restUncertainText, SHOW_SHUNT_CAVEAT,
} from '../../domain/crankShown';
import { crankCcaShown, crankDqExcludedBy, crankRExcludedBy, crankRExclusionText, dqWindowWords } from '../../domain/history';
import { LAG_MIN_HISTORY_S, LAG_RESTART_GAP_S, LAG_TEMP_CAPTION, LAG_TEMP_LABEL, lagTempDetail, type LagResult } from '../../domain/batteryTemp';
import { Body, Button, Caption, Card, Columns, Divider, Heading, KeyValue, Pill, Row, Screen, Skeleton, Stat } from '../../ui/components';
import { CrankWaveformChart } from '../../ui/charts';
import { space, textOn, type as T, useTheme } from '../../ui/theme';
import { contentStyle, MEASURE, useLayout } from '../../ui/layout';
import { MeasuredWidth } from '../../ui/measure';
import { fmtWhen } from '../../ui/format';
import { startVerdict } from '../../ui/startVerdict';
import { crankSummary } from '../../ui/chartA11y';
import { StartSection } from '../../ui/start/StartSection';
import { dipLine, judgedFor, NO_PAIR_FORMULA_CAPTION, sameInstantFor, startSentence, type StartFacts } from '../../ui/start/startGraph';
import { crankIdentityText } from '../../domain/crankKey';
import { rest8hFromFlags } from '../../device/codec';

export default function CrankDetailScreen() {
  const { id, vehicle, battery } = useLocalSearchParams<{ id: string; vehicle?: string; battery?: string }>();
  const [deviceId, seqStr] = (id ?? '').split(':');
  const seq = Number(seqStr);
  const t = useTheme();
  // E46: the layout from the measured root (useLayout), where the window width was read; widths come from it.
  const L = useLayout();
  // E46 spec A.8.3, copy row 2: the title is "Engine start" whichever of this and the stack's own option lands first.
  const nav = useNavigation();
  useEffect(() => { nav?.setOptions?.({ title: 'Engine start' }); }, [nav]);
  // ⚠️ ONLY THE BOARD THIS CRANK IS FROM. Whatever is connected would otherwise be asked for this seq, and a different board's
  // crank of the same number would be saved as this one's trace, then pushed.
  const connected = useApp((s) => s.transport);
  const activeDeviceId = useApp((s) => s.activeDeviceId);
  const transport = activeDeviceId === deviceId ? connected : null;
  // The exported files name the vehicle, so a CSV that has left the phone still
  // says which car it came from. Falls back to the device id.
  const fleet = useApp((s) => s.fleet);
  // The vehicle it was opened from when there is one: a board that has moved on has starts graded by each car's own anchors.
  const summary = fleet.find((f) => f.vehicle.id === vehicle) ?? summaryForBoard(fleet, deviceId);
  const summaryName = summary?.vehicle.name ?? deviceId;
  const earlier = summary?.earlierBoards?.find((b) => b.deviceId === deviceId && deviceId !== summary?.device?.device_id) ?? null;
  // ⚠️ E45 A3 review S7: A START OF AN EARLIER BATTERY IS GRADED AS THAT BATTERY'S (opened from the start history with
  // `battery`): its chemistry and its own anchors, cut to its span (lib/pastBatteries) - the anchors the history chart
  // plotted it with. The current battery's would refuse some it plotted (cfae #32, #35, 441d #23). Until they are read
  // (or if they cannot be), the current battery's, as before.
  const pastId = battery && summary?.battery && battery !== summary.battery.id ? battery : null;
  const [pastGrade, setPastGrade] = useState<{ chemistry: Chemistry; anchors: RestedAnchor[] } | null>(null);
  const summaryKey = `${summary?.vehicle.id ?? ''}|${summary?.battery?.id ?? ''}|${summary?.device?.device_id ?? ''}`;
  useEffect(() => {
    let cancelled = false;
    setPastGrade(null);
    if (!pastId || !summary?.battery || !summary.device) return undefined;
    loadPastBatteries({
      vehicleId: summary.vehicle.id, deviceId: summary.device.device_id, currentBatteryId: summary.battery.id,
      earlierBoards: summary.earlierBoards ?? [], onlyBatteryId: pastId,
    }).then((r) => {
      const p = r?.past.find((x) => x.battery.id === pastId);
      if (!cancelled && p) setPastGrade({ chemistry: (p.battery.chemistry ?? Chemistry.Flooded) as Chemistry, anchors: p.anchors });
    }).catch(() => {});
    return () => { cancelled = true; };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [pastId, summaryKey]);
  const chem = (pastGrade?.chemistry ?? earlier?.chemistry ?? summary?.battery?.chemistry ?? Chemistry.Flooded) as Chemistry;
  // Every board's, on a merged vehicle (fleetHealth): the store grades the start with these too.
  const crankAnchors = pastGrade ? pastGrade.anchors : summary?.crankAnchors;

  const [event, setEvent] = useState<GradedCrank | null>(null);
  // Plan B4.2 (PRE-4, TEM-9): the gate's verdict on this crank, graded exactly as the health figure
  // grades it (its marks and the store's rested anchors), and the lagged board temperature beside the
  // board's own - side by side only, never used (D50).
  const [refusal, setRefusal] = useState<MeasurementRefusal | null | undefined>(undefined);
  const [lag, setLag] = useState<LagResult | null>(null);
  const [wave, setWave] = useState<WaveformPoint[] | null>(null);
  // true while the first read runs; 'failed' when a read threw (E46 A.6). No new hook: the failed state widens this one.
  const [loading, setLoading] = useState<boolean | 'failed'>(true);
  const [exporting, setExporting] = useState(false);
  const [note, setNote] = useState<string | null>(null);
  // The data-quality marks could not be read (markCrankContext threw): fail closed - no R, R tier or CCA.
  const [marksFailed, setMarksFailed] = useState(false);

  // ⚠️ WHICH CRANK HAD A MONITOR DOWNLOAD START AND NOT RETURN A TRACE. A
  // link drop cancels the run that was downloading (its error goes with it)
  // and the re-run has no transport, so only something that outlives a run
  // can stop that re-run claiming the trace was never captured (W2-062).
  // Keyed by crank so opening another one does not inherit it; cleared as
  // soon as any run gets the trace.
  const unfinishedFetch = useRef<string | null>(null);

  // ⚠️ `transport` STAYS IN THE DEPS ON PURPOSE: connecting while a trace-less
  // crank is open should fetch it. What it must not do is let an older run
  // finish last. Before the `cancelled` guard, a link drop mid-transfer re-ran
  // this with no transport, which wrote "recorded before the app connected",
  // and then the first run's rejection landed on top - or a late success
  // overwrote a newer screen. Every setState is now gated on the run still
  // being current, the spinner only shows while there is nothing to show (a
  // reconnect no longer blanks a loaded screen), and the note is cleared at
  // the start of each run so a successful refetch does not keep a stale one
  // (W2-062).
  useEffect(() => {
    let cancelled = false;
    const key = `${deviceId}:${seq}`;
    (async () => {
      setNote(null);
      if (!event) setLoading(true);
      let failed = false;
      try {
        const raw = await DB.getCrank(deviceId, seq);
        // The same frozen-sensor check every other surface applies (tempHealth.ts):
        // no CCA and no "board at N C" from a temperature that was stuck.
        const frozen = raw ? (await markFrozenTemps(deviceId, [raw]))[0] : raw;
        // And the marks the health gate reads (data quality, the pre-crank
        // temperature, the rest class), so the refusal shown is the gate's own.
        let e: GradedCrank | null = frozen ?? null;
        let marksUnread = false;
        if (frozen) {
          // With the device's timeline and EVERY crank of the device as the rest evidence, exactly as
          // fleetHealth marks it (B4.2 review): the verdict is cached for the session and the headline reuses it.
          try {
            const timeline = await deviceTimeline(deviceId, Math.floor(Date.now() / 1000));
            const deviceCranks = (await DB.listCranks(deviceId, 100_000)).map((c) => ({ seq: c.seq, epochS: c.epochS }));
            e = (await markCrankContext(deviceId, [frozen], { timeline, deviceCranks }))[0];
          } catch { e = frozen; marksUnread = true; }
        }
        if (cancelled) return;
        // ⚠️ AN UNMARKED CRANK HAS NO dqKinds, SO IT WOULD PASS EVERY WINDOW CHECK (B4.2 review round 5):
        // the crank_r exclusion and the gate's dq refusal both failed open on a marking failure.
        setMarksFailed(marksUnread);
        setEvent(e);
        const r = await resolveCrankTrace({
          seq,
          // The monitor knows a re-keyed start by its own number; null if a later start now holds it.
          boardSeq: await DB.traceBoardSeq(deviceId, seq),
          event: e,
          getLocal: () => DB.getWaveform(deviceId, seq),
          fetchCloud: () => fetchCloudWaveform(deviceId, seq),
          saveLocal: (w) => DB.saveWaveform(deviceId, seq, w),
          transport,
          interrupted: unfinishedFetch.current === key,
          onTransportFetch: () => { unfinishedFetch.current = key; },
        });
        // Even a superseded run that got the trace has saved it locally.
        if (r.wave?.length && unfinishedFetch.current === key) unfinishedFetch.current = null;
        if (cancelled) return;
        setWave(r.wave);
        setNote(r.note);
      } catch (e) {
        // ⚠️ A READ THAT THREW IS NOT A START THAT DOES NOT EXIST (E46 A.6). It used to fall through to "not found".
        // A start already on screen stays there; 'failed' only replaces the screen when nothing was ever read.
        failed = true;
        logError(e, { category: 'app', severity: 'warning', code: 'crank.load_failed', deviceId, message: 'An engine start could not be loaded' });
      } finally {
        if (!cancelled) setLoading(failed ? 'failed' : false);
      }
    })();
    return () => { cancelled = true; };
    // `event` is read only to decide whether to show the spinner; re-running
    // when it is set would loop.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [deviceId, seq, transport]);

  // The gate's verdict, once the crank is read (and again when the battery's
  // chemistry or the store's anchors change) - kept out of the effect above so
  // a fleet refresh never re-runs a trace download.
  useEffect(() => {
    if (!event) return;
    setRefusal(measurementRefusal(event, chem, restedAnchorBefore(crankAnchors ?? [], event.epochS)));
  }, [event, chem, crankAnchors]);

  // The lagged temperature, keyed on the crank's time only (B4.2 review round 4): `crankAnchors` is a
  // new array on every fleet rebuild, and re-reading ~6.5 h of samples and every annotation on each
  // sync bought nothing - the lag depends on the log before this start, not on the anchors.
  const lagEpochS = event?.epochS ?? null;
  useEffect(() => {
    let cancelled = false;
    (async () => {
      if (lagEpochS == null) { setLag(null); return; }
      try {
        // Enough log for the filter's 2-tau history and a restart gap before it.
        const rows = await DB.listSamples(deviceId, lagEpochS - LAG_MIN_HISTORY_S - LAG_RESTART_GAP_S, lagEpochS + 60);
        const anns = await DB.listAnnotations(deviceId);
        if (!cancelled) setLag(lagTempDetail(rows, lagEpochS, anns, { deviceId }));
      } catch { if (!cancelled) setLag(null); }
    })();
    return () => { cancelled = true; };
  }, [lagEpochS, seq, deviceId]);

  if (loading === true) {
    // E46 A.6: the frame at once, with a static placeholder where the summary and the graph will be.
    return (
      <Screen>
        <ScrollView contentContainerStyle={[contentStyle(L, 'detail'), { paddingTop: L.pad, paddingBottom: 60, gap: L.gap }]}>
          <Card testID="crank-loading">
            <View style={{ gap: space.md }} accessibilityLabel="Loading this start">
              <Skeleton height={22} width="60%" />
              <Skeleton height={L.chart.crankVoltage + L.chart.crankGap + L.chart.crankCurrent} />
            </View>
          </Card>
        </ScrollView>
      </Screen>
    );
  }
  if (!event) {
    if (loading === 'failed') {
      return <Screen><View testID="crank-failed" style={{ padding: space.xl }}><Body dim>{"Couldn't load this start."}</Body></View></Screen>;
    }
    return <Screen><View style={{ padding: space.xl }}><Body dim>Crank event not found.</Body></View></Screen>;
  }

  const doExport = async () => {
    if (!event || !wave?.length) return;
    setExporting(true);
    try {
      // The device too (B4.5 hand-off), so the CSV blanks r_int inside a GROUND_TEST / RAIL / BOOT_BURST /
      // BENCH / INSTALL_CHANGE window as this screen withholds R there.
      await exportCrank(event, wave, summaryName, deviceId);
    } catch (e: any) {
      Alert.alert('Export failed', e?.message ?? String(e));
    } finally {
      setExporting(false);
    }
  };

  const r = internalResistance(event);

  // ⚠️ A PARTLY RECORDED RECORD (partlyRecorded): the monitor missed part of the event, so its rest, dip and
  // current are not the start's (1c8f5733cfae #13, 2026-11-10 15:50: "rest" 11.44 V and a "dip" of 11.38 V,
  // read part-way through a starter-size draw 2.25 s after #12). The figures stay, so the record can be read;
  // each is marked, nothing is derived from them, and the waveform is still drawn.
  const partial = partlyRecorded(event);
  const partialMark = partial ? 'not this start\'s - partly recorded' : null;
  // No resistance is taken at all: the record is not a start, or not all of one.
  const noR = notAStart(event) || partial;

  // ⚠️ THE SUSTAINED CRANKING VOLTAGE, NOT Vmin. The 9.6 V load-test floor is a
  // SUSTAINED criterion, and every healthy vehicle breaches it for a few
  // milliseconds during locked-rotor inrush - one real crank here touched
  // 6.15 V while averaging 9.77 V once the starter was turning. Judging a
  // battery on the instantaneous minimum condemns good ones.
  // crankQuality's window (INRUSH_MS after the dip, up to the catch), the one isWeakCrank and the health factor
  // "Cranking voltage" judge, so the figure the factor quotes is the one this screen shows (E46 D1 review: this was
  // an inline copy with its own literal 50 ms).
  // Not from a partly recorded record: its trace starts part-way through the event (isWeakCrank gives no verdict).
  const quality = partial ? null : crankQuality(event, wave);
  const sustained = quality?.sustained ?? null;
  const crankTrough = quality?.trough ?? null;
  // ⚠️ THE FLOOR IS A SUSTAINED CRITERION AND vMin IS AN INSTANT. Judging on the
  // instantaneous minimum condemns healthy batteries: locked-rotor inrush lasts
  // ~16 ms and takes every vehicle below 9.6 V.
  //
  // ⚠️ AND THE `?? event.vMin` FALLBACK THAT USED TO BE HERE WAS THE EXACT THING
  // isWeakCrank's own header forbids: "callers must not fall back to vMin". With
  // no waveform there is no verdict, and the honest output is silence - not the
  // number we already know is wrong 10 times out of 10. One definition, asked
  // of one function; __tests__/weakVerdictOneDefinition.test.ts holds the line.
  const weak = isWeakCrank(event, wave);
  const noStart = (event.flags & CFlag.NO_START) !== 0;
  const restUncertain = (event.flags & CFlag.REST_UNCERTAIN) !== 0;
  const clipped = (event.flags & CFlag.CURRENT_CLIPPED) !== 0;
  // ⚠️ A FLAGGED CRANK MUST NOT PUBLISH A RESISTANCE OR A CCA. The firmware
  // already knows these readings are unsound - REST_UNCERTAIN means the
  // baseline was not a rest, NO_START means the starter turned and the engine
  // never caught - and `computeSoh` has always excluded them from health
  // (estimation.ts). This screen rendered them anyway, so the other board in
  // the fleet shows CCAs of 100-183 and 32-60 mOhm on ten events the board had
  // already condemned. A CCA of 100 reads as a dead battery to the person
  // holding the phone, and it is not a measurement of anything.
  //
  // The arithmetic still renders, because seeing WHICH input was bad is the
  // useful part; only the result is withheld.
  // ⚠️ E34 (Chris, 2026-11-11): A LOADED START IS SOUND. Its REST_UNCERTAIN came from a steady load before the
  // starter and nothing else (sohEstimation.loadedStart: more than 120 s after the previous start, more than 120 s
  // after a boot, and more than 5 A already flowing by the board's own r_int), so its R is taken from the change in
  // current and shown. Every other REST_UNCERTAIN start - a re-crank, a fresh boot, an unknown uptime - is not.
  const loaded = loadedStart(event);
  const sound = (!restUncertain || loaded) && !noStart;
  // ⚠️ NO TEMPERATURE, NO CCA. This used `event.tempC ?? 25`, so a crank the
  // board recorded without a temperature (TEMP_VALID clear - a sensor that
  // never answered this boot) was corrected as if it were 25 C, when the real
  // correction to the -18 C rating point can be 1.55x in the cold. Health
  // grading already refuses such a crank (isMeasurementGrade); this screen now
  // withholds the CCA for the same reason instead of inventing the input
  // (W2-091). The resistance itself is a measurement and still shows.
  //
  // ⚠️ AND THE CCA IS A RANGE, ONLY FROM A START THE HEALTH GATE ADMITS (plan
  // B4.2 PRE-4, D49). It was one number - ccaFromResistance at the 0.42 rule
  // of thumb - beside a "% easier than -18 °C" line from a different curve.
  // Now: 5.4 V x d / R25 on the CDR curve for the rule-of-thumb derate d in
  // 0.35-0.50 (bands.impliedCcaRange), and nothing from a refused start.
  const admitted = refusal === null;
  // ⚠️ D20 / D40 (B4.2 review round 4): a start inside a window that excludes crank resistance (the 10-18
  // ground test on 733a #85-94, an installation change, a rail, a boot burst, the bench) gets no R, no R
  // tier and no CCA - whatever the gate's FIRST refusal is (a frozen temperature comes before the setup) -
  // and says which window, as the archive's crank file blanks its R (export.rIntExclusions).
  const rExcluded = crankRExcludedBy(event.dqKinds);
  const rExclusionText = crankRExclusionText(event.dqKinds);
  // And a temperature inside a window that excludes temperature (a boot burst, interleaved streams, the
  // bench, as well as the temperature faults markFrozenTemps already marks) is not printed as one.
  const tempExcluded = crankDqExcludedBy(event.dqKinds, 'temperature');
  const tempShown = event.tempFrozen || tempExcluded.length || marksFailed ? null : event.tempC;
  // B5.4 (D6): a window that excludes CURRENT (the ground test, an installation change, a rail, a boot burst,
  // interleaved streams, the bench) marks every current figure here as not a measurement, as GROUND_TEST excludes
  // current as well as crank R (733a #85, #90). The figures stay, so the workings can be read; each says so.
  const currentExcluded = crankDqExcludedBy(event.dqKinds, 'current');
  const currentMark = currentExcluded.length ? `not a measurement (${dqWindowWords(currentExcluded)} window)`
    : marksFailed ? 'not graded: data-quality marks unread' : null;
  // ⚠️ AND NONE FROM A CLIPPED START (review round 5 note), as the archive blanks it (export.rIntExclusions
  // 'current-clipped'): the current is understated, so the R is not a measurement, only an upper bound. Nor
  // from a start whose data-quality marks could not be read (marksFailed): its windows are unknown.
  // B5.4 review round 1: ONE RULE (crankRRefusal), shared with the vehicle card, the history list and the methods
  // panels - which also withholds R inside a window that excludes this start's CURRENT (INTERLEAVED): R divides by
  // the current this screen marks "not a measurement", so it cannot carry a tier either.
  const rRefusal = crankRRefusal(event, { marksFailed });
  const rCurrentExcluded = !rExcluded.length && currentExcluded.length > 0;
  const rShown = r && sound && !rExcluded.length && !clipped && !marksFailed && rRefusal == null ? r : null;
  // E34: R normalised to 25 °C is shown wherever R is and the temperature is a measurement - the same measurement on
  // the CDR curve, not a health figure (the vehicle screen's temperature panel gives it the same way), so a start
  // refused only for its charge has one. Only the CCA below, which reads R as cranking ability, waits for the gate.
  // ⚠️ PR #118 REVIEW 118-1: "THE TEMPERATURE IS A MEASUREMENT" IS DECIDED BY THE SAME VERDICTS THIS SCREEN PRINTS
  // (crankShown.r25Temperature): its temperature refusal, the gate's temperature checks, the stuck / excluded marks.
  // It read `tempShown` alone, so a start refused 'temp-implausible' on its first view (its TEMP_INVALID row not yet
  // among the marks) or from the hourly rollups printed an R25 normalised at the temperature it called spurious.
  const r25Temp = r25Temperature(event, refusal, { marksFailed });
  const r25Shown = rShown && r25Temp.tempC != null ? resistanceAt25C_Cdr(rShown, r25Temp.tempC) : null;
  // The CCA's R25: the same figure, from an admitted start only.
  const r25 = admitted ? r25Shown : null;
  const ccaRange = r25 != null ? impliedCcaRange(r25) : null;
  // R in mΩ with its qualifier (crank repeatability and condition; the shunt is unverified: Estimated at best).
  const rQ: Qualified | null = rShown ? (() => { const b = crankRTerms(rShown * 1000); return qualify('r_mohm', rShown * 1000, b.terms, b.caps); })() : null;
  // ⚠️ THE CCA RANGE CARRIES R'S OWN RANGE TOO (B4.2 review round 2), AND THE COLD-CURVE WIDTH (round 3). The
  // derate's spread alone left out the repeatability, condition and unverified-shunt terms that make R Estimated,
  // and the per-crank cold-curve width u_i the history whisker draws for the same start. history.crankCcaShown
  // takes all three; below 21 °C it is shown Rough. R withheld: no range.
  const ccaShown = ccaRange != null ? crankCcaShown({ rOhm: rShown, r25Ohm: r25, tempC: tempShown, rQ }) : null;
  // B5.5 (m1): the current's tier, as the vehicle card and the history list word it (crankShown.currentNote), when
  // the currents are measurements; a marked current already says why it is not, and a "Not a start" current is a fault.
  const currentNote = crankShown(event, { marksFailed }).currentNote;
  const currentTierLine = !currentMark && !noR && !clipped && currentNote
    ? `${currentNote} - all three currents above.` : null;
  const refusalText = refusal ? measurementRefusalHint(refusal).replace(/ Shown so you can see the measurement.*$/, '') : null;
  // E34: the R = dV / dI line as the arithmetic of the R shown, and the current already flowing before the starter
  // where the board's r_int carries it (crankShown.crankFormula).
  const formula = crankFormula(event);
  const loadedText = rShown != null ? loadedStartText(event) : null;
  const restText = restUncertain ? restUncertainText(event) : null;
  // ⚠️ "THE HEALTH FIGURE LEAVES THIS START OUT" ONLY WHEN IT DOES (E34). The provisional figure shown while there
  // is no band reads soft refusals (a re-crank's 'rest-uncertain', 'below-soc-gate'); the sentence says so when this
  // start is one it read. On a merged vehicle an earlier board's starts are pooled under fleetHealth.pooledSeq.
  const prov = summary && displaySoh(summary.soh) == null ? summary.sohProvisional ?? null : null;
  const boardIdx = earlier ? (summary?.earlierBoards ?? []).filter((b) => b.deviceId !== summary?.device?.device_id).findIndex((b) => b.deviceId === deviceId) : -1;
  const healthUse = healthUseText(refusal, boardIdx >= 0 ? pooledSeq(event.seq, boardIdx) : event.seq, prov?.seqs);
  // Why R25 and the CCA are not given, when R is shown but they are not.
  const derivedWhy = rExcluded.length ? 'not from a start whose resistance is excluded'
    : rCurrentExcluded ? 'not from a start whose current is not a measurement'
    : marksFailed ? 'not while this start\'s data-quality marks are unread'
    : clipped ? 'not from a start whose current was clipped'
    : tempShown == null ? 'not without a temperature'
      : refusal === undefined ? '…' : 'not from a start the health figure refuses';
  // Why R25 alone is not given: R's own reasons above when R is not shown, else the temperature's (118-1).
  const r25Why = rShown ? r25Temp.why ?? derivedWhy : derivedWhy;
  // E46 spec A.8.3 / A.5: the summary's sentence, and the start graph's same-instant pair and judged window, from the
  // verdicts above - never a second judgement. The pill stays on isWeakCrank (`weak`); every figure that SAYS what the
  // voltage averaged "while the starter turned the engine" comes from D1's crankVerdict, which is the same isWeakCrank
  // verdict but withholds it on a record with no phase timing.
  // ⚠️ WITHOUT tVminMs AND tCatchMs THE MEAN RUNS TO THE END OF THE TRACE, ALTERNATOR CHARGE INCLUDED (crankQuality.ts,
  // crankVerdict). Printing it as the cranking voltage would be a wrong number that looks right, so the sentence, the
  // judged bracket, the chart's spoken label and the closed Voltage row all read cv.sustained, which is null there.
  const cv = crankVerdict(event, wave);
  const facts: StartFacts = { notAStart: notAStart(event), partial, noStart, weak: cv.weak, sustained: cv.sustained };
  const sentence = startSentence(facts);
  const dip = dipLine(facts, unjudgedDipV(event, wave));
  // ⚠️ NEVER crankFormula(event).atDipA for the pair: with iAtVmin null it is the PEAK current (crankShown.ts).
  const pair = sameInstantFor(event, wave, facts, { formulaRefused: formula == null, currentMark, clipped });
  const judged = judgedFor(event, wave, facts);
  const verdict = startVerdict(event, wave);
  const chartLabel = crankSummary({
    epochS: event.epochS ?? null, vRest: event.vRest, vMin: event.vMin,
    // |iAtVmin| only where the pair is drawn: a current the screen marks "not a measurement" is not spoken as one.
    ampsAtMin: pair.sameInstant ? pair.sameInstant.amps : null,
    sustained: verdict?.word === 'Normal' || verdict?.word === 'Weak' ? cv.sustained : null, verdict: verdict?.word ?? null,
  });
  // Open by default where the sections sit in two columns (expanded); closed rows on a phone and a medium iPad.
  // ⚠️ EXCEPT "How this was measured", which is closed at every width (E46 QA defect 8): open by default it put Vmin,
  // ADC, the CDR temperature curve and the rule-of-thumb derate in the iPad's default view. It is the judges'
  // explanation, so it stays one tap away, never removed.
  const sectionsOpen = L.twoColumn;
  const measuredOpen = false;
  // A closed row still says the bad news (A.2.3), in the colour its figures carry.
  const voltageSummary = partial ? 'Not this start\'s - partly recorded'
    : `Lowest ${event.vMin.toFixed(2)} V${cv.sustained != null ? ` · sustained ${cv.sustained.toFixed(2)} V` : ''}`;
  const currentSummary = currentMark ? `Not a measurement here: ${currentMark}`
    : partial ? 'Not this start\'s - partly recorded'
    : clipped ? 'Clipped - the peak is a lower bound'
    : 'Peak draw, at the dip and peak charge';
  const timingSummary = event.tVminMs == null ? 'Not recorded by this monitor\'s firmware'
    : partial ? 'The times of what was recorded, not of the start'
    : event.tCatchMs != null ? `Engine caught at ${event.tCatchMs} ms`
    : notAStart(event) ? 'Not applicable - this was not a start' : 'No catch - the engine did not start';
  const measuredSummary = noR || !sound || rShown == null ? 'No resistance is taken from this start' : 'Resistance from the voltage drop and the current';
  const measuredWarn = !noR && (!sound || rShown == null);

  return (
    <Screen>
      <ScrollView contentContainerStyle={[contentStyle(L, 'detail'), { paddingTop: L.pad, paddingBottom: 60, gap: L.gap }]}>
        <Card>
          <Row style={{ justifyContent: 'space-between', alignItems: 'flex-start', marginBottom: space.sm }} gap={space.sm}>
            <View style={{ flex: 1, flexShrink: 1 }}>
              <Heading>
                {event.epochS ? fmtWhen(event.epochS, 'full') : crankIdentityText(event)}
              </Heading>
              {/* E46 A.8.3: one sentence from the verdict the pill shows (startSentence), then, beside a Normal or Weak
                  sentence, why a dip under the minimum line is not the verdict. */}
              {sentence ? (
                <Text testID="crank-sentence" maxFontSizeMultiplier={2} style={[T.body, { color: t.text, marginTop: space.xs, maxWidth: MEASURE }]}>
                  {dip ? `${sentence} ${dip}` : sentence}
                </Text>
              ) : null}
              <Caption>{crankIdentityText(event)}{event.tempFrozen ? ' · temperature stuck' : tempExcluded.length ? ' · temperature not a measurement' : marksFailed ? '' : event.tempC != null ? ` · ${event.tempC.toFixed(1)}\u00A0°C` : ''}{rExcluded.length ? ` · ${dqWindowWords(rExcluded)} window` : ''}</Caption>
              {notAStart(event) ? <Caption style={{ marginTop: 4, color: textOn(t, t.bad) }}>{NOT_A_START_TEXT}</Caption>
                : partial ? <Caption style={{ marginTop: 4, color: textOn(t, t.watch) }}>{PARTLY_RECORDED_TEXT}</Caption> : null}
            </View>
            {/* A partly recorded NO_START keeps its red "No start" beside the pill: the board saw no catch, and
                the alert still raises "failed to start" for it. */}
            {notAStart(event) ? <Pill label="Not a start" color={t.bad} />
              : partial ? (noStart
                ? (
                  <View style={{ gap: 4, alignItems: 'flex-end' }}>
                    <Pill label="Partly recorded" color={t.watch} />
                    <Pill label="No start" color={t.bad} />
                  </View>
                )
                : <Pill label="Partly recorded" color={t.watch} />)
              : noStart ? <Pill label="No start" color={t.bad} />
              : weak == null ? null
              : <Pill label={weak ? 'Weak' : 'Normal'} color={weak ? t.watch : t.good} />}
          </Row>

          {/* E46 A.5: voltage over current on one time axis. The same-instant line is the monitor's own pair or
              nothing (sameInstantFor), the bracket the window isWeakCrank judged (judgedFor). Measured width. */}
          <MeasuredWidth estimate={L.innerWidth('detail')} style={{ marginTop: space.sm }}>
            {(w) => (
              <CrankWaveformChart
                layout="stacked"
                points={wave ?? []}
                width={w}
                floorV={CRANK_FLOOR_V}
                axisFont={L.chart.tickFont}
                panelHeights={{ voltage: L.chart.crankVoltage, current: L.chart.crankCurrent, gap: L.chart.crankGap }}
                sameInstant={pair.sameInstant}
                noLineReason={pair.noLineReason}
                judged={judged}
                accessibilityLabel={chartLabel}
              />
            )}
          </MeasuredWidth>
          {note ? <Caption style={{ marginTop: space.sm }}>{note}</Caption> : null}

          {/* ⚠️ THE WAVEFORM IS THE ONLY THING HERE THAT CANNOT BE RE-DERIVED,
              and until now it could not leave the phone at all - the whole-app
              CSV carried crank summaries and nothing else. Two files, because
              they answer different questions: the CSV is the data, the SVG is
              the figure. SVG rather than a screenshot because there is no
              rasteriser in this app and a 390 px phone-width PNG of a chart is
              not something you can put in a report. */}
          <Row gap={space.sm} style={{ marginTop: space.md }}>
            <View style={{ flex: 1 }}>
              <Button
                label={exporting ? 'Exporting…' : 'Share graph and data'}
                variant="secondary"
                loading={exporting}
                disabled={!wave?.length}
                onPress={doExport}
              />
            </View>
          </Row>
          {!wave?.length ? (
            <Caption style={{ marginTop: space.sm }}>
              The waveform has not been downloaded yet, so there is nothing to export. Connect to the monitor and open
              this event again.
            </Caption>
          ) : null}
        </Card>

        {/* E46 A.8.3 order: How this was measured, then Voltage / Current / What happened - closed rows on a phone, the
            two columns open at expanded (Columns keeps one tree, so a resize never closes what was opened).
            ⚠️ THE SPLIT IS BY HEIGHT, NOT BY KIND (QA pass 2): with "How this was measured" alone on the left - closed by
            default, ~100 pt - and Voltage, Current and What happened open on the right (~1,550 pt), the iPad's left half
            was empty for most of the page. Left: How this was measured, Voltage, Current; right: What happened, the
            tallest single section. The phone's order (left, then right) is unchanged. */}
        <Columns testID="crank-sections" splitTestID="crank-columns"
          left={(
            <>
            {/* The measurement, explained. This screen is where a design-review panel will ask "how do you actually know
                that", so it answers. */}
            <StartSection testID="crank-measured-toggle" title="How this was measured" summary={measuredSummary}
              summaryColor={measuredWarn ? textOn(t, t.watch) : undefined} defaultOpen={measuredOpen}>
            <Card>
              {/* ⚠️ E46 A.5 / C.4: A START WHOSE FIRMWARE SAVED NO CURRENT AT THE DIP (iAtVmin null, contract v1) PRINTS NO
                  "SAME INSTANT" ANYWHERE: its R divides by the largest current of the start, a different moment from the
                  dip, so the paragraph does not claim the same conversion for it (the caption under the formula box says
                  what it does use). Every other start keeps the paragraph as it was. */}
              {event.iAtVmin == null ? (
                <Body>
                  The monitor samples terminal voltage and starter current together, on a two-channel 24-bit ADC.
                  Dividing the voltage collapse by the current gives the battery's internal resistance:
                </Body>
              ) : (
                <Body>
                  The monitor samples terminal voltage and starter current <Text style={{ fontWeight: '700' }}>at the same instant</Text> on
                  a two-channel 24-bit ADC. The current below is the one from the very conversion that produced the lowest
                  voltage — not the largest draw of the whole crank, which happened at some other moment and would make this a
                  ratio of two unrelated numbers. Dividing the voltage collapse by the current that caused it gives the
                  battery's internal resistance directly:
                </Body>
              )}
              {partial && !notAStart(event) ? (
                <Caption style={{ marginVertical: space.md, color: textOn(t, t.watch) }}>
                  Not applicable here: the monitor missed part of this event, so the voltage it recorded before and at the
                  lowest point, and the current there, are not this start's. Dividing them would not give this battery's
                  resistance, so none is taken.
                </Caption>
              ) : notAStart(event) ? (
                <Caption style={{ marginVertical: space.md, color: textOn(t, t.bad) }}>
                  {currentMark
                    ? `Not applicable here: at the lowest voltage the current sensor read current flowing INTO the battery (the value is ${currentMark}), which no starter does. Dividing by it would give a resistance a fraction of any real battery's, so none is taken.`
                    : `Not applicable here: at the lowest voltage the current was flowing INTO the battery (${(event.iAtVmin ?? event.iPeak).toFixed(0)} A), which no starter does. Dividing by it would give a resistance a fraction of any real battery's, so none is taken.`}
                </Caption>
              ) : (
                <View style={{ backgroundColor: t.surfaceAlt, borderRadius: 10, padding: space.md, marginVertical: space.md }}>
                  <Text style={[T.mono, { color: t.text, textAlign: 'center' }]}>
                    R = ΔV / ΔI = {(event.vRest - event.vMin).toFixed(3)} V ÷{' '}
                    {currentMark ? '—' : `${(formula?.dI ?? Math.abs(event.iAtVmin ?? event.iPeak)).toFixed(0)} A`} ={' '}
                    <Text style={{ fontWeight: '700' }}>
                      {rShown ? `${(rShown * 1000).toFixed(2)} ± ${(rShown * 1000 * CRANK_R_UNCERTAINTY).toFixed(2)} mΩ` : '—'}
                    </Text>
                  </Text>
                </View>
              )}
              {/* E46 A.8.3: a start whose firmware did not save the current at the lowest voltage (contract v1: iAtVmin
                  null) divides by the largest current of the start instead, and the formula box says so. */}
              {event.iAtVmin == null && !noR ? (
                <Caption testID="crank-no-pair-caption" style={{ marginBottom: space.sm, color: textOn(t, t.watch) }}>{NO_PAIR_FORMULA_CAPTION}</Caption>
              ) : null}
              {/* E34: a loaded start - ΔI is the change from the current already flowing (the board's r_int). */}
              {loadedText && formula?.fromPreload && formula.preloadA != null && !currentMark && !noR ? (
                <Caption style={{ marginBottom: space.sm }}>
                  {`${loadedText} ΔI = ${formula.atDipA.toFixed(1)} A at the dip − ${formula.preloadA.toFixed(1)} A already flowing = ${formula.dI.toFixed(1)} A.`}
                </Caption>
              ) : null}
              {/* E34: any other start whose board r_int carries the pre-crank current (firmware 0.31 and later): the pre-load,
                  and what taking ΔI from it gives - the board's own figure - beside the one resistance the app uses. */}
              {rShown && !loaded && formula?.preloadA != null && formula.boardROhm != null && !currentMark && !noR ? (
                <Caption style={{ marginBottom: space.sm }}>
                  {`About ${formula.preloadA.toFixed(1)} A was already flowing before the starter engaged. This R takes ΔI as the current at the dip, as every start's does; taken from the ${formula.preloadA.toFixed(1)} A instead, ΔI is ${(formula.atDipA - formula.preloadA).toFixed(0)} A and ${formula.dV.toFixed(3)} V ÷ ${(formula.atDipA - formula.preloadA).toFixed(0)} A = ${(formula.boardROhm * 1000).toFixed(2)} mΩ, the monitor's own figure.`}
                </Caption>
              ) : null}
              {rExclusionText && !noR ? (
                <Caption style={{ marginBottom: space.sm, color: textOn(t, t.watch) }}>{rExclusionText}</Caption>
              ) : null}
              {marksFailed && !noR ? (
                <Caption style={{ marginBottom: space.sm, color: textOn(t, t.watch) }}>{MARKS_FAILED_TEXT}</Caption>
              ) : null}
              {rCurrentExcluded && sound && !marksFailed && !noR ? (
                <Caption style={{ marginBottom: space.sm, color: textOn(t, t.watch) }}>
                  {`No resistance from this start: R divides by the current, and its current is not a measurement inside the ${dqWindowWords(currentExcluded)} window.`}
                </Caption>
              ) : null}
              {clipped && sound && !rExcluded.length && !rCurrentExcluded && !noR ? (
                <Caption style={{ marginBottom: space.sm, color: textOn(t, t.watch) }}>{CLIPPED_R_TEXT}</Caption>
              ) : null}
              {/* D49: the "± 5 %" stays until the shunt is checked against a reference; the tier says why it is not narrower.
                  Chris, 2026-10-22: the shunt caveat itself is hidden on the crank screens (crankShown.SHOW_SHUNT_CAVEAT). */}
              {rQ && rQ.tier !== 'withheld' && !noR ? (
                <Caption style={{ marginBottom: space.sm }}>
                  {(crankTierHint(rQ) ? `${tierWord(rQ.tier)}${rQ.reason ? `: ${rQ.reason}` : ''}. ` : '')
                    + `Back-to-back starts repeat to about 1.2 % and conditions move a start about 2.4 %${SHOW_SHUNT_CAVEAT ? '; the ± 5 % stays until the shunt is checked' : ''}.`}
                </Caption>
              ) : null}
              <Caption>
                Sampling the two channels one after the other instead would smear this measurement — the current slews by
                hundreds of amps per millisecond during a crank, so even a small delay between the voltage and current
                samples produces a resistance figure that is mostly timing error.
              </Caption>

              {!sound && !noR ? (
                <Caption style={{ marginTop: space.sm, color: textOn(t, t.watch) }}>
                  No resistance is shown for this start.{' '}
                  {restUncertain
                    ? (restText
                      ? `The board flagged its rest as uncertain. ${restText}`
                      : 'The voltage it would be measured against was not a rest — the battery was still recovering, or the car was drawing current when the starter engaged.')
                    : 'The engine never caught, so this was not a normal start.'}{' '}
                  {healthUse}
                </Caption>
              ) : null}

              {r && sound ? (
                <>
                  <Divider />
                  {/* E34: R normalised to 25 °C on the CDR curve, wherever R is shown and the temperature is a measurement
                      (118-1: by the verdicts this screen prints, crankShown.r25Temperature). */}
                  <KeyValue
                    k="Resistance at 25 °C"
                    v={r25Shown != null
                      ? `${(r25Shown * 1000).toFixed(2)} mΩ (CDR temperature curve${r25Temp.tempC != null && r25Temp.tempC < CDR_CHECKED_MIN_C ? ', not checked against data below 21 °C' : ''})`
                      : r25Why}
                  />
                  <KeyValue
                    k="Implied cranking ability"
                    v={ccaShown != null
                      ? `${Math.floor(ccaShown.lo / 5) * 5}–${Math.ceil(ccaShown.hi / 5) * 5} CCA (≈ ${Math.round(ccaShown.point / 5) * 5} CCA at the ${CCA_DERATE} rule-of-thumb derate) - ${tierWord(ccaShown.tier)}${ccaShown.coldCapped ? ', as below 21 °C the cold curve was never checked against data' : ', as R is'}`
                      : ccaRange != null ? 'not while the resistance\'s own range is withheld'
                      : derivedWhy}
                  />
                  {event.tempFrozen ? (
                    <KeyValue k="Board temperature" v="stuck - the monitor's sensor read one value for hours, so no correction" />
                  ) : tempExcluded.length ? (
                    <KeyValue k="Board temperature" v={`not a measurement here (${dqWindowWords(tempExcluded)}), so no correction`} />
                  ) : marksFailed ? (
                    <KeyValue k="Board temperature" v="not shown: the data-quality marks could not be read" />
                  ) : event.tempC != null ? (
                    <KeyValue k="Board temperature" v={`${event.tempC.toFixed(1)}\u00A0°C (engine-bay air at the monitor)`} />
                  ) : (
                    <Caption style={{ marginTop: space.sm, color: textOn(t, t.watch) }}>
                      The board recorded no temperature for this start, so the resistance cannot be normalised to 25 °C and
                      no CCA is implied. Assuming room temperature could be out by half again in the cold.
                    </Caption>
                  )}
                  {/* TEM-9 / D50: the lagged estimate beside the board's own reading, never used for any figure. */}
                  <KeyValue
                    k={LAG_TEMP_LABEL}
                    v={lag?.tempC != null ? `${lag.tempC.toFixed(1)}\u00A0°C` : lagRefusalText(lag)}
                  />
                  <Caption style={{ marginTop: 2 }}>{LAG_TEMP_CAPTION}</Caption>
                  <Caption style={{ marginTop: space.sm }}>
                    The resistance is normalised to 25 °C on the CDR temperature curve. A new battery with that resistance
                    would be rated in the range shown, from the rule-of-thumb derate of 0.35 to 0.50 across the resistance's
                    own range - an indication, not a load test. The trend across many starts is what the health estimate leans on.
                    {ccaShown?.coldCapped ? ' Below 21 °C that curve was never checked against data, so the range also carries its width (as each start\'s whisker on the health chart does) and is shown Rough.' : ''}
                  </Caption>
                </>
              ) : null}
              {refusalText && !notAStart(event) && (sound || partial) ? (
                <Caption style={{ marginTop: space.sm, color: textOn(t, t.watch) }}>
                  {`Not a health measurement: ${refusalText} ${healthUse}`}
                </Caption>
              ) : null}
              {/* ⚠️ E46 QA-D: THE RECORDING ITSELF IS HOW IT WAS MEASURED. These three rows sat under "What happened, and
                  when", which is open by default on an iPad, so its default view printed "Raw samples" and "Trace
                  resolution … ms/point". Here they are one tap away, never removed, on the same condition as before. */}
              {event.tVminMs != null ? (
                <View testID="crank-recording">
                  <Divider />
                  <KeyValue k="Total recorded" v={`${event.durationMs} ms`} />
                  <KeyValue k="Raw samples" v={`${event.sampleCount}`} />
                  {event.bucketMs != null ? (
                    <KeyValue
                      k="Trace resolution"
                      v={`${event.bucketMs.toFixed(3)} ms/point${event.prePoints ? `, ${(event.prePoints * event.bucketMs).toFixed(0)} ms before the trigger` : ''}`}
                    />
                  ) : null}
                </View>
              ) : null}
            </Card>
            </StartSection>
            <StartSection testID="crank-voltage-toggle" title="Voltage" summary={voltageSummary}
              summaryColor={partial ? textOn(t, t.watch) : undefined} defaultOpen={sectionsOpen}>
            <Card>
              <Row gap={space.lg}>
                <Stat label="Rest, before" value={event.vRest.toFixed(3)} unit="V"
                      hint={partialMark ?? undefined} color={partial ? textOn(t, t.watch) : undefined} />
                {/* ⚠️ E46 QA defect 18: THE LOWEST POINT IS NOT JUDGED, so it takes no verdict colour. It was green beside a
                    Normal pill - while the sentence above says the brief dip "isn't judged" (inrush takes every healthy
                    car under the minimum). The verdict's colour moves to Sustained, the figure it was reached on. */}
                <Stat label="Lowest" value={event.vMin.toFixed(3)} unit="V" hint={partialMark ?? undefined}
                      color={partial ? textOn(t, t.watch) : undefined} />
                <Stat label="Sag" value={(event.vRest - event.vMin).toFixed(3)} unit="V"
                      hint={partialMark ?? `${((event.vRest - event.vMin) / event.vRest * 100).toFixed(0)}%`}
                      color={partial ? textOn(t, t.watch) : undefined} />
              </Row>
              <Divider />
              <Row gap={space.lg}>
                {/* ⚠️ null, not 0. A device on contract v1 never measured these, and
                    0.000 V would read as a measurement rather than as absent. */}
                <Stat label="Highest" value={event.vMax != null ? event.vMax.toFixed(3) : '—'} unit="V"
                      hint={event.vMax != null && event.vMax > event.vRest + 0.5 ? 'alternator' : undefined} />
                {/* The figure the pill was reached on. Without phase timing it is not a cranking mean (cv, above), and says so. */}
                {/* B5.5 (m1, D5's rule), now on the judged figure: green only for a verdict that passed on phase timing
                    (crankVerdict's weak, so never on a mean that ran past the start, and never on a no-start or a record
                    that was not a start); no verdict, the neutral colour. */}
                <Stat label="Sustained" value={sustained != null ? sustained.toFixed(2) : '—'} unit="V"
                      hint={cv.sustained != null ? 'mean while cranking' : sustained != null ? 'mean to the end of the trace, not only cranking'
                        : partial ? 'partly recorded' : undefined}
                      color={partial || noStart || notAStart(event) || cv.weak == null ? undefined : cv.weak ? textOn(t, t.watch) : textOn(t, t.good)} />
                <Stat label="Held above" value={crankTrough != null ? crankTrough.toFixed(2) : '—'} unit="V"
                      hint={crankTrough != null ? 'worst compression' : partial ? 'partly recorded' : undefined} />
              </Row>
            </Card>
            </StartSection>
            <StartSection testID="crank-current-toggle" title="Current" summary={currentSummary}
              summaryColor={currentMark || partial || clipped ? textOn(t, t.watch) : undefined} defaultOpen={sectionsOpen}>
            <Card>
              <Row gap={space.lg}>
                <Stat label="Peak draw" value={Math.abs(event.iPeak).toFixed(0)} unit="A"
                      hint={currentMark ?? partialMark ?? (clipped ? 'clipped — a lower bound' : undefined)}
                      color={currentMark || partial ? textOn(t, t.watch) : undefined} />
                <Stat label="At the dip" value={event.iAtVmin != null ? Math.abs(event.iAtVmin).toFixed(0) : '—'} unit="A"
                      hint={event.iAtVmin == null ? undefined
                        : currentMark ?? partialMark ?? (event.iAtVmin > 0 ? 'INTO the battery - a fault, not a draw' : 'at the same instant as the lowest voltage')}
                      color={(currentMark || partial) && event.iAtVmin != null ? textOn(t, t.watch) : undefined} />
                <Stat label="Peak charge" value={event.iMax != null ? event.iMax.toFixed(0) : '—'} unit="A"
                      hint={event.iMax != null ? (currentMark ?? 'alternator') : undefined}
                      color={currentMark && event.iMax != null ? textOn(t, t.watch) : undefined} />
              </Row>
              {/* B5.5 (m1): the tier the vehicle card and the history list give the same current (crankShown), here too. */}
              {currentTierLine ? <Caption style={{ marginTop: space.sm }}>{currentTierLine}</Caption> : null}
            </Card>
            </StartSection>
            </>
          )}
          right={(
            <>
            <StartSection testID="crank-timing-toggle" title="What happened, and when" summary={timingSummary}
              summaryColor={partial ? textOn(t, t.watch) : undefined} defaultOpen={sectionsOpen}>
            <Card>
              {event.tVminMs != null ? (
                <>
                  <KeyValue k="Voltage bottomed out" v={`${event.tVminMs} ms`} />
                  <KeyValue k="Peak draw" v={`${event.tIpeakMs} ms`} />
                  <KeyValue
                    k="Back near rest"
                    v={event.tRecoverMs != null
                      ? `${event.tRecoverMs} ms  (${event.tRecoverMs - (event.tVminMs ?? 0)} ms of recovery)`
                      : 'never, while recording'}
                  />
                  <KeyValue
                    k="Engine caught"
                    v={event.tCatchMs != null ? `${event.tCatchMs} ms`
                      : notAStart(event) ? 'not applicable - this was not a start' : 'no catch — the engine did not start'}
                  />
                  {/* E46 QA-D: Total recorded, Raw samples and Trace resolution are under "How this was measured". */}
                  {/* ⚠️ A negative time is correct, not a bug. The detector needs
                      ~80 ms of fall before it fires, so the pre-trigger history can
                      hold the deepest point of a sharp dip. */}
                  {partial ? (
                    <Caption style={{ marginTop: space.sm, color: textOn(t, t.watch) }}>
                      The monitor missed part of this event, so these are the times of what it did record, not of the
                      start's own dip and peak draw.
                    </Caption>
                  ) : (event.tVminMs ?? 0) < 0 ? (
                    <Caption testID="crank-before-trigger" style={{ marginTop: space.sm }}>
                      {`The lowest point came ${Math.abs(event.tVminMs!)} ms before the monitor recognised the start. It always keeps the moments just before, so the dip is still on the record.`}
                    </Caption>
                  ) : null}
                </>
              ) : (
                <Caption>
                  This monitor is running firmware from before the phase timings were recorded, so only the summary above is
                  available for this event.
                </Caption>
              )}
            </Card>
            </StartSection>
            </>
          )}
        />


        {/* B5.4 (D10): a "Not a start" fault event (current read INTO the battery) is not a no-start: the
            starter did not turn and fail to catch, so the no-start caveat is not said of it. */}
        {/* A partly recorded record's REST_UNCERTAIN is said by its own sentence above, not as a soft resistance. */}
        {((restUncertain && !partial) || (noStart && !notAStart(event)) || clipped) ? (
          <Card>
            <Heading>Caveats on this reading</Heading>
            <View style={{ marginTop: space.sm, gap: space.sm }}>
              {restUncertain && !partial ? (
                <Caption>
                  {loaded
                    // A loaded start's flag is about the moment of the start, not the parking before it: when the board
                    // stamped REST_8H (8 h or more since the engine last ran, on a synced clock) the battery itself had
                    // rested, and the screen says so rather than leave "rest uncertain" to read as a short rest (Chris,
                    // 2026-11-11, Corolla #3 after 17 h parked).
                    ? `• ${rest8hFromFlags(event.flags) ? 'The car had been parked for 8 hours or more before this start, so the battery itself had rested. But a' : 'A'} load was already drawing current when the starter engaged, so the rest voltage was read under load. The resistance takes the change in current from that load. The health figure also needs the battery's charge, and that comes only from a rested reading before the start, never from this voltage.`
                    : '• The battery had not been at rest long before this start, so the rest voltage — and therefore the resistance — is softer than usual.'}
                </Caption>
              ) : null}
              {noStart && !notAStart(event) ? <Caption>• The starter turned but the engine did not catch, so this crank ran much longer than a normal start.</Caption> : null}
              {clipped ? <Caption>• Peak current exceeded the recording range and was clipped, so the true peak was higher and the resistance worked out from it would be an overestimate - so none is shown.</Caption> : null}
            </View>
          </Card>
        ) : null}
      </ScrollView>
    </Screen>
  );
}

/** The crank screen's sentence when the data-quality marks could not be read (fail closed, review round 5). */
export const MARKS_FAILED_TEXT = 'Not graded: this start\'s data-quality marks could not be read, so whether it falls in a window excluded for crank resistance is unknown. No resistance or CCA is shown from it.';
/** The crank screen's sentence for a CURRENT_CLIPPED start (as the archive blanks its r_int). */
export const CLIPPED_R_TEXT = 'No resistance is taken from this start: its current ran past the recording range, so the current is understated and the resistance would read high.';

/** Why there is no lagged estimate, in words (batteryTemp LagRefusal). */
function lagRefusalText(lag: LagResult | null): string {
  if (!lag || lag.refusal == null) return 'not computed';
  switch (lag.refusal) {
    case 'no-rows': return 'not computed: no logged temperature before this start';
    case 'excluded': return 'not computed: the temperature here is annotated as not a measurement';
    case 'invalid-row': return 'not computed: the latest logged temperature is not a measurement';
    case 'stale': return 'not computed: no logged temperature in the half hour before this start';
    case 'history': return 'not computed: less than 6 h of logged temperature before this start';
  }
}
