import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { ActivityIndicator, FlatList, View, Text, Pressable, useWindowDimensions, Alert } from 'react-native';
import { useLocalSearchParams, useNavigation } from 'expo-router';
import { useRouter } from '../../ui/nav';

import * as DB from '../../db';
import { markCrankContext, markFrozenTemps } from '../../lib/tempHealth';
import { useApp } from '../../state/store';
import { boardOf } from '../../state/fleetSort';
import { deviceTimeline } from '../../state/fleetHealth';
import { CFlag, Chemistry, type CrankEvent } from '../../device/contract';
import { internalResistance, measurementRefusal, notAStart, restedAnchorBefore, resistanceTrendPoints, WEAR_TREND_MIN_DAYS, type GradedCrank, type ResistanceTrendPoint } from '../../domain/estimation';
import { crankDqExcludedBy, crankRExcludedBy, dqWindowWords, resistanceChartSeries } from '../../domain/history';
import { crankShown, crankTierHint, LOADED_START_MARK } from '../../domain/crankShown';
import { recordIsNotAStart } from '../../domain/looseStarts';
import { computeWeakVerdicts, type VerdictCache } from '../../lib/weakVerdicts';
import { Caption, Card, DetailsToggle, EmptyState, MoreText, Pill, Row, Screen, SectionHeader } from '../../ui/components';
import { ResistanceChart } from '../../ui/ResistanceChart';
import { space, type as T, useTheme } from '../../ui/theme';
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

/** A start and the board that recorded it: seq is only unique per board. */
type BoardCrank = GradedCrank & { deviceId: string };

export default function HistoryScreen() {
  const { id } = useLocalSearchParams<{ id: string }>();
  const t = useTheme();
  const router = useRouter();
  const nav = useNavigation();
  const { width } = useWindowDimensions();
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

  useEffect(() => { nav.setOptions({ title: summary ? `${summary.vehicle.name} history` : 'History' }); }, [nav, summary]);

  const load = useCallback(async () => {
    const earlier = earlierRef.current ?? [];
    if (!deviceId && !earlier.length) return;
    const byBoard = new Map<string, CrankEvent[]>();
    if (deviceId) {
      byBoard.set(deviceId, summary?.movedBoard && summary.battery
        ? await DB.listCranksForBattery(deviceId, summary.battery.id, HISTORY_LIMIT)
        : await DB.listCranks(deviceId, HISTORY_LIMIT, summary?.battery?.id ?? null));
    }
    for (const b of earlier) {
      // Not the old battery's starts, once this car has a new one: the same rule as the headline (fleetHealth).
      const fromS = summary?.battery?.installed_at ?? 0;
      byBoard.set(b.deviceId, [...(byBoard.get(b.deviceId) ?? []),
        ...(await DB.listCranksForBatteries(b.deviceId, b.batteryIds, HISTORY_LIMIT)).filter((c) => (c.epochS ?? 0) >= fromS)]);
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
      rows.push(...marked.map((c) => ({ ...c, deviceId: board })));
    }
    if (earlier.length) rows = rows.sort((x, y) => (y.epochS ?? 0) - (x.epochS ?? 0) || y.seq - x.seq).slice(0, HISTORY_LIMIT);
    // ⚠️ UNMARKED CRANKS HAVE NO dqKinds, SO EVERY WINDOW CHECK WOULD PASS THEM (B4.2 review round 5): the chart
    // would plot ground-test starts and the rows would print their R. Withhold both instead.
    setMarksFailed(failed);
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
  const graded = useMemo(() => {
    const points: ResistanceTrendPoint[] = [];
    let refusedN = 0;
    let noRN = 0;
    for (const board of new Set(cranks.map((c) => c.deviceId))) {
      // seq is only unique per board, so each is counted on its own. summary.crankAnchors already holds every board's.
      const rows = cranks.filter((c) => c.deviceId === board);
      const anchors = crankAnchors ?? [];
      const boardChem = (board === deviceId ? chem : earlierBoards?.find((b) => b.deviceId === board)?.chemistry ?? chem) as Chemistry;
      const pts = marksFailed ? [] : resistanceTrendPoints(rows, { chemistry: boardChem, anchors });
      points.push(...pts);
      const starts = rows.filter((c) => c.epochS != null && !notAStart(c));
      const plotted = new Set(pts.map((p) => p.seq));
      const refused = starts.filter((c) => !plotted.has(c.seq)
        && measurementRefusal(c, boardChem, restedAnchorBefore(anchors, c.epochS)) != null).length;
      refusedN += refused;
      noRN += starts.filter((c) => !plotted.has(c.seq)).length - refused;
    }
    const chart = resistanceChartSeries(points);
    const trend = chart.points;
    return { chart, trend, refusedN, noRN, restedN: trend.filter((p) => p.rested).length };
  }, [cranks, marksFailed, chem, crankAnchors, earlierBoards, deviceId]);

  // ⚠️ HIDDEN, NOT DELETED (Chris, 2026-11-05). A record that was never a start (733a #79-84) stays in the database
  // and one tap away; it just does not sit in the list of starts or inflate its count.
  const [showNotStarts, setShowNotStarts] = useState(false);
  const notStartN = useMemo(() => cranks.filter(recordIsNotAStart).length, [cranks]);
  const listed = useMemo(
    () => (showNotStarts ? cranks : cranks.filter((c) => !recordIsNotAStart(c))),
    [cranks, showNotStarts]);

  if (!cranks.length) {
    if (!loaded) {
      return <Screen><View style={{ padding: space.xxl, alignItems: 'center', gap: space.sm }}><ActivityIndicator /><Caption>Loading starts…</Caption></View></Screen>;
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
  const trendSpanDays = trend.length > 1
    ? (trend[trend.length - 1].t - trend[0].t) / 86400
    : 0;
  const trendIsWear = trendSpanDays >= WEAR_TREND_MIN_DAYS;

  const chartW = width - space.lg * 4;
  const listHeading = (
    <View>
      <SectionHeader title={historyCountLabel(cranks.length, HISTORY_LIMIT, notStartN)} />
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

  return (
    <Screen>
      <FlatList
        data={listed}
        keyExtractor={(c) => `${c.deviceId}:${c.seq}`}
        contentContainerStyle={{ padding: space.lg, gap: space.sm, paddingBottom: 60 }}
        ListHeaderComponent={
          trend.length > 3 ? (
            <View style={{ marginBottom: space.md }}>
              <SectionHeader title="Internal resistance over time (at 25 °C)" />
              <Card>
                <ResistanceChart points={trend} width={chartW} color={t.watch} />
                {/* ⚠️ NOT BEHIND THE TOGGLE: a start missing from the chart is not something the line can say. */}
                {refusedN > 0 || noRN > 0 ? (
                  <Caption style={{ marginTop: space.sm }}>
                    {(refusedN > 0 ? `${refusedN} start${refusedN === 1 ? ' is' : 's are'} not plotted: the health figure refuses ${refusedN === 1 ? 'it' : 'them'} (open one for why). ` : '')
                      + (noRN > 0 ? `${noRN} start${noRN === 1 ? ' is' : 's are'} not plotted: no internal resistance was measured on ${noRN === 1 ? 'it' : 'them'}. ` : '')}
                  </Caption>
                ) : null}
                <MoreText testID="history-chart-about-toggle" style={{ marginTop: space.sm }}>
                <Caption>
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
                    ? `These ${trend.length} starts span ${Math.round(trendSpanDays)} days. A start after a long cold soak still reads `
                      + 'higher than a warm restart, and the season moves it, so a rise over weeks is not wear on its own. Wear shows as a '
                      + 'rise that persists at matching temperatures over months; the end-of-life card says when there is one.'
                    : `These ${trend.length} starts span ${trendSpanDays < 1 ? 'less than a day' : `${Math.round(trendSpanDays)} days`}, `
                      + 'which is far too short to show wear: what the line shows is the scatter between starts. '
                      + 'Wear shows only as a rise that persists over months at matching temperatures.'}
                </Caption>
                </MoreText>
              </Card>
              {listHeading}
            </View>
          ) : (
            <View>
              {marksFailed ? (
                <Card style={{ marginBottom: space.md }}>
                  <Caption style={{ color: t.watch }}>{HISTORY_MARKS_FAILED_TEXT}</Caption>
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
          return (
            <Card onPress={() => router.push(`/crank/${item.deviceId}:${item.seq}?vehicle=${id}`)} style={{ paddingVertical: space.md }}>
              <Row style={{ justifyContent: 'space-between' }}>
                <View style={{ flex: 1 }}>
                  <Text style={[T.body, { color: t.text, fontWeight: '600' }]}>
                    {item.epochS ? new Date(item.epochS * 1000).toLocaleString([], { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' }) : crankIdentityText(item)}
                  </Text>
                  <Caption>
                    {fault ? 'Not a start - a monitor fault (current read into the battery)'
                      : partial ? 'Partly recorded - the monitor missed part of this event, so its dip and current are not this start\'s'
                      : `dipped to ${item.vMin.toFixed(2)} V · ${Math.abs(item.iPeak).toFixed(0)} A${marksFailed ? ' (not graded: data-quality marks unread)' : shown.currentExcluded ? ' (current not a measurement here)' : ''}${item.tempFrozen ? ' · temperature stuck' : tempExcluded ? ' · temperature not a measurement' : marksFailed ? '' : item.tempC != null ? ` · ${item.tempC.toFixed(0)} °C` : ''}${rExcluded.length ? ` · ${dqWindowWords(rExcluded)} window` : ''}`}
                  </Caption>
                </View>
                {/* ⚠️ BOUNDED, OR A LONG CAPTION TAKES THE ROW (Chris, 2026-10-22): an unbounded right column grew to
                    its caption's full width and squeezed the date and dip on the left to nothing. */}
                <View style={{ alignItems: 'flex-end', gap: 4, maxWidth: '45%', flexShrink: 1, marginLeft: space.sm }}>
                  <Text style={[T.label, { color: weak === true ? t.watch : t.textDim, fontVariant: ['tabular-nums'] }]}>
                    {r ? `${(r * 1000).toFixed(1)} mΩ` : fault ? 'not a start' : '—'}
                  </Text>
                  {!r && !fault && !partial && !rExcluded.length && !marksFailed && shown.rWhy ? <Caption style={{ textAlign: 'right' }}>{shown.rWhy}</Caption> : null}
                  {r && crankTierHint(shown.rQ) ? <Caption style={{ textAlign: 'right' }}>{crankTierHint(shown.rQ)}</Caption> : null}
                  {/* E34: a loaded start's R, marked (crankShown.loaded). */}
                  {r && shown.loaded ? <Caption style={{ textAlign: 'right' }}>{LOADED_START_MARK}</Caption> : null}
                  <Row gap={6}>
                    {partial ? <Pill label="Partly recorded" color={t.watch} /> : null}
                    {weak === true ? <Pill label="Weak" color={t.watch} /> : null}
                    {haveWave.has(`${item.deviceId}:${item.seq}`)
                      ? <Pill label="Graph" color={t.good} />
                      : live && item.deviceId === deviceId
                        ? <Pressable
                            onPress={(e) => { e.stopPropagation?.(); void fetchWave(item); }}
                            hitSlop={8}
                          >
                            <Pill
                              label={fetching === item.seq ? 'Getting…' : 'Get graph'}
                              color={t.textDim}
                            />
                          </Pressable>
                        : null}
                  </Row>
                </View>
              </Row>
            </Card>
          );
        }}
      />
    </Screen>
  );
}
