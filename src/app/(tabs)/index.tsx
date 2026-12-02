import React, { useCallback, useState } from 'react';
import { FlatList, Pressable, RefreshControl, View, Text } from 'react-native';
import { useFocusEffect } from 'expo-router';
import { useRouter } from '../../ui/nav';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { useShallow } from 'zustand/react/shallow';

import { useApp, type VehicleSummary } from '../../state/store';
import { attentionBannerText, useAlertCounts } from '../../state/alertSelectors';
import { msSinceFleetRefresh } from '../../state/refreshClock';
import { Body, Button, Caption, Card, Chevron, DetailsToggle, Divider, EmptyState, HealthDot, Heading, Pill, ProgressBar, Row, Screen, Sparkline, Title } from '../../ui/components';
import { chargeColor, healthColor, healthFigureColor, healthLabel, shownFraction, radius, severityColor, space, type as T, useTheme } from '../../ui/theme';
import { MIN_CRANKS_FOR_A_BAND, displaySoh } from '../../domain/estimation';
import { shownChargeFigure } from '../../domain/shownCharge';
import { chargeClosedHint, chargeLabelLine, headlineCcaRangeShort, gaugeView, movedBoardText, plainFigure, tierReasonLine, untieredProvisionalLine, wideFigureRange } from '../../domain/vehicleView';
import { ago, lastUpdatedAt, staleSyncShort } from '../../domain/syncHealth';
import { fleetCacheLine } from '../../state/fleetCache';
import { Mark, Wordmark } from '../../ui/Wordmark';
import { useRenderOnResume } from '../../lib/clock';

/** Coming back to Home re-grades the fleet only when the last refresh is older than this. */
export const HOME_FOCUS_REFRESH_MS = 60_000;

export default function FleetScreen() {
  useRenderOnResume();
  const t = useTheme();
  const router = useRouter();
  const insets = useSafeAreaInsets();
  // ⚠️ A SELECTOR, NOT A BARE useApp() (APP-09): the bare hook re-rendered this
  // screen on every store write, including 2 Hz telemetry it never shows.
  const { fleet, ready, refreshFleet, pushToCloud, startupError, startupPhase, init, fleetCachedAt, fleetRefreshError } = useApp(useShallow((s) => ({
    fleet: s.fleet, ready: s.ready, refreshFleet: s.refreshFleet, pushToCloud: s.pushToCloud,
    startupError: s.startupError, startupPhase: s.startupPhase, init: s.init,
    fleetCachedAt: s.fleetCachedAt, fleetRefreshError: s.fleetRefreshError,
  })));
  // F1: while the cards are the fleet kept from the last launch, say how old they are (and if the refresh
  // behind them failed). Gone the moment this launch's own refresh lands.
  const cacheLine = fleetCacheLine({ fleetCachedAt, fleetRefreshError }, Date.now());
  const [refreshing, setRefreshing] = useState(false);

  // Not on every focus: every data change refreshes the fleet itself, so coming back to Home only re-grades
  // when the last refresh is over HOME_FOCUS_REFRESH_MS old (Chris, 2026-10-22: back to Home froze the app).
  useFocusEffect(useCallback(() => {
    if (msSinceFleetRefresh() >= HOME_FOCUS_REFRESH_MS) void refreshFleet();
  }, [refreshFleet]));

  const onRefresh = async () => {
    setRefreshing(true);
    // ⚠️ PULL-TO-REFRESH HAS TO REACH THE CLOUD, OR IT ANSWERS THE WRONG
    // QUESTION. It re-read local SQLite only - so the one gesture everybody
    // uses to mean "show me the latest" could not show anything added on
    // another phone, and pulled down on a fleet that was genuinely stale while
    // reporting success. pushToCloud runs the pull as well as the push, checks
    // the network first, and never throws.
    try {
      await pushToCloud();
      await refreshFleet();
    } finally { setRefreshing(false); }
  };

  // ⚠️ E46: THE SELECTORS' COUNTS (state/alertSelectors), NOT state.alerts RAW. That counted archived vehicles'
  // alerts for good and showed the banner for an info row alone, reading "0 things to watch".
  const counts = useAlertCounts();
  const critical = counts.critical;
  const bannerText = attentionBannerText(counts);

  // ⚠️ A DATABASE THAT WOULD NOT OPEN IS NOT AN EMPTY FLEET (W2-056,
  // appA:APP-15). init() sets startupError and still sets ready, so without
  // this the tab said "No vehicles yet" and offered "Add a monitor", which then
  // failed at its first write. The card comes first; Retry re-runs init(),
  // which clears the error itself and is safe to call again.
  // F1: when the launch refresh fails behind a cached fleet, the vehicles ARE loaded (the last computed
  // ones, under the "Could not update. Showing figures as of HH:MM." line), so the card says the update
  // failed rather than "could not load your vehicles" above cards that are on screen.
  const updateFailed = startupPhase === 'load' && fleetCachedAt != null && fleet.length > 0;
  const startupCard = startupError ? (
    <Card style={{ borderWidth: 1, borderColor: t.bad + '60' }}>
      <Heading style={{ color: t.bad }}>{updateFailed ? 'Could not update' : 'Could not start'}</Heading>
      <Body>{updateFailed
        ? `The app could not update your vehicles: ${startupError}. The figures below are the last ones it computed.`
        : startupPhase === 'open'
        ? `The app could not open its database: ${startupError}`
        : startupPhase === 'load'
          ? `The app opened its database but could not load your vehicles: ${startupError}`
          : `The app could not start: ${startupError}`}</Body>
      <Button label="Retry" onPress={() => { void init(); }} style={{ marginTop: space.sm }} />
    </Card>
  ) : null;

  if (ready && fleet.length === 0) {
    return (
      <Screen>
        <View style={{ alignItems: 'center', paddingTop: space.xxl * 1.5 }}>
          <Mark size={54} />
        </View>
        {startupCard ? (
          <View style={{ padding: space.lg }}>{startupCard}</View>
        ) : <EmptyState
          title="No vehicles yet"
          body="Pair a BatteryBuddy monitor to start tracking a battery."
          action={
            <View style={{ gap: space.sm, width: 260 }}>
              {/* The sign-in escape hatch that used to live here is gone on
                  purpose: there is a login gate in front of the app now, so
                  nobody can reach an empty fleet while signed out, and Settings
                  is a permanent tab rather than a link buried in a list footer
                  that this early-returning branch never rendered. */}
              <Button label="Add a monitor" onPress={() => router.push('/connect')} />
            </View>
          }
        />}
        <View style={{ alignItems: 'center', paddingBottom: space.xl, gap: 4 }}>
          <Caption>Built by</Caption>
          <Wordmark size={17} />
        </View>
      </Screen>
    );
  }

  return (
    <Screen>
      <FlatList
        data={fleet}
        keyExtractor={(v) => v.vehicle.id}
        contentContainerStyle={{ padding: space.lg, paddingBottom: insets.bottom + 90, gap: space.md }}
        refreshControl={<RefreshControl refreshing={refreshing} onRefresh={onRefresh} tintColor={t.textDim} />}
        ListHeaderComponent={
          <>
          {startupCard}
          {/* F1: a first launch (no cached fleet) waits for the refresh; say so rather than show an empty list. */}
          {!ready && !startupCard ? <Caption style={{ marginBottom: space.xs }}>Loading your vehicles…</Caption> : null}
          {cacheLine ? (
            <Caption style={{ marginBottom: space.xs, color: fleetRefreshError ? t.watch : t.textDim }}>{cacheLine}</Caption>
          ) : null}
          {bannerText ? (
            <Pressable testID="home-alert-banner" onPress={() => router.push('/alerts')}>
              <View style={{
                flexDirection: 'row', alignItems: 'center', gap: space.md, padding: space.md,
                borderRadius: radius.md, marginBottom: space.xs,
                backgroundColor: (critical ? t.bad : t.watch) + '18',
                borderWidth: 1, borderColor: (critical ? t.bad : t.watch) + '40',
              }}>
                <HealthDot color={critical ? t.bad : t.watch} size={12} />
                <View style={{ flex: 1 }}>
                  <Text style={[T.label, { color: critical ? t.bad : t.watch }]}>
                    {bannerText}
                  </Text>
                  <Caption>Tap to review</Caption>
                </View>
              </View>
            </Pressable>
          ) : null}
          </>
        }
        renderItem={({ item }) => <VehicleCard summary={item} onPress={() => router.push(`/vehicle/${item.vehicle.id}`)} />}
        ListFooterComponent={
          <View style={{ gap: space.sm, marginTop: space.lg }}>
            <Button label="Add a monitor" variant="secondary" onPress={() => router.push('/connect')} />
          </View>
        }
      />
    </Screen>
  );
}

function VehicleCard({ summary, onPress }: { summary: VehicleSummary; onPress: () => void }) {
  const t = useTheme();
  // The card is the two numbers and when they are from; everything said about them is one tap away (E13).
  const [detailsOpen, setDetailsOpen] = useState(false);
  const { vehicle, battery, soh, lastSample, worstSeverity, movedBoard } = summary;
  // B4.1 (SOH-8, TEM-6(2)): the health colour and label come from the FULL
  // interval of the qualified figure, never from its point - "Replace" is not
  // printed under a range that runs above the replace line.
  const hq = displaySoh(soh) != null ? soh?.q ?? null : null;
  const hv = gaugeView(hq);
  const hc = healthColor(t, hq);
  // Build 45: always a figure, and always saying what it is. A provisional health (no band yet) is shown muted with
  // its word and moves neither the pill, the edge bar, the alerts nor the order.
  const prov = displaySoh(soh) == null ? summary.sohProvisional ?? null : null;
  const pv = prov?.q ? gaugeView(prov.q) : null;
  const nowS = Math.floor(Date.now() / 1000);
  // ⚠️ E35: THE VEHICLE SCREEN'S FIGURE, FROM THE SAME FUNCTION ON THE SAME SUMMARY (domain/shownCharge.ts). This card
  // built its own chargeFigure arguments, read its last rest from a different day of the log and gated the reading's
  // temperature more loosely: Luke v2.2 read "—, no reading yet" here beside "100 %, last rest, 21 h ago" on the car's
  // own screen (2026-11-11). The summary's lastRest is the screen's own (fleetCharge, state/restInputs.ts), with its
  // exclusion (B5.5 NEW-1), its temperature verdict (B1.6) and "driven since"; the engine stop, the board's count and
  // the calibration are fleetCharge's chargeInputsFor (B3.2).
  const charge = shownChargeFigure(summary, nowS);

  // B4.1 (PRE-3): the charge figure's own text, range and tier; '—' when withheld.
  const cv = gaugeView(charge.q);
  const chargeReason = tierReasonLine(cv, [charge.label]);

  // ⚠️ THE NEWEST DATA ON THIS PHONE, FROM WHICHEVER PHONE TOOK IT (lastUpdatedAt, Chris 2026-11-04). Not this phone's
  // own last sync, which reads "6d ago" on a car another phone on the account is feeding right now.
  const updatedAt = lastUpdatedAt(summary, nowS);
  const lastSeen = updatedAt ? ago(updatedAt, nowS) : 'never connected';
  const stale = staleSyncShort(summary.syncHealth, nowS, lastSample?.epoch_s ?? null);
  // ⚠️ NEVER socState.soc UNLESS ANCHORED. An unanchored state carries the 0.5
  // placeholder, and rendering it as "50%" is the defect Luke reported on a
  // battery resting at 12.78 V - which is ~100%. chargeFigure reads the
  // battery's voltage instead, and says so.

  const healthText = plainFigure(hq ? hv.label : prov ? (pv ? pv.label : `${Math.round(prov.soh * 100)}%`) : '—');
  const healthFraction = hq ? hv.value01 : prov ? (pv ? pv.value01 : prov.soh) : null;
  const verdict = healthLabel(hq);
  // ⚠️ "no starts recorded" IS ONLY TRUE OF ONE OF THESE. A vehicle that has never been started with the monitor
  // fitted and one whose starts were all rejected want opposite advice. See SohResult.cranksSeen.
  const noHealthWhy = !soh || soh.cranksSeen === 0 ? 'no starts recorded'
    : soh.cranksUsable === 0 ? `${soh.cranksSeen} start${soh.cranksSeen === 1 ? '' : 's'}, none usable yet`
      : `${soh.cranksUsable} of ${MIN_CRANKS_FOR_A_BAND} usable starts`;
  // ⚠️ A REST OF ANY AGE IS NOT A CURRENT CHARGE. With no count to read, chargeFigure quotes the last rest however old
  // it is, driven since or not, with its age beside it, whatever the number: a 100 % beside "Updated just now" would
  // read as the battery now. ⚠️ E40: a figure past the Rough bar keeps its range beside it (E12's rule). The vehicle
  // gauge prints the same line (vehicleView.chargeClosedHint).
  const chargeHint = chargeClosedHint(cv, charge, !!movedBoard);
  const chargeWide = wideFigureRange(cv);
  // ⚠️ NO HEALTH RANGE ON SCREEN (Chris, 2026-11-05, OPEN_WORK E21): what a new battery reads is still being tested.
  const healthHint = prov ? 'provisional' : healthFraction == null ? (hq ? 'withheld' : noHealthWhy) : null;

  return (
    <Card style={{ padding: 0, overflow: 'hidden' }}>
      {/* A verdict is carried by a full-height edge bar as well as colour, so it survives greyscale and
          colour-blindness. No verdict, no bar. */}
      <View style={{ flexDirection: 'row' }}>
        {verdict !== 'Unknown' ? <View testID="fleet-card-edge" style={{ width: 5, backgroundColor: hc }} /> : null}
        <View style={{ flex: 1 }}>
          {/* ⚠️ Details IS NOT INSIDE THIS PRESSABLE. A Pressable is one element to VoiceOver, so a control nested in
              it cannot be reached: the card opens the vehicle, and the row under it opens the card's own details. */}
          <Pressable testID="fleet-card-open" onPress={onPress} accessibilityRole="button"
            style={({ pressed }) => ({ opacity: pressed ? 0.75 : 1, padding: space.lg, paddingBottom: 0 })}>
          <Row style={{ alignItems: 'flex-start' }} gap={space.sm}>
            <View style={{ flex: 1 }}>
              <Heading numberOfLines={1}>{vehicle.name}</Heading>
              <Caption numberOfLines={1}>
                {[vehicle.year, vehicle.make, vehicle.model].filter(Boolean).join(' ') || 'Vehicle'}
              </Caption>
            </View>
            {/* Half the row at most, so the longest verdict wraps instead of squeezing out the vehicle's name. */}
            {verdict !== 'Unknown' ? <View style={{ flexShrink: 1, maxWidth: '50%' }}><Pill label={verdict} color={hc} /></View> : null}
            <View style={{ marginTop: 5 }}><Chevron /></View>
          </Row>

          {/* ⚠️ HALF EACH, TOP-ALIGNED (build 45): neither figure can push the other off the card. */}
          <Row style={{ marginTop: space.lg, alignItems: 'flex-start' }} gap={space.xl}>
            <FleetFigure
              title="State of charge" text={plainFigure(cv.label)} fraction={cv.value01}
              // E24 (Chris, 2026-11-05): coloured by the number, a last rest too; its age stays printed under it.
              color={chargeColor(t, shownFraction(plainFigure(cv.label), cv.value01))}
              hint={chargeHint}
            />
            <FleetFigure
              title="State of health" text={healthText} fraction={healthFraction}
              // E24: by the number on the replace and watch lines, provisional or wide-range too. The pill and the
              // edge bar still come from healthColor/healthLabel, which judge the whole interval.
              color={healthFigureColor(t, shownFraction(healthText, healthFraction))}
              hint={healthHint}
            />
          </Row>
          </Pressable>

          <View style={{ paddingHorizontal: space.lg, paddingBottom: space.lg }}>
          <Row style={{ marginTop: space.md, justifyContent: 'space-between' }}>
            {/* A board that has moved on has no "updated": what is here stops at its last start on this battery. */}
            <Caption testID="fleet-card-updated">{movedBoard ? `Last data ${new Date(movedBoard.lastCrankS * 1000).toLocaleDateString([], { month: 'short', day: 'numeric' })}` : `Updated ${lastSeen}`}</Caption>
            <DetailsToggle testID="fleet-card-details-toggle" title="Details" open={detailsOpen} onPress={() => setDetailsOpen((o) => !o)} />
          </Row>
          {stale ? <Caption style={{ marginTop: 2, color: t.watch }}>{stale}</Caption> : null}

          {detailsOpen ? (
            <View testID="fleet-card-details">
              <Divider />
              <Caption style={{ color: t.textDim, fontWeight: '700' }}>State of charge</Caption>
              {movedBoard ? <Caption>{movedBoardText(movedBoard)}</Caption> : (
              <>
              {/* E40: a figure past the Rough bar has its range beside the number already; the Withheld line follows. */}
              {cv.range && !chargeWide ? <Caption>{`${cv.range} · ${cv.tierWord}`}</Caption> : null}
              {/* B4.1 review round 3: a WITHHELD figure says so and why, as the Health block does - not only
                  chargeFigure's label (on the voltage path "estimate, reads high · ..." under a dash). Only
                  when there is a qualifier to withhold: "not measured" (no q) stays as its label says. */}
              {charge.q && cv.tier === 'withheld' ? <Caption>{`${cv.tierWord} · ${cv.reason}`}</Caption> : null}
              {/* B5.4: not the reason a second time (chargeLabelLine). */}
              {chargeLabelLine(charge.label, cv, !!charge.q && cv.tier === 'withheld') ? <Caption>{charge.label}</Caption> : null}
              {/* B4.1 review: why a shown figure has its tier, as on the vehicle gauge. */}
              {chargeReason ? <Caption>{chargeReason}</Caption> : null}
              {/* E40: an older rest is shown because the newer one gives no number; why, as on the vehicle gauge. */}
              {charge.newerRest ? <Caption testID="fleet-card-newer-rest">{charge.newerRest}</Caption> : null}
              </>
              )}

              <Caption style={{ color: t.textDim, fontWeight: '700', marginTop: space.sm }}>State of health</Caption>
              {/* No range (E21), and no tier word beside a number shown past the Rough bar: it would read "Unknown". */}
              {hq && !wideFigureRange(hv) ? <Caption>{hv.range ? hv.tierWord : `${hv.tierWord} · ${hv.reason}`}</Caption> : null}
              {prov
                ? <Caption>{`provisional${pv ? ` · ${pv.tierWord}` : ''} · ${prov.reason}${untieredProvisionalLine(prov) ? ` · ${untieredProvisionalLine(prov)}` : ''}`}</Caption>
                : hq && headlineCcaRangeShort(soh)
                ? <Caption>{headlineCcaRangeShort(soh)}</Caption>
                : hq
                  ? null
                  : <Caption>{noHealthWhy}</Caption>}
              {/* ⚠️ NO "~N mo" (B4.1, SOH-11). The per-crank projection it printed is gone (C4); the wear trend's
                  range belongs on the vehicle screen with its caveat, and a bare figure here would read as a date. */}

              <Caption style={{ color: t.textDim, fontWeight: '700', marginTop: space.sm }}>Battery</Caption>
              <Caption>{battery ? [battery.brand, battery.rated_cca ? `${battery.rated_cca} CCA` : null, battery.rated_ah ? `${battery.rated_ah} Ah` : null].filter(Boolean).join(' · ') || 'No rating set' : 'No battery configured'}</Caption>
            </View>
          ) : null}
          </View>
        </View>
      </View>
    </Card>
  );
}

/** One figure on the card: what it is, the number in its colour, and a bar for at-a-glance level. */
function FleetFigure({ title, text, fraction, color, hint }: {
  title: string; text: string; fraction: number | null; color: string; hint: string | null;
}) {
  return (
    <View style={{ flex: 1 }}>
      <Caption>{title}</Caption>
      <Text numberOfLines={1} adjustsFontSizeToFit minimumFontScale={0.7}
        style={{ fontSize: 30, fontWeight: '700', color, fontVariant: ['tabular-nums'], marginTop: 2 }}>{text}</Text>
      <View style={{ marginTop: space.xs }}><ProgressBar fraction={fraction ?? 0} color={color} /></View>
      {hint ? <Caption style={{ marginTop: space.xs }}>{hint}</Caption> : null}
    </View>
  );
}
