import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { FlatList, View, Text, Pressable, Alert } from 'react-native';
import { useLocalSearchParams, useNavigation } from 'expo-router';
import { useRouter } from '../../ui/nav';

import * as DB from '../../db';
import { markCrankContext, markFrozenTemps } from '../../lib/tempHealth';
import { useApp } from '../../state/store';
import { boardOf } from '../../state/fleetSort';
import { deviceTimeline } from '../../state/fleetHealth';
import { loadPastBatteries } from '../../lib/pastBatteries';
import { CFlag, Chemistry, type CrankEvent } from '../../device/contract';
import { internalResistance, measurementRefusal, notAStart, restedAnchorBefore, resistanceTrendPoints, WEAR_TREND_MIN_DAYS, type GradedCrank, type RestedAnchor, type ResistanceTrendPoint } from '../../domain/estimation';
import {
  batteryChartNote, batteryMarkers, crankDqExcludedBy, crankRExcludedBy, dqWindowWords, inSpan, resistanceAcrossBatteries,
  resistanceChartSeries, type BatteryCount, type BatterySpan,
} from '../../domain/history';
import { crankShown, crankTierHint, LOADED_START_MARK } from '../../domain/crankShown';
import { recordIsNotAStart } from '../../domain/looseStarts';
import { computeWeakVerdicts, type VerdictCache } from '../../lib/weakVerdicts';
import { Caption, Card, DetailsToggle, EmptyState, MAX_FONT_SCALE, Pill, Row, Screen, SectionHeader, Skeleton } from '../../ui/components';
import { ResistanceChart } from '../../ui/ResistanceChart';
import { space, textOn, type as T, useTheme } from '../../ui/theme';
import { contentStyle, MEASURE, useLayout } from '../../ui/layout';
import { ChartFrame } from '../../ui/ChartFrame';
import { fmtWhen } from '../../ui/format';
import { startVerdict } from '../../ui/startVerdict';
import { trendSummary } from '../../ui/chartA11y';
import { crankIdentityText } from '../../domain/crankKey';
import { NUMBER_REUSED_NOTE } from '../../lib/crankTrace';

/**
 * Weak verdicts already computed this app session, keyed `${deviceId}:${seq}`.
 * Module-level so leaving and re-opening the screen, or a sync rebuilding
 * `fleet`, does not re-read and re-parse traces whose verdict cannot change.
 */
const VERDICTS: VerdictCache = new Map();

/** How many cranks the list asks for: the newest this many. */
export const HISTORY_LIMIT = 300;

/**
 * ⚠️ A FULL PAGE IS THE NEWEST N, NOT THE TOTAL. The heading read
 * "300 recorded starts" for any vehicle with 300 or more, because 300 is the
 * query's limit (appB:APP-DEAD).
 */
export function historyCountLabel(n: number, limit: number = HISTORY_LIMIT, notStarts = 0): string {
  if (n >= limit) return `Latest ${limit - notStarts} starts`;
  const starts = n - notStarts;
  return `${starts} recorded start${starts === 1 ? '' : 's'}`;
}

/** The history list's sentence when the data-quality marks could not be read (fail closed, review round 5). */
export const HISTORY_MARKS_FAILED_TEXT = 'Not graded: the data-quality marks for these starts could not be read, so which of them fall in a window excluded for crank resistance is unknown. No resistance chart and no resistance on any row until they can be.';

/** A start and the board that recorded it: seq is only unique per board. E45 A3: and the battery it belongs to, when the vehicle has had more than one. */
type BoardCrank = GradedCrank & { deviceId: string; batteryId?: string };

/** An earlier battery's anchors and chemistry, for grading its starts on its own (E45 A3). */
interface PastGrade { anchors: RestedAnchor[]; chemistry: Chemistry }

export default function HistoryScreen() {
  const { id } = useLocalSearchParams<{ id: string }>();
  const t = useTheme();
  const router = useRouter();
  const nav = useNavigation();
  // E46: the layout from the measured root (useLayout), where the window width was read.
  const L = useLayout();
  const fleet = useApp((s) => s.fleet);
  const transport = useApp((s) => s.transport);
  const connection = useApp((s) => s.connection);
  const activeDeviceId = useApp((s) => s.activeDeviceId);
  const pushToCloud = useApp((s) => s.pushToCloud);

  const summary = fleet.find((f) => f.vehicle.id === id);
  const deviceId = boardOf(summary);
  // Only the board on this vehicle: connected under another car, a board that has moved on is not this screen's to fetch from.
  const live = activeDeviceId === summary?.device?.device_id && connection.phase === 'ready';
  const earlierBoards = summary?.earlierBoards;
  const earlierKey = (earlierBoards ?? []).map((b) => `${b.deviceId}@${b.lastCrankS}@${b.batteryIds.join(',')}`).join('|');
  const earlierRef = useRef(earlierBoards);
  earlierRef.current = earlierBoards;
  const [cranks, setCranks] = useState<BoardCrank[]>([]);
  // The first load has finished: until then the screen says it is loading, not "No crank events yet".
  const [loaded, setLoaded] = useState(false);
  // The data-quality marks could not be read: fail closed - no chart and no R on any row (review round 5).
  const [marksFailed, setMarksFailed] = useState(false);
  // Both keyed `${deviceId}:${seq}`.
  const [haveWave, setHaveWave] = useState<Set<string>>(new Set());
  const [verdicts, setVerdicts] = useState<Map<string, boolean | null>>(new Map());
  const [fetching, setFetching] = useState<number | null>(null);
  // E45 A3: the vehicle's batteries as spans (empty with one battery) and each earlier battery's own anchors and chemistry.
  const [spans, setSpans] = useState<BatterySpan[]>([]);
  const [pastGrades, setPastGrades] = useState<Map<string, PastGrade>>(new Map());
  const [pastFailed, setPastFailed] = useState(false);

  // ⚠️ THE SUMMARY AND THE WAVEFORM ARE DIFFERENT DOWNLOADS, AND ONLY ONE IS
  // CHEAP. A crank record is 64 bytes and every new one arrives automatically;
  // its waveform is up to 32 KB and takes seconds over BLE at 12 ms a frame.
  // Pulling every trace on sync would make each connect a minute-long transfer
  // for data the user may never open - so the list shows which ones are held
  // locally and lets one be fetched deliberately.
  const fetchWave = async (c: CrankEvent) => {
    if (!deviceId || !transport) return;
    setFetching(c.seq);
    try {
      // Asked by the BOARD's number (a re-keyed start has its own, crankKey.ts), and
      // never when a later start now holds that number: its trace would come back.
      const boardSeq = await DB.traceBoardSeq(deviceId, c.seq);
      if (boardSeq == null) throw new Error(NUMBER_REUSED_NOTE);
      const w = await transport.getWaveform(boardSeq, {
        bucketMs: c.bucketMs, prePoints: c.prePoints, durationMs: c.durationMs,
      });
      if (w?.length) {
        await DB.saveWaveform(deviceId, c.seq, w);
        const seqs = await DB.waveformSeqs(deviceId);
        setHaveWave((prev) => new Set([...prev, ...[...seqs].map((q) => `${deviceId}:${q}`)]));
        void pushToCloud();
      }
    } catch (e: any) {
      Alert.alert('Could not download', e?.message ?? String(e));
    } finally { setFetching(null); }
  };

  // E46 spec A.8.4, copy row 3: "Engine starts", short enough never to truncate on a phone; the vehicle's name leads the
  // list header instead.
  useEffect(() => { nav.setOptions({ title: 'Engine starts' }); }, [nav]);

  const load = useCallback(async () => {
    const earlier = earlierRef.current ?? [];
    if (!deviceId && !earlier.length) return;
    // ⚠️ E45 A3: EVERY BATTERY OF THE VEHICLE. A swap used to empty this list and its chart of the old battery's starts
    // (Luke's Camry, 2026-11-16). With more than one battery each start is put in its battery's span: this board's
    // strictly by battery (an earlier battery's, listCranksForBattery, cut to its span), a merged board's by time. A
    // failed read of the earlier batteries leaves the current battery's list, and says so.
    let spansB: BatterySpan[] = [];
    let failedPast = false;
    const grades = new Map<string, PastGrade>();
    if (!summary?.movedBoard && summary?.battery && deviceId) {
      try {
        // lib/pastBatteries: the spans only when they end on this battery as the current one (review S2), and each
        // earlier battery's anchors and chemistry, cut to its span (review S4/N6), read once per what they come from.
        const read = await loadPastBatteries({
          vehicleId: summary.vehicle.id, deviceId, currentBatteryId: summary.battery.id, earlierBoards: earlier,
        });
        spansB = read?.spans ?? [];
        for (const p of read?.past ?? []) {
          grades.set(p.battery.id, { anchors: p.anchors, chemistry: (p.battery.chemistry ?? Chemistry.Flooded) as Chemistry });
        }
      } catch { spansB = []; failedPast = true; }
    }
    const cur = summary?.battery?.id ?? null;
    const batteryOf = new Map<string, string>();   // `${board}:${seq}` -> battery id, only with spans
    const byBoard = new Map<string, CrankEvent[]>();
    if (deviceId) {
      const own = summary?.movedBoard && summary.battery
        ? await DB.listCranksForBattery(deviceId, summary.battery.id, HISTORY_LIMIT)
        : await DB.listCranks(deviceId, HISTORY_LIMIT, cur);
      if (spansB.length && cur) for (const c of own) batteryOf.set(`${deviceId}:${c.seq}`, cur);
      const past: CrankEvent[] = [];
      for (const sp of spansB) {
        if (sp.batteryId === cur) continue;
        try {
          const rows = (await DB.listCranksForBattery(deviceId, sp.batteryId, HISTORY_LIMIT)).filter((c) => inSpan(c.epochS, sp));
          for (const c of rows) batteryOf.set(`${deviceId}:${c.seq}`, sp.batteryId);
          past.push(...rows);
        } catch { failedPast = true; }
      }
      byBoard.set(deviceId, [...own, ...past]);
    }
    for (const b of earlier) {
      // Not the old battery's starts, once this car has a new one: the same rule as the headline (fleetHealth). With
      // every battery shown (E45 A3), each start goes to the battery whose span holds it instead.
      const fromS = summary?.battery?.installed_at ?? 0;
      const listed = await DB.listCranksForBatteries(b.deviceId, b.batteryIds, HISTORY_LIMIT);
      const kept = spansB.length && !failedPast
        ? listed.filter((c) => {
          const sp = spansB.find((x) => inSpan(c.epochS, x));
          if (sp) batteryOf.set(`${b.deviceId}:${c.seq}`, sp.batteryId);
          return sp != null;
        })
        : listed.filter((c) => (c.epochS ?? 0) >= fromS);
      byBoard.set(b.deviceId, [...(byBoard.get(b.deviceId) ?? []), ...kept]);
    }
    if (failedPast && spansB.length && deviceId) {
      // The current battery's starts only, as before.
      byBoard.set(deviceId, (byBoard.get(deviceId) ?? []).filter((c) => batteryOf.get(`${deviceId}:${c.seq}`) === cur));
      spansB = [];
    }
    let failed = false;
    let rows: BoardCrank[] = [];
    for (const [board, listed] of byBoard) {
      const frozen = await markFrozenTemps(board, listed);
      // Plan B4.2 (SOH-14, B3.3 hand-off): the chart grades each crank exactly as the health figure does, so it
      // needs the same marks - data quality, the pre-crank temperature, the rest class, the capture revision.
      let marked: GradedCrank[] = frozen;
      // ⚠️ WITH EVERY CRANK OF THE DEVICE AS restedStart'S EVIDENCE, as fleetHealth passes it (B4.2 review): the
      // rest verdict is cached for the session, so one taken from this screen's 300 rows of one battery would be
      // the verdict the headline reuses.
      try {
        const timeline = await deviceTimeline(board, Math.floor(Date.now() / 1000));
        const deviceCranks = (await DB.listCranks(board, 100_000)).map((c) => ({ seq: c.seq, epochS: c.epochS }));
        marked = await markCrankContext(board, frozen, { timeline, deviceCranks });
      } catch { marked = frozen; failed = true; }
      rows.push(...marked.map((c) => {
        const bid = spansB.length ? batteryOf.get(`${board}:${c.seq}`) : undefined;
        return { ...c, deviceId: board, ...(bid ? { batteryId: bid } : {}) };
      }));
    }
    if (earlier.length || spansB.length) rows = rows.sort((x, y) => (y.epochS ?? 0) - (x.epochS ?? 0) || y.seq - x.seq).slice(0, HISTORY_LIMIT);
    // ⚠️ UNMARKED CRANKS HAVE NO dqKinds, SO EVERY WINDOW CHECK WOULD PASS THEM (B4.2 review round 5): the chart
    // would plot ground-test starts and the rows would print their R. Withhold both instead.
    setMarksFailed(failed);
    setSpans(spansB);
    setPastGrades(grades);
    setPastFailed(failedPast);
    setCranks(rows);
    setLoaded(true);
    const have = new Set<string>();
    const weak = new Map<string, boolean | null>();
    for (const board of byBoard.keys()) {
      const seqs = await DB.waveformSeqs(board);
      for (const q of seqs) have.add(`${board}:${q}`);
      setHaveWave(new Set(have));
      // ⚠️ THIS IS NOT BOUNDED AT 12. The device ring holds 12, but the PHONE's
      // waveform store is never pruned - every sync can add 12 and a pull up to 60
      // per device - and this ran again on every `fleet` change. Holding every
      // parsed trace in state cost about 47 MB per 100 traces for one boolean per
      // row (W2-130). So only the verdict is kept, computed once per (device,
      // seq) and cached for the session; each trace is dropped as soon as
      // isWeakCrank has read it. Cranks we hold no waveform for get no entry and
      // so no badge, which is isWeakCrank's contract.
      const verdict = await computeWeakVerdicts(board, rows.filter((c) => c.deviceId === board), seqs, (seq) => DB.getWaveform(board, seq), VERDICTS);
      for (const [q, v] of verdict) weak.set(`${board}:${q}`, v);
    }
    setVerdicts(weak);
  }, [deviceId, summary?.battery?.id, earlierKey]);

  // Same staleness bug the vehicle screen had: `load` only changes identity
  // when the device or battery id does, so this ran once and never saw anything
  // a sync had written since. `fleet` is rebuilt by every sync path.
  //
  // ⚠️ ONE LOAD AT A TIME (Chris, 2026-10-22). Every sync, pull and refresh rebuilds `fleet`; each change
  // started another full load on top of the one still running, and on a phone those piled up behind the
  // taps. A change during a load now asks for exactly one more load after it.
  const loading = useRef<Promise<void> | null>(null);
  const again = useRef(false);
  useEffect(() => {
    if (loading.current) { again.current = true; return; }
    const run = (): Promise<void> => load().catch(() => {}).finally(() => {
      if (again.current) { again.current = false; loading.current = run(); } else loading.current = null;
    });
    loading.current = run();
  }, [load, fleet]);

  // Resistance over time is the health story; see the comments below. Computed once per load, not on
  // every render (a row's "Getting…" or a verdict landing re-rendered the whole list and re-graded 300 starts).
  const chem = (summary?.battery?.chemistry ?? Chemistry.Flooded) as Chemistry;
  const crankAnchors = summary?.crankAnchors;
  const curBatteryId = summary?.battery?.id ?? null;
  const graded = useMemo(() => {
    const byBattery = new Map<string, ResistanceTrendPoint[]>();
    let refusedN = 0;
    let noRN = 0;
    for (const board of new Set(cranks.map((c) => c.deviceId))) {
      // seq is only unique per board, so each is counted on its own. summary.crankAnchors already holds every board's.
      // E45 A3: and each battery on its own - an earlier battery's starts with its own anchors and chemistry.
      for (const bid of new Set(cranks.filter((c) => c.deviceId === board).map((c) => c.batteryId ?? ''))) {
        const rows = cranks.filter((c) => c.deviceId === board && (c.batteryId ?? '') === bid);
        const past = bid && bid !== curBatteryId ? pastGrades.get(bid) : undefined;
        const anchors = past ? past.anchors : crankAnchors ?? [];
        const boardChem = (past ? past.chemistry
          : board === deviceId ? chem : earlierBoards?.find((b) => b.deviceId === board)?.chemistry ?? chem) as Chemistry;
        const pts = marksFailed ? [] : resistanceTrendPoints(rows, { chemistry: boardChem, anchors });
        byBattery.set(bid, [...(byBattery.get(bid) ?? []), ...pts]);
        const starts = rows.filter((c) => c.epochS != null && !notAStart(c));
        const plotted = new Set(pts.map((p) => p.seq));
        const refused = starts.filter((c) => !plotted.has(c.seq)
          && measurementRefusal(c, boardChem, restedAnchorBefore(anchors, c.epochS)) != null).length;
        refusedN += refused;
        noRN += starts.filter((c) => !plotted.has(c.seq)).length - refused;
      }
    }
    const chart: { points: ReturnType<typeof resistanceChartSeries>['points']; segments: string[]; counts: BatteryCount[] } = spans.length
      ? resistanceAcrossBatteries(spans.map((span) => ({ span, points: byBattery.get(span.batteryId) ?? [] })))
      : { ...resistanceChartSeries([...byBattery.values()].flat()), counts: [] };
    const trend = chart.points;
    return { chart, trend, refusedN, noRN, restedN: trend.filter((p) => p.rested).length };
  }, [cranks, marksFailed, chem, crankAnchors, earlierBoards, deviceId, spans, pastGrades, curBatteryId]);
  const markers = useMemo(() => batteryMarkers(spans), [spans]);

  // ⚠️ HIDDEN, NOT DELETED (Chris, 2026-11-05). A record that was never a start (733a #79-84) stays in the database
  // and one tap away; it just does not sit in the list of starts or inflate its count.
  const [showNotStarts, setShowNotStarts] = useState(false);
  const notStartN = useMemo(() => cranks.filter(recordIsNotAStart).length, [cranks]);
  const listed = useMemo(
    () => (showNotStarts ? cranks : cranks.filter((c) => !recordIsNotAStart(c))),
    [cranks, showNotStarts]);

  if (!cranks.length) {
    if (!loaded) {
      // E46 A.6: a static skeleton chart and three skeleton rows, in the list's own column, until the first load lands.
      return (
        <Screen>
          <View testID="history-loading" style={[contentStyle(L, 'detail'), { paddingTop: L.pad, gap: L.gap }]}>
            <Caption>Loading starts…</Caption>
            <Card><Skeleton height={L.chart.resistance} /></Card>
            {[0, 1, 2].map((k) => <Card key={k}><Skeleton height={44} /></Card>)}
          </View>
        </Screen>
      );
    }
    return <Screen><EmptyState title="No crank events yet" body="Once the engine is started with the monitor connected, each start is recorded here." /></Screen>;
  }

  // Resistance over time is the health story — rendered oldest-first so the
  // upward drift of a degrading battery reads left to right.
  //
  // ⚠️ ONLY WHAT THE HEALTH GATE ADMITS, AS CDR R25 (plan B4.2 SOH-14). This
  // plotted any discharge's raw resistance at its board temperature (89 points
  // on 733a, frozen and ground-test cranks among them). resistanceTrendPoints
  // now drops every crank isMeasurementGrade refuses - with the battery's
  // chemistry and the store's rested anchors, as computeSoh grades - and gives
  // R normalised to 25 °C on the CDR curve with its cold-curve width.
  // Starts left off the chart, by why: the health gate's own refusal, or no resistance to plot (no measured R).
  const { chart, trend, refusedN, noRN, restedN } = graded;

  // ⚠️ A TREND NEEDS A TIMEBASE, AND FOUR CRANKS IN ONE EVENING IS NOT ONE.
  // Luke's four starts span 30 minutes and rise 4.85 -> 5.14 mOhm, which this
  // chart drew as a clean climbing line under the words "the clearest sign of a
  // battery wearing out". It is not wear; it is the measurement's own scatter,
  // which CRANK_R_UNCERTAINTY puts at about 5% - and 4.85 to 5.14 is 6%. The
  // end-of-life card on the vehicle screen already refuses this ("needs cranks
  // spread over months"); the chart was contradicting it one tap away.
  //
  // Drawing it is still right - seeing the spread is useful - but the copy has
  // to say which of the two it is showing.
  // E45 A3: one battery's span - two batteries' starts side by side are not a longer record of either.
  const trendSpanDays = trend.length > 1
    ? Math.max(...[...new Set(trend.map((p) => p.batteryId ?? ''))].map((b) => {
      const ts = trend.filter((p) => (p.batteryId ?? '') === b).map((p) => p.t);
      return (Math.max(...ts) - Math.min(...ts)) / 86400;
    }))
    : 0;
  const trendIsWear = trendSpanDays >= WEAR_TREND_MIN_DAYS;

  // E46 A.8.4: the chart and every row sit in the detail column; one column at every width (300 chronological rows
  // must not be split, or start #151 would sit beside the newest), as a table at expanded.
  const table = L.sizeClass === 'expanded';
  const vehicleName = summary?.vehicle.name ?? null;
  // The not-plotted line stays at Glance (a start missing from the chart is not something the line can say), in
  // plain words; the original sentences move under "About this chart", verbatim.
  const notPlottedN = refusedN + noRN;
  const notPlottedOriginal = (refusedN > 0 ? `${refusedN} start${refusedN === 1 ? ' is' : 's are'} not plotted: the health figure refuses ${refusedN === 1 ? 'it' : 'them'} (open one for why). ` : '')
    + (noRN > 0 ? `${noRN} start${noRN === 1 ? ' is' : 's are'} not plotted: no internal resistance was measured on ${noRN === 1 ? 'it' : 'them'}. ` : '');
  const notPlottedGlance = notPlottedN > 0
    ? `${notPlottedN} start${notPlottedN === 1 ? " isn't on the chart because it" : "s aren't on the chart because they"} couldn't be measured cleanly. Open one to see why.`
    : null;
  // E46 QA defect 16: a row's "loaded start" mark is said once, in plain words, over the list - only when a listed row
  // carries it (the row's own rule: an R is printed and crankShown calls the start loaded). Not a hook: a plain pass.
  const anyLoadedMark = listed.some((c) => {
    const sh = crankShown(c, { marksFailed });
    return sh.loaded && sh.rOhm != null && !crankRExcludedBy(c.dqKinds).length && !marksFailed && (c.flags & CFlag.CURRENT_CLIPPED) === 0;
  });
  const listHeading = (
    <View>
      {/* E46 A.8.4: the vehicle's name leads the header ("Luke v2.2 · 12 recorded starts"); the count is unchanged.
          ⚠️ E46 QA defect 20: THE NAME KEEPS ITS OWN CASE. SectionHeader capitalises its whole title, which printed
          "LUKE V2.2": a name the person typed is not ours to restyle. The header's look (label size, dim, tracking)
          is SectionHeader's, and only the count keeps the capitals. One Text, so it reads as one line to VoiceOver. */}
      {vehicleName ? (
        <View style={{ marginBottom: space.sm, marginTop: space.lg }}>
          <Text testID="history-list-header" accessibilityRole="header" maxFontSizeMultiplier={MAX_FONT_SCALE}
            style={[T.label, { color: t.textDim, letterSpacing: 0.7 }]}>
            {`${vehicleName} · `}
            <Text style={{ textTransform: 'uppercase' }}>{historyCountLabel(cranks.length, HISTORY_LIMIT, notStartN)}</Text>
          </Text>
        </View>
      ) : (
        <SectionHeader title={historyCountLabel(cranks.length, HISTORY_LIMIT, notStartN)} />
      )}
      {anyLoadedMark ? (
        <Caption testID="history-loaded-note" style={{ marginBottom: space.sm, maxWidth: MEASURE }}>
          {`"${LOADED_START_MARK[0].toUpperCase()}${LOADED_START_MARK.slice(1)}": a load was already drawing current when the starter engaged, so the resistance is taken from the change in current. Open the start for the figures.`}
        </Caption>
      ) : null}
      {notStartN > 0 ? (
        <View style={{ marginBottom: space.sm }}>
          <DetailsToggle
            testID="history-not-starts-toggle"
            title={`${notStartN} record${notStartN === 1 ? ' that was' : 's that were'} not a start`}
            open={showNotStarts}
            onPress={() => setShowNotStarts((o) => !o)}
          />
          {showNotStarts ? <Caption style={{ marginTop: space.xs }}>No resistance or health figure uses these.</Caption> : null}
        </View>
      ) : null}
    </View>
  );
  const chartAbout = (
    <Caption>
      {notPlottedOriginal}
      {`Each point is one start the health figure uses, normalised to 25 °C on the CDR temperature curve; its whisker is `
        + `twice the 1.2 % back-to-back repeatability plus the cold-curve width below 21 °C. `
        + (restedN ? `Filled points (${restedN}) are starts after 8 h or more of rest. ` : '')
        + (earlierBoards?.length ? `Readings up to ${new Date(Math.max(...earlierBoards.map((b) => b.lastCrankS)) * 1000).toLocaleDateString([], { month: 'short', day: 'numeric' })} came from this car's earlier monitor. ` : '')
        + (chart.segments.length > 1
          ? `The line breaks where the monitor's crank capture changed - firmware 0.29 moved readings about 5 % - so a step across a break is not the battery. `
          : 'Firmware 0.29 changed how starts are captured and moved readings about 5 %: a step across that update is not the battery. ')}
      {/* ⚠️ NO "WEARING OUT" ON A DAY COUNT (data review 2026-10-20 4.3-4.5).
          Season and soak still move R25, and the Lukesmobile three-week rise was
          that and no measurable wear. The end-of-life card is where a trend is judged. */}
      {trendIsWear
        ? `${chart.counts.length > 1 ? `One battery's starts here span at most ${Math.round(trendSpanDays)} days` : `These ${trend.length} starts span ${Math.round(trendSpanDays)} days`}. A start after a long cold soak still reads `
          + 'higher than a warm restart, and the season moves it, so a rise over weeks is not wear on its own. Wear shows as a '
          + 'rise that persists at matching temperatures over months; the end-of-life card says when there is one.'
        : `${chart.counts.length > 1 ? "One battery's starts here span at most" : `These ${trend.length} starts span`} ${trendSpanDays < 1 ? 'less than a day' : `${Math.round(trendSpanDays)} days`}, `
          + 'which is far too short to show wear: what the line shows is the scatter between starts. '
          + 'Wear shows only as a rise that persists over months at matching temperatures.'}
      {chart.counts.length > 1 ? ` ${batteryChartNote(chart.counts, 'resistance')}` : ''}
    </Caption>
  );

  return (
    <Screen>
      <FlatList
        testID={table ? 'history-table' : 'history-list'}
        data={listed}
        keyExtractor={(c) => `${c.deviceId}:${c.seq}`}
        contentContainerStyle={[contentStyle(L, 'detail'), { paddingTop: L.pad, gap: space.sm, paddingBottom: 60 }]}
        ListHeaderComponent={
          trend.length > 3 ? (
            <View style={{ marginBottom: space.md }}>
              <Card testID="history-chart-card">
                {/* E46 A.8.4: "Internal resistance at 25 °C, mΩ" with a plain Glance caption ("It rises as a battery
                    wears" overclaimed: a rise over weeks is not wear on its own); the method under About. */}
                <ChartFrame
                  testID="history-chart"
                  title="Internal resistance at 25 °C"
                  unit="mΩ"
                  caption="Lower is better. Cold weather and long rests raise it too; wear shows as a rise that lasts for months."
                  state="ready"
                  height={L.chart.resistance}
                  estimateWidth={L.innerWidth('detail')}
                  about={chartAbout}
                  aboutTestID="history-chart-about-toggle"
                >
                  {(w) => (
                    <ResistanceChart points={trend} width={w} height={L.chart.resistance} color={t.chartSeries} markers={markers}
                      axisFont={L.chart.tickFont} labelFont={L.chart.labelFont} dateTicks="auto" minTickSpacing={L.chart.minTickSpacing}
                      readout="top" interactive
                      accessibilityLabel={trendSummary({
                        title: 'Internal resistance at 25 °C', unit: 'mΩ', seriesName: 'Resistance at 25 °C',
                        points: trend.map((p) => ({ t: p.t, v: p.v })),
                        markers: markers.map((m) => ({ t: m.t, label: m.label })),
                      })} />
                  )}
                </ChartFrame>
                {pastFailed ? <Caption style={{ marginTop: space.sm, color: textOn(t, t.watch) }}>This car's earlier batteries could not be read, so this shows the current battery only.</Caption> : null}
                {/* ⚠️ NOT BEHIND THE TOGGLE: a start missing from the chart is not something the line can say. */}
                {notPlottedGlance ? (
                  <Caption testID="history-not-plotted" style={{ marginTop: space.sm }}>{notPlottedGlance}</Caption>
                ) : null}
              </Card>
              {listHeading}
            </View>
          ) : (
            <View>
              {marksFailed ? (
                <Card style={{ marginBottom: space.md }}>
                  <Caption style={{ color: textOn(t, t.watch) }}>{HISTORY_MARKS_FAILED_TEXT}</Caption>
                </Card>
              ) : null}
              {listHeading}
            </View>
          )
        }
        renderItem={({ item }) => {
          // ⚠️ D20 / D40 (B4.2 review round 4): a start inside a window that excludes crank resistance (the
          // 10-18 ground test on 733a #85-94) prints no R here either, and names the window - as the crank
          // screen and the archive's crank file do; the chart already leaves it out.
          const rExcluded = crankRExcludedBy(item.dqKinds);
          const tempExcluded = crankDqExcludedBy(item.dqKinds, 'temperature').length > 0;
          // A clipped start's R is an overestimate (the archive blanks it), and with the marks unread no row's
          // windows are known: no R either way (review round 5).
          // B5.4: the crank screen's rules in one place (crankShown): also no R from a start the firmware condemned
          // (REST_UNCERTAIN, NO_START), R with its tier, and the current marked inside a window excluding current
          // (GROUND_TEST excludes current too).
          const shown = crankShown(item, { marksFailed });
          const r = rExcluded.length || marksFailed || (item.flags & CFlag.CURRENT_CLIPPED) !== 0 ? null : shown.rOhm;
          const fault = notAStart(item);
          // A partly recorded record (crankShown.partlyRecorded): the monitor missed part of the event, so its lowest
          // voltage and current are not the start's. It stays in the list - it was a starter-size draw - unjudged.
          const partial = !fault && shown.partlyRecorded;
          // ⚠️ NOT `vMin < CRANK_FLOOR_V`. That test was removed from the alert
          // and from the crank detail screen because it was wrong 10 times out
          // of 10 on real cranks - locked-rotor inrush takes every healthy
          // vehicle below the floor for ~16 ms - and it survived HERE and on
          // the vehicle card. So Luke's list showed "Weak" on all four of his
          // cranks while opening any one of them said "Normal". A verdict that
          // disagrees with itself one tap apart is worse than no verdict.
          // null means no waveform, which means no verdict: render nothing.
          const weak = verdicts.get(`${item.deviceId}:${item.seq}`) ?? null;
          // E46 A.8.4: the verdict pill first, by the ONE precedence (ui/startVerdict): Not a start, Partly recorded,
          // No start, then Weak / Normal from the cached isWeakCrank verdict (the trace is not held, lib/weakVerdicts).
          const flagged = startVerdict(item, null);
          const v = flagged ?? (weak === true ? { word: 'Weak' as const, tone: 'watch' as const, alsoNoStart: false }
            : weak === false ? { word: 'Normal' as const, tone: 'good' as const, alsoNoStart: false } : null);
          const vColor = v ? (v.tone === 'bad' ? t.bad : v.tone === 'watch' ? t.watch : v.tone === 'good' ? t.good : t.textDim) : undefined;
          const verdictPills = v ? (
            <View testID="history-row-verdict" style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 6, alignItems: 'center' }}>
              <Pill label={v.word} color={vColor} />
              {v.alsoNoStart ? <Pill label="No start" color={t.bad} /> : null}
            </View>
          ) : null;
          const when = (
            <Text maxFontSizeMultiplier={MAX_FONT_SCALE} style={[T.body, { color: t.text, fontWeight: '600' }]}>
              {item.epochS ? fmtWhen(item.epochS, 'dayTime') : crankIdentityText(item)}
            </Text>
          );
          const pastBattery = item.batteryId && item.batteryId !== curBatteryId ? (
            <Caption testID="history-row-past-battery" style={{ color: t.textDim }}>
              {spans.find((sp) => sp.batteryId === item.batteryId)?.label ?? 'Previous battery'}
            </Caption>
          ) : null;
          const detail = (
            <Caption>
              {fault ? 'Not a start - a monitor fault (current read into the battery)'
                : partial ? 'Partly recorded - the monitor missed part of this event, so its dip and current are not this start\'s'
                : `dipped to ${item.vMin.toFixed(2)} V · ${Math.abs(item.iPeak).toFixed(0)} A${marksFailed ? ' (not graded: data-quality marks unread)' : shown.currentExcluded ? ' (current not a measurement here)' : ''}${item.tempFrozen ? ' · temperature stuck' : tempExcluded ? ' · temperature not a measurement' : marksFailed ? '' : item.tempC != null ? ` · ${item.tempC.toFixed(0)}\u00A0°C` : ''}${rExcluded.length ? ` · ${dqWindowWords(rExcluded)} window` : ''}`}
            </Caption>
          );
          const resistance = (
            <>
              <Text style={[T.label, { color: weak === true ? textOn(t, t.watch) : t.textDim, fontVariant: ['tabular-nums'], textAlign: 'right' }]}>
                {r ? `${(r * 1000).toFixed(1)} mΩ` : fault ? 'not a start' : '—'}
              </Text>
              {!r && !fault && !partial && !rExcluded.length && !marksFailed && shown.rWhy ? <Caption style={{ textAlign: 'right' }}>{shown.rWhy}</Caption> : null}
              {r && crankTierHint(shown.rQ) ? <Caption style={{ textAlign: 'right' }}>{crankTierHint(shown.rQ)}</Caption> : null}
              {/* E34: a loaded start's R, marked (crankShown.loaded). */}
              {r && shown.loaded ? <Caption style={{ textAlign: 'right' }}>{LOADED_START_MARK}</Caption> : null}
            </>
          );
          // A.9 row 39: the pill says where the start graph is; "Download graph" is a 44-pt target (A.4.3).
          const graphPill = haveWave.has(`${item.deviceId}:${item.seq}`)
            ? <Pill label="Start graph saved" color={t.good} />
            : live && item.deviceId === deviceId
              ? <Pressable
                  testID="history-row-get-graph"
                  onPress={(e) => { e.stopPropagation?.(); void fetchWave(item); }}
                  accessibilityRole="button"
                  hitSlop={{ top: 10, bottom: 10, left: 8, right: 8 }}
                  style={{ minHeight: 28, justifyContent: 'center' }}
                >
                  <Pill
                    label={fetching === item.seq ? 'Getting…' : 'Download graph'}
                    color={t.textDim}
                  />
                </Pressable>
              : null;
          const open = () => router.push(`/crank/${item.deviceId}:${item.seq}?vehicle=${id}${item.batteryId && item.batteryId !== curBatteryId ? `&battery=${item.batteryId}` : ''}`);
          if (table) {
            // Expanded: one row of a table - verdict (120), date (150), the unchanged detail line (flex), mΩ and tier
            // (110, right-aligned), graph pill (150).
            return (
              <Card onPress={open} style={{ paddingVertical: space.md }}>
                <Row style={{ alignItems: 'flex-start' }} gap={space.md}>
                  <View style={{ width: 120 }}>{verdictPills}</View>
                  <View style={{ width: 150 }}>{when}{pastBattery}</View>
                  <View style={{ flex: 1, minWidth: 0 }}>{detail}</View>
                  <View style={{ width: 110, alignItems: 'flex-end', gap: 4 }}>{resistance}</View>
                  <View style={{ width: 150, alignItems: 'flex-end' }}>{graphPill}</View>
                </Row>
              </Card>
            );
          }
          return (
            <Card onPress={open} style={{ paddingVertical: space.md }}>
              <Row style={{ justifyContent: 'space-between' }}>
                <View style={{ flex: 1, gap: 2 }}>
                  {verdictPills ? <View style={{ marginBottom: 2 }}>{verdictPills}</View> : null}
                  {when}
                  {pastBattery}
                  {detail}
                </View>
                {/* ⚠️ BOUNDED, OR A LONG CAPTION TAKES THE ROW (Chris, 2026-10-22): an unbounded right column grew to
                    its caption's full width and squeezed the date and dip on the left to nothing. */}
                <View style={{ alignItems: 'flex-end', gap: 4, maxWidth: '45%', flexShrink: 1, marginLeft: space.sm }}>
                  {resistance}
                  {graphPill}
                </View>
              </Row>
            </Card>
          );
        }}
      />
    </Screen>
  );
}
