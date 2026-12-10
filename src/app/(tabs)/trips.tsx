import React, { useCallback, useMemo, useRef, useState } from 'react';
import { ScrollView, View, Pressable, RefreshControl } from 'react-native';
import { useFocusEffect } from 'expo-router';
import { useRouter } from '../../ui/nav';

import { useApp } from '../../state/store';
import { boardsOf } from '../../state/fleetSort';
import { partlyRecorded } from '../../domain/sohEstimation';
import { cranksWithoutTrip, type Trip } from '../../domain/trips';
import type { CrankEvent } from '../../device/contract';
import { currentCaveat, fmtChargeAh, zeroDriftCaveat } from '../../domain/currentCaveat';
import { currentMeasuredTempC } from '../../domain/measuredTemp';
import { bandText, type TripBands } from '../../domain/tripBands';
import { boardTrips } from '../../lib/tripsData';
import { driveEndWords, type DriveEnd } from '../../domain/driveEnd';
import { driveMotionWords, type DriveMotion } from '../../domain/driveMotion';
import { driveEndsFor } from '../../lib/driveEndData';
import { looseCrankVerdict, looseStartsCaption, NOT_STARTS_CAPTION, type LooseVerdict } from '../../domain/looseStarts';
import {
  Body, Button, Caption, Card, Chevron, DetailsToggle, Divider, GridRows, Heading, Pill, Row, Screen, SectionHeader, SectionRow, Skeleton,
} from '../../ui/components';
import { contentStyle, MEASURE, useLayout } from '../../ui/layout';
import { animateLayout } from '../../ui/motion';
import { driveExcludedText, driveNetColor, driveNetVerdict, driveNetWords, driveSummaryWords } from '../../ui/driveVerdict';
import { space, textOn, useTheme } from '../../ui/theme';
import { crankName } from '../../domain/crankKey';
import { localDayKey, previousDayKey, useLocalDay } from '../../lib/clock';

/** "14 min", "1 h 22 min" — durations read as words, not as 4920 s. */
export function humanDuration(s: number): string {
  if (s < 90) return `${Math.round(s)} s`;
  const m = Math.round(s / 60);
  if (m < 90) return `${m} min`;
  return `${Math.floor(m / 60)} h ${m % 60} min`;
}

/**
 * "Today 7:36 PM", "Yesterday 7:36 PM", "Nov 9 6:34 PM".
 *
 * ⚠️ WHICH DAY IS TODAY IS AN ARGUMENT, NOT A READ OF THE CLOCK (E36). It read `new Date()` when it ran, so a card that
 * rendered at 7 PM and was not rendered again kept saying "Today" the next morning - and the drive cards are memoized.
 * The Trips tab holds today's date key as state (lib/clock useLocalDay) and passes it down, so the day moving renders
 * the cards again. Called with one argument it takes the clock as it is now, as the drive screen's own labels did.
 */
export function whenLabel(epochS: number, today: string = localDayKey()): string {
  const d = new Date(epochS * 1000);
  const time = d.toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' });
  const day = localDayKey(d.getTime());
  if (day === today) return `Today ${time}`;
  if (day === previousDayKey(today)) return `Yesterday ${time}`;
  return `${d.toLocaleDateString([], { month: 'short', day: 'numeric' })} ${time}`;
}

/**
 * The Drives list's day header (E46 spec A.8.5): "Today", "Yesterday", else "Mon, Nov 30" - the E36 day-relative rule
 * whenLabel uses, from the same `today` key held as state, so a header can never say "Today" about yesterday either.
 */
export function dayLabel(epochS: number, today: string = localDayKey()): string {
  const d = new Date(epochS * 1000);
  const day = localDayKey(d.getTime());
  if (day === today) return 'Today';
  if (day === previousDayKey(today)) return 'Yesterday';
  return d.toLocaleDateString([], { weekday: 'short', month: 'short', day: 'numeric' }).replace(/[\u202f\u00a0]/g, ' ');
}

/** "{n} odd reading(s) left out" (E46 A.9 row 37a): the count beside a drive's words, in plain words. */
export const oddReadingsText = (n: number) => `${n} odd reading${n === 1 ? '' : 's'} left out`;

type Loose = { crank: CrankEvent; deviceId: string; verdict: LooseVerdict };

/**
 * Every drive the monitor has recorded.
 *
 * ⚠️ DERIVED FROM THE LOG, NOT RECORDED LIVE. Nothing here needed the phone to
 * be present while the car was moving — see src/domain/trips.ts. That also
 * means this page is populated the first time it opens, over history the board
 * recorded before the page existed.
 *
 * ⚠️ AND CRANKS WITHOUT A TRIP GET THEIR OWN SECTION RATHER THAN BEING HIDDEN.
 * During testing that is most of them: a bench crank in a driveway is a real
 * measurement that belongs to no journey, and a page that only showed trips
 * would look empty while the work was going fine. Since E30 each section is a
 * row that names its count and opens in place, so it is still on the page.
 *
 * E30 (Chris, 2026-11-10: "Update it like we did the vehicles so that it is cleaner, easier to read. We can still see
 * all the information we want, but with a nice drop-down"): the car screen's pattern (E25). Each drive shows when,
 * how long, which car and one line in words; its figures are under its own Details, inset as the car screen's
 * Technical details are. The starts with no drive and the events that were not a start are drop-downs. Nothing was
 * removed: with everything open the tab shows every string it showed before.
 */
export default function TripsScreen() {
  const t = useTheme();
  // E46: the layout from the measured root; the list's width and its cards per row (L.listColumns) come from it.
  const L = useLayout();
  const router = useRouter();
  const fleet = useApp((s) => s.fleet);
  // ⚠️ KEYED ON WHICH BOARDS, NOT ON THE ARRAY (W2-127, appA:APP-08 item 5).
  // The store republishes `fleet` on every refreshFleet - a sync, an estimator
  // row, an alert - and a load keyed on the array re-read fourteen days of log
  // per board each time. What the list depends on is the set of boards; the
  // names and zeroed flags are read through the ref when a load runs.
  const fleetKey = useMemo(() => fleet.map((f) => boardsOf(f).map((b) => b.deviceId).join(',')).join('|'), [fleet]);
  const fleetRef = useRef(fleet);
  fleetRef.current = fleet;
  // ⚠️ ONLY THE NEWEST LOAD MAY WRITE (W2-061). Two loads overlap whenever the
  // fleet changes or the user pulls mid-load, and each awaits SQLite per
  // board - so the older one could finish last and replace the newer list
  // with a stale one. Every load takes a number; a superseded one discards.
  const generation = useRef(0);

  const [trips, setTrips] = useState<Trip[]>([]);
  // ⚠️ THE DEVICE TRAVELS WITH THE CRANK. `seq` is only unique within one
  // monitor, and the crank screen is addressed as deviceId:seq - passing the
  // bare seq navigated to a screen that said "Crank event not found".
  const [loose, setLoose] = useState<Loose[]>([]);
  // ⚠️ THE SPINNER IS FOR A PULL, NOT FOR EVERY LOAD. A focus or fleet reload
  // showing it looked like the tab refreshing itself for no reason.
  const [pulling, setPulling] = useState(false);
  const [names, setNames] = useState<Record<string, string>>({});
  // Plan B4.2 (TEM-5, SOC-8): each drive's net with its band, and each board's caveats generated from the
  // calibration each drive was measured under and a VALID board temperature (B3.4 acceptance: no unknown-board
  // figure where the board is known). The precision (APP-CURRENT) follows the drive's own band.
  const [bandsBy, setBandsBy] = useState<Record<string, TripBands>>({});
  // E47 (Chris, 2026-12-02: "Can you also remove this", of the amber "Amp-hours are approximate" card): each drive's
  // calibration caveat, by trip id, under that drive's own Details as "About these numbers" - no card over the list.
  const [caveatBy, setCaveatBy] = useState<Record<string, string>>({});
  // E47: each drive's end (domain/driveEnd.ts), by trip id - the Drive screen's own decision, from the same evidence.
  const [endBy, setEndBy] = useState<Record<string, DriveEnd>>({});
  const endByRef = useRef<Record<string, DriveEnd>>({});
  // E60: each drive's proven idles (domain/driveMotion.ts), by trip id - the Drive screen's rule on the same inputs.
  const [motionBy, setMotionBy] = useState<Record<string, DriveMotion>>({});
  // ⚠️ "NO DRIVES YET" ONLY ONCE A LOAD HAS SAID SO (perf/smooth-screens). Before the first load landed the empty
  // lists printed "No drives yet" over a board with 28 of them, for as long as the load took.
  // E46 A.6: 'failed' when the first load threw and none has landed since ("Couldn't load drives." + Try again); a
  // reload that fails after a success keeps the list it had.
  const [loadState, setLoaded] = useState<boolean | 'failed'>(false);
  const loaded = loadState === true;
  // E30: the two sections below the drives start closed, as the car screen's do (E13). A closed section renders
  // nothing under its row, so up to 40 rows are not built until someone asks for them.
  const [openSections, setOpenSections] = useState<ReadonlySet<string>>(() => new Set());
  const isOpen = (key: string) => openSections.has(key);
  const toggleSection = (key: string) => setOpenSections((prev) => {
    const next = new Set(prev);
    if (next.has(key)) next.delete(key); else next.add(key);
    return next;
  });

  const load = useCallback(async (byUser: boolean) => {
    const mine = ++generation.current;
    if (byUser) setPulling(true);
    try {
      const all: Trip[] = [];
      const orphans: Loose[] = [];
      const nameBy: Record<string, string> = {};
      const bandBy: Record<string, TripBands> = {};
      const cavBy: Record<string, string> = {};
      const endsBy: Record<string, DriveEnd> = {};
      const idlesBy: Record<string, DriveMotion> = {};
      const nowS = Math.floor(Date.now() / 1000);
      const checked = useApp.getState().cloudSyncedAt;
      const seenBoards = new Set<string>();
      for (const { f, deviceId: dev, untilS: madeUntil, zeroed, ratedAh: boardAh } of fleetRef.current.flatMap((f) => boardsOf(f).map((b) => ({ f, ...b })))) {
        // A board that moved on still has this vehicle's drives; where its new vehicle is listed too, that one reads them.
        if (seenBoards.has(dev) || (f.device?.device_id !== dev && fleetRef.current.some((o) => o.device?.device_id === dev))) continue;
        seenBoards.add(dev);
        nameBy[dev] = f.vehicle.name;
        // The board's drives and their bands (lib/tripsData.ts): the log read, the temperature verdicts, deriveTrips
        // and tripBands, computed as they always were but only when the log, the cranks, the annotations or the
        // calibration have changed since the last load - not on every focus (perf/smooth-screens).
        const { trips: ts, bandBy: boardBands, afterBy, cranks, annotations: anns, annotationsFailed: annsFailed, tempValidAt, newest, motionBy: boardIdles } =
          await boardTrips(dev, { madeUntil, zeroed });
        Object.assign(idlesBy, boardIdles);
        // E47: each drive's end, by the Drive screen's own loader (lib/driveEndData.ts) - no fixes here, so no GPS
        // reason on the list (the Drive screen gives it). An end that says what it said last load keeps its object,
        // so the cards' memo holds.
        Object.assign(endsBy, await driveEndsFor(dev, ts, afterBy, {
          nowS, checkedAtS: checked != null ? Math.floor(checked / 1000) : null, prev: endByRef.current,
        }));
        Object.assign(bandBy, boardBands);
        // ⚠️ THE CURRENT TEMPERATURE, OR NONE (B5.4, D11). This walked back to the newest VALID row, so on 733a's
        // stuck sensor it quoted the band "at the current temperature (20 °C)" (439 mA) where the unknown-temperature
        // band is 795 mA, and the Falcon's line cited 30 °C from a log that ended on 10-01. Only the newest row,
        // only when it is a measurement and current (measuredTemp.currentMeasuredTempC); otherwise null, and the
        // caveat gives the invalid-temperature band and says the board temperature is unknown.
        // Only the newest row counts (currentMeasuredTempC), so it is the only one kept; worked out on every load.
        const tempC = currentMeasuredTempC(newest ? [newest] : [], tempValidAt, Math.floor(Date.now() / 1000));
        const ratedAh = boardAh ?? f.battery?.rated_ah ?? null;
        // Each drive's caveat, from the calibration it was measured under (a zero between two drives gives them
        // different ones), shown under that drive's Details.
        for (const tr of ts) {
          const c = bandBy[tr.id].calApplied;
          const text = currentCaveat(c.zeroed === true, { cal: c, tempC, ratedAh }) ?? zeroDriftCaveat(c, tempC);
          if (text) cavBy[tr.id] = text;
        }
        all.push(...ts);
        // B5.5 (NEW-2): each judged by the crank screen's rule (looseStarts): a "Not a start" fault or a capture with
        // no battery behind it is listed apart, and a start that is not a full measurement says why.
        // Starts up to madeUntil too: on a board that moved on, a later start is the other car's.
        const madeCranks = madeUntil == null ? cranks : cranks.filter((c) => c.epochS != null && c.epochS <= madeUntil);
        orphans.push(...cranksWithoutTrip(madeCranks, ts)
          .map((c) => ({ crank: c, deviceId: dev, verdict: looseCrankVerdict(c, anns, dev, annsFailed) })));
      }
      if (mine !== generation.current) return;
      setTrips(all.sort((a, b) => b.startedAt - a.startedAt));
      setLoose(orphans.sort((a, b) => (b.crank.epochS ?? 0) - (a.crank.epochS ?? 0)).slice(0, 40));
      setNames(nameBy);
      setBandsBy(bandBy);
      setCaveatBy(cavBy);
      endByRef.current = endsBy;
      setEndBy(endsBy);
      setMotionBy(idlesBy);
      setLoaded(true);
    } catch {
      // Only the newest load may say so, and never over a list that loaded before (stale-while-revalidate).
      if (mine === generation.current) setLoaded((prev) => (prev === true ? prev : 'failed'));
    } finally {
      // A superseded pull still stops its spinner; the newer load's result follows.
      if (byUser) setPulling(false);
    }
    // fleetKey is the dependency by design: see the comment where it is made.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [fleetKey]);

  // ⚠️ "TODAY" IS STATE, AND THE CARDS TAKE IT AS A PROP (E36). The board's drives come from a cache that returns the
  // same objects until the data changes, and a drive card is a memo, so after midnight - or a resume on a new day -
  // nothing it was given had changed and "Today 7:36 PM" stayed on yesterday's drive. The day is re-read on focus
  // here, when the app returns to the foreground and at local midnight (lib/clock).
  const { today, refresh: refreshDay } = useLocalDay();
  useFocusEffect(useCallback(() => { refreshDay(); void load(false); }, [load, refreshDay]));
  // Stable, so a drive card (memo) is not rebuilt when a section above or below it opens.
  const openDrive = useCallback((id: string) => router.push(`/trip/${encodeURIComponent(id)}`), [router]);
  const looseStarts = loose.filter((l) => l.verdict.start);
  const looseNot = loose.filter((l) => !l.verdict.start);
  // One row of a section's list, a hairline between rows (E30: one card per section, not one per row).
  // A partly recorded start (sohEstimation.partlyRecorded) is still listed - it was a starter-size draw - but its
  // lowest voltage is not the start's dip, so it gets a pill instead; its `why` says it is not a full measurement.
  const looseRow = ({ crank: c, deviceId, verdict }: Loose, i: number) => {
    const partial = verdict.start && partlyRecorded(c);
    return (
    <View key={`${deviceId}:${c.seq}`}>
      {i ? <Divider /> : null}
      <Pressable
        onPress={() => router.push(`/crank/${deviceId}:${c.seq}`)}
        accessibilityRole="button"
        accessibilityLabel={partial ? `Crank ${crankName(c)}, partly recorded`
          : `Crank ${crankName(c)}, ${verdict.start ? 'dipped to' : 'lowest'} ${c.vMin.toFixed(2)} volts`}
        style={({ pressed }) => ({ opacity: pressed ? 0.7 : 1, paddingVertical: space.xs })}>
        <Row style={{ justifyContent: 'space-between', alignItems: 'baseline' }}>
          <Body>{c.epochS ? whenLabel(c.epochS, today) : `Crank ${crankName(c)}`}</Body>
          {partial
            ? <Row gap={6}><Pill label="Partly recorded" color={t.watch} /><Caption>›</Caption></Row>
            : <Caption>{`${c.vMin.toFixed(2)} V ${verdict.start ? 'dip' : 'lowest'}  ›`}</Caption>}
        </Row>
        {/* ⚠️ THE REASON STAYS UNDER ITS ROW: the dip printed above is not a full measurement without it. */}
        {verdict.why ? <Caption style={{ marginTop: 4, color: textOn(t, t.watch) }}>{verdict.why}</Caption> : null}
      </Pressable>
    </View>
    );
  };
  // The car screen's inset for what sits inside a drop-down (vehicle/[id].tsx, vehicle-technical): a rule down the left.
  const inset = { gap: space.md, marginLeft: space.xs, paddingLeft: space.md, borderLeftWidth: 2, borderLeftColor: t.border } as const;

  // E46 A.8.5: pull-to-refresh reaches the cloud first, as on My vehicles (pushToCloud pulls as well as pushes, checks
  // the network and never throws), then re-reads this device's log.
  const onPull = async () => {
    setPulling(true);
    try { await useApp.getState().pushToCloud(); } catch { /* the re-read below still runs */ }
    await load(true);
  };
  // E46 A.8.5: newest first, grouped by day under "Today" / "Yesterday" / "Mon, Nov 30"; at expanded each day's cards
  // two per row, row-major (left then right is newer then older), so sight and VoiceOver both read in time order.
  const days: { key: string; label: string; trips: Trip[] }[] = [];
  for (const trip of trips) {
    const key = localDayKey(trip.startedAt * 1000);
    const last = days[days.length - 1];
    if (last && last.key === key) last.trips.push(trip);
    else days.push({ key, label: dayLabel(trip.startedAt, today), trips: [trip] });
  }
  const perRow = L.listColumns;

  return (
    <Screen>
      <ScrollView
        contentContainerStyle={[contentStyle(L, 'dashboard'), { paddingTop: L.pad, gap: L.gap, paddingBottom: 60 }]}
        refreshControl={<RefreshControl refreshing={pulling} onRefresh={() => void onPull()} />}
      >
        {loadState === false ? (
          // E46 A.6: two static skeleton cards until the first load lands.
          <View testID="trips-loading" style={{ gap: L.gap }}>
            <Caption>Loading drives…</Caption>
            <Card><Skeleton height={64} /></Card>
            <Card><Skeleton height={64} /></Card>
          </View>
        ) : null}
        {loadState === 'failed' ? (
          <Card testID="trips-failed">
            <Heading>Couldn't load drives.</Heading>
            <View style={{ marginTop: space.md }}>
              <Button label="Try again" variant="secondary" fullWidth={false} onPress={() => { void load(false); }} />
            </View>
          </Card>
        ) : null}
        {loaded && trips.length === 0 && loose.length === 0 ? (
          <Card>
            <Heading>No drives yet</Heading>
            <Body dim>
              A drive appears after the engine has run for a couple of minutes with the monitor fitted. Engine starts
              without a drive are listed at the bottom.
            </Body>
          </Card>
        ) : null}

        {trips.length ? <SectionHeader title={`${trips.length} drive${trips.length === 1 ? '' : 's'}`} /> : null}
        {/* E47 (Chris, 2026-12-02: "Can you also remove this"): no "Amp-hours are approximate" card over the list. The
            list shows no amp-hour figure; each drive's net is under its Details beside its band, with the
            calibration caveat one tap further as "About these numbers". The zeroing state and the instruction to
            zero with the vehicle cable off the busbar stay on the monitor's own screen (Diagnostics). */}
        {days.map((d) => (
          <View key={d.key} testID="trips-day" style={{ gap: L.gap }}>
            <Caption testID="trips-day-header" style={{ color: t.textDim, fontWeight: '600', textTransform: 'uppercase', letterSpacing: 0.7 }}>{d.label}</Caption>
            <GridRows columns={perRow} gap={L.gap} rowTestID="trips-columns">
              {d.trips.map((trip) => (
                <DriveCard key={trip.id} trip={trip} bands={bandsBy[trip.id]} end={endBy[trip.id]} motion={motionBy[trip.id]} caveat={caveatBy[trip.id] ?? null}
                  name={names[trip.deviceId] ?? trip.deviceId} today={today} onOpen={openDrive} fill={perRow > 1}
                  detailsOpen={openSections.has(`drive:${trip.id}`)} caveatOpen={openSections.has(`caveat:${trip.id}`)}
                  setOpenSections={setOpenSections} />
              ))}
            </GridRows>
          </View>
        ))}

        {/* ⚠️ B5.5 (NEW-2): A FAULT IS NOT A START, AND THE CAPTION CLAIMS ONLY WHAT EVERY ROW BACKS. This list said
            "They are full crank measurements either way" over 733a's six "Not a start" faults and three 0.00 V bench
            captures. The crank screen's rule now sorts them (domain/looseStarts.ts). */}
        {looseStarts.length || looseNot.length ? <View style={{ height: space.sm }} /> : null}
        {looseStarts.length ? (
          <>
            <SectionRow testID="trips-loose-starts-toggle"
              title={`${looseStarts.length} start${looseStarts.length === 1 ? '' : 's'} with no drive`}
              summary="The engine turned over, but no drive followed"
              open={isOpen('looseStarts')} onToggle={() => toggleSection('looseStarts')} />
            {isOpen('looseStarts') ? (
              <View testID="trips-loose-starts" style={inset}>
                <Caption>{looseStartsCaption(looseStarts.map((l) => l.verdict))}</Caption>
                <Card style={{ paddingVertical: space.sm }}>{looseStarts.map(looseRow)}</Card>
              </View>
            ) : null}
          </>
        ) : null}
        {looseNot.length ? (
          <>
            {/* A CLOSED ROW STILL SAYS WHAT THESE ARE, in the colour each row's reason is printed in. */}
            <SectionRow testID="trips-not-starts-toggle"
              title={`${looseNot.length} record${looseNot.length === 1 ? '' : 's'} that ${looseNot.length === 1 ? 'was' : 'were'} not a start`}
              summary="Recorded by the monitor, but not engine starts" summaryColor={textOn(t, t.watch)}
              open={isOpen('notStarts')} onToggle={() => toggleSection('notStarts')} />
            {isOpen('notStarts') ? (
              <View testID="trips-not-starts" style={inset}>
                <Caption>{NOT_STARTS_CAPTION}</Caption>
                <Card style={{ paddingVertical: space.sm }}>{looseNot.map(looseRow)}</Card>
              </View>
            ) : null}
          </>
        ) : null}
      </ScrollView>
    </Screen>
  );
}

/**
 * One drive (E30). The simple view: when, how long, which car, and one line - the net charge's direction in words
 * and in its colour, or, for a drive in a window excluded for current, the Drive screen's neutral "Charge not judged
 * on this drive" (driveSummaryWords). The figures (net charge with its band, the alternator's voltage, the starts) are
 * under Details.
 *
 * ⚠️ NO WARNING ON THE LIST (Chris, 2026-12-02: "Can you just remove the warnings period"; E46 A.8.5). The excluded
 * drive's refusal, which used to sit here in the watch colour, is the first line under Details, in plain text, ABOVE
 * the net figure it qualifies. The simple view still gives no direction for that drive (the honesty rule): the neutral
 * words say less than the refusal, never more, and the reason is one tap away.
 *
 * ⚠️ NO AMP-HOUR FIGURE IN THE SIMPLE VIEW, SO NONE WITHOUT ITS BAND. The net prints only under Details, beside its
 * band, below the refusal that qualifies it; the implausible-readings count stays in the simple view.
 *
 * ⚠️ Details IS NOT INSIDE THE CARD'S PRESSABLE (the fleet card's rule): a Pressable is one element to VoiceOver,
 * so a control nested in it cannot be reached. The top of the card opens the drive; the row under it opens Details.
 */
const DriveCard = React.memo(function DriveCard({ trip, bands, end, motion, caveat, name, today, onOpen, fill = false, detailsOpen, caveatOpen, setOpenSections }: {
  trip: Trip; bands: TripBands | undefined; end: DriveEnd | undefined;
  /** E60: the drive's proven idles; shown only once its end is settled, as the Drive screen shows them. */
  motion: DriveMotion | undefined;
  caveat: string | null; name: string; today: string;
  onOpen: (id: string) => void;
  /** In a row of two (expanded): fill the cell, so the cards in a row are the same height (A.8.5). */
  fill?: boolean;
  /**
   * Whether this drive's Details is open, held by the screen (key `drive:{id}`). ⚠️ NOT THE CARD'S OWN STATE: the
   * grid's rows regroup when the window crosses 900 pt, which remounts each card, and an open Details must survive a
   * resize (E46 D.1 item 6). The setter is React's, so it is stable and the memo still holds.
   */
  detailsOpen: boolean;
  /** Whether its nested "About these numbers" is open (key `caveat:{id}`), held by the screen for the same reason. */
  caveatOpen: boolean;
  setOpenSections: React.Dispatch<React.SetStateAction<ReadonlySet<string>>>;
}) {
  const t = useTheme();
  const open = detailsOpen;
  const toggleKey = (key: string) => setOpenSections((prev) => {
    const next = new Set(prev);
    if (next.has(key)) next.delete(key); else next.add(key);
    return next;
  });
  const verdict = driveNetVerdict(trip, bands);
  const color = driveNetColor(t, verdict);
  // E47: an open end's figures say so ("so far", "at least"); an ended drive's carry no label (domain/driveEnd.ts).
  const endWords = end ? driveEndWords(end) : null;
  const soFar = endWords?.soFar ?? '';
  // E60 (Chris, 2026-12-09: "Why are these trips saying so long"): a settled drive shows the time it moved, and its
  // proven idling under the name - the Drive screen's words (domain/driveMotion.ts driveMotionWords).
  const idle = motion && end?.state === 'ended' && !end.provisional ? driveMotionWords(motion, humanDuration) : null;
  const duration = idle ? humanDuration(idle.shownS)
    : endWords ? endWords.duration(humanDuration(trip.durationS)) : humanDuration(trip.durationS);
  const netWords = driveNetWords(verdict);
  const words = netWords ? `${netWords}${soFar}` : netWords;
  const excluded = driveExcludedText(bands);
  return (
    <Card style={fill ? { padding: 0, overflow: 'hidden', flex: 1 } : { padding: 0, overflow: 'hidden' }}>
      <Pressable onPress={() => onOpen(trip.id)}
        accessibilityRole="button"
        accessibilityLabel={`Drive on ${whenLabel(trip.startedAt, today)}, ${duration}${idle ? idle.spoken : ''}${endWords?.status ? `, ${endWords.status.toLowerCase()}` : ''}`}
        style={({ pressed }) => ({ opacity: pressed ? 0.75 : 1, padding: space.lg, paddingBottom: 0 })}>
        <Row style={{ justifyContent: 'space-between' }} gap={space.sm}>
          <Heading numberOfLines={1} style={{ flexShrink: 1 }}>{whenLabel(trip.startedAt, today)}</Heading>
          <Row gap={space.sm}>
            <Body dim>{duration}</Body>
            <Chevron />
          </Row>
        </Row>
        <Caption numberOfLines={1}>{name}</Caption>
        {idle ? <Caption testID="trips-drive-idle">{idle.line}</Caption> : null}
      </Pressable>
      <View style={{ paddingHorizontal: space.lg, paddingBottom: space.lg }}>
        <Row style={{ marginTop: space.md, justifyContent: 'space-between', alignItems: 'flex-start' }}>
          <View style={{ flexShrink: 1, alignItems: 'flex-start' }}>
            <Row gap={space.sm} style={{ flexWrap: 'wrap' }}>
              {endWords?.status ? <Pill label={endWords.status} color={t.textDim} /> : null}
              {excluded
                ? <Pill label={driveSummaryWords(verdict)} color={t.textDim} />
                : words ? <Pill label={words} color={color} /> : null}
            </Row>
          </View>
          <View style={{ paddingTop: 3 }}>
            <DetailsToggle testID="trips-drive-details-toggle" title="Details" open={open} onPress={() => toggleKey(`drive:${trip.id}`)} />
          </View>
        </Row>
        {/* E46 A.9 row 37a: the count in plain words; the Drive screen's Details say which guard refused them. */}
        {trip.flaggedSamples > 0 ? (
          <Caption style={{ marginTop: 4 }}>{oddReadingsText(trip.flaggedSamples)}</Caption>
        ) : null}
        {open ? (
          <View testID="trips-drive-details" style={{ marginTop: space.md, marginLeft: space.xs, paddingLeft: space.md, borderLeftWidth: 2, borderLeftColor: t.border }}>
            {/* The reason the simple view gives no direction, in full and in plain text, above the figure it qualifies. */}
            {excluded ? <Caption testID="trips-drive-excluded" style={{ marginBottom: space.sm, maxWidth: MEASURE }}>{excluded}</Caption> : null}
            <Row style={{ justifyContent: 'space-between', alignItems: 'flex-start' }}>
              <View>
                <Caption>{`Net charge${soFar}`}</Caption>
                <Body style={{ color }}>
                  {trip.netAh >= 0 ? '+' : ''}{fmtChargeAh(trip.netAh, bands?.calApplied.zeroed === true)} Ah
                </Body>
                {bands ? <Caption>{bandText(bands.net, 'Ah')}</Caption> : null}
              </View>
              <View>
                <Caption>Alternator</Caption>
                <Body>{trip.meanChargingVolts != null ? `${trip.meanChargingVolts.toFixed(2)} V` : '—'}</Body>
              </View>
              <View>
                <Caption>{`Starts${soFar}`}</Caption>
                <Body>{trip.crankSeqs.length || '—'}</Body>
              </View>
            </Row>
            {/* E47: the end, when it is open or provisional (driveEnd's words). Its reason is on the Drive screen, under
                Ended: the list reads no fixes, so it would give a different reason (lib/driveEndData.ts). */}
            {endWords && end && (end.state !== 'ended' || end.provisional) ? (
              <Caption testID="trips-drive-end" style={{ marginTop: space.sm }}>
                {`${endWords.endLine(whenLabel(end.lastReadingS, today))}. Open the drive for why.`}
              </Caption>
            ) : null}
            {/* E47: the calibration caveat that was the amber card over the list, for this drive, one tap away. MoreText's
                look, but its open state is the screen's (caveatOpen), so it survives the grid regrouping at 900 pt (E46
                A.3.1, D.1 item 6) as Details does. */}
            {caveat ? (
              <View style={{ marginTop: space.sm }}>
                <DetailsToggle testID="trips-drive-caveat-toggle" title="About these numbers" open={caveatOpen}
                  onPress={() => { animateLayout(); toggleKey(`caveat:${trip.id}`); }} />
                {caveatOpen ? <View testID="trips-drive-caveat" style={{ marginTop: space.xs, maxWidth: MEASURE }}><Caption>{caveat}</Caption></View> : null}
              </View>
            ) : null}
          </View>
        ) : null}
      </View>
    </Card>
  );
});
