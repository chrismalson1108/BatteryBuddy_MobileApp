import React, { useCallback, useState } from 'react';
import { FlatList, Pressable, RefreshControl, View, Text } from 'react-native';
import { useFocusEffect } from 'expo-router';
import { useRouter } from '../../ui/nav';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { useShallow } from 'zustand/react/shallow';

import { useApp, type VehicleSummary } from '../../state/store';
import { msSinceFleetRefresh } from '../../state/refreshClock';
import { stopForReading } from '../../domain/socCharge';
import { Body, Button, Caption, Card, EmptyState, HealthDot, Heading, Pill, Row, Screen, Sparkline, Title } from '../../ui/components';
import { healthColor, healthLabel, radius, severityColor, space, type as T, useTheme } from '../../ui/theme';
import { MIN_CRANKS_FOR_A_BAND, chargeFigure, displaySoh } from '../../domain/estimation';
import { chargeLabelLine, headlineCcaRangeShort, gaugeView, tierReasonLine, untieredProvisionalLine } from '../../domain/vehicleView';
import { Chemistry } from '../../device/contract';
import { staleSyncShort } from '../../domain/syncHealth';
import { fleetCacheLine } from '../../state/fleetCache';
import { Mark, Wordmark } from '../../ui/Wordmark';

/** Coming back to Home re-grades the fleet only when the last refresh is older than this. */
export const HOME_FOCUS_REFRESH_MS = 60_000;

export default function FleetScreen() {
  const t = useTheme();
  const router = useRouter();
  const insets = useSafeAreaInsets();
  // ⚠️ A SELECTOR, NOT A BARE useApp() (APP-09): the bare hook re-rendered this
  // screen on every store write, including 2 Hz telemetry it never shows.
  const { fleet, alerts, ready, refreshFleet, pushToCloud, startupError, startupPhase, init, fleetCachedAt, fleetRefreshError } = useApp(useShallow((s) => ({
    fleet: s.fleet, alerts: s.alerts, ready: s.ready, refreshFleet: s.refreshFleet, pushToCloud: s.pushToCloud,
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

  const critical = alerts.filter((a) => a.severity === 'critical').length;
  const warnings = alerts.filter((a) => a.severity === 'warn').length;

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
          {alerts.length ? (
            <Pressable onPress={() => router.push('/alerts')}>
              <View style={{
                flexDirection: 'row', alignItems: 'center', gap: space.md, padding: space.md,
                borderRadius: radius.md, marginBottom: space.xs,
                backgroundColor: (critical ? t.bad : t.watch) + '18',
                borderWidth: 1, borderColor: (critical ? t.bad : t.watch) + '40',
              }}>
                <HealthDot color={critical ? t.bad : t.watch} size={12} />
                <View style={{ flex: 1 }}>
                  <Text style={[T.label, { color: critical ? t.bad : t.watch }]}>
                    {critical ? `${critical} need${critical === 1 ? 's' : ''} attention now` : `${warnings} thing${warnings === 1 ? '' : 's'} to watch`}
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
  const { vehicle, battery, soh, socState, lastSample, worstSeverity, device } = summary;
  // B4.1 (SOH-8, TEM-6(2)): the health colour and label come from the FULL
  // interval of the qualified figure, never from its point - "Replace" is not
  // printed under a range that runs above the replace line.
  const hq = displaySoh(soh) != null ? soh?.q ?? null : null;
  const hv = gaugeView(hq);
  const hc = healthColor(t, hq);
  // Build 45: always a figure, and always saying what it is. A provisional
  // health (no band yet) and an estimated charge are shown muted with their
  // reason; neither moves the pill, the edge bar, the alerts or the order.
  const prov = displaySoh(soh) == null ? summary.sohProvisional ?? null : null;
  const pv = prov?.q ? gaugeView(prov.q) : null;
  const nowS = Math.floor(Date.now() / 1000);
  // B3.2: the inputs fleetCharge built (chargeInputsFor): the engine stop as the log shows it, the board's
  // count, the board's calibration.
  const ci = summary.chargeInputs ?? null;
  const charge = chargeFigure({
    socState,
    reading: lastSample
      ? { epochS: lastSample.epoch_s, volts: lastSample.volts, amps: lastSample.amps, tempC: lastSample.temp_c, tempValid: summary.tempValid !== false }
      : null,
    stopS: lastSample ? stopForReading(ci?.stop, lastSample.epoch_s) : null,
    board: ci?.board ?? null,
    lastRest: summary.lastRest
      ? { volts: summary.lastRest.volts, tempC: summary.lastRest.tempC, ageS: nowS - summary.lastRest.epochS,
          restedS: summary.lastRest.restedS ?? null, drivenSince: summary.lastRest.drivenSince === true,
          // B5.5 (NEW-1): the vehicle screen's exclusion of the same rest (fleetCharge), so both withhold it.
          excluded: summary.lastRest.excluded ?? null }
      : null,
    chemistry: battery?.chemistry ?? Chemistry.Flooded,
    nowS,
    // B3.2: the count's capacity comes from the battery's rating; without it there is no phone count.
    battery,
    cal: ci?.cal ?? (device ? { deviceId: device.device_id } : null),
  });

  // B4.1 (PRE-3): the charge figure's own text, range and tier; '—' when withheld.
  const cv = gaugeView(charge.q);
  const chargeReason = tierReasonLine(cv, [charge.label]);

  // ⚠️ THE LAST GOOD SYNC WHEN THERE IS ONE, NOT last_seen_at ALONE. That is
  // written at connect, so a connect whose download then failed read "Updated
  // just now" over data that was not (Luke-feedback audit #26).
  const updatedAt = summary.syncHealth?.okAt ?? device?.last_seen_at ?? null;
  const lastSeen = updatedAt ? relative(updatedAt) : 'never connected';
  const stale = staleSyncShort(summary.syncHealth, nowS);
  // ⚠️ NEVER socState.soc UNLESS ANCHORED. An unanchored state carries the 0.5
  // placeholder, and rendering it as "50%" is the defect Luke reported on a
  // battery resting at 12.78 V - which is ~100%. chargeFigure reads the
  // battery's voltage instead, and says so.

  return (
    <Card onPress={onPress} style={{ padding: 0, overflow: 'hidden' }}>
      {/* Health is carried by a full-height edge bar as well as colour, so the
          state survives greyscale and colour-blindness. */}
      <View style={{ flexDirection: 'row' }}>
        <View style={{ width: 5, backgroundColor: hc }} />
        <View style={{ flex: 1, padding: space.lg }}>
          <Row style={{ justifyContent: 'space-between', alignItems: 'flex-start' }}>
            <View style={{ flex: 1 }}>
              <Heading>{vehicle.name}</Heading>
              <Caption>
                {[vehicle.year, vehicle.make, vehicle.model].filter(Boolean).join(' ') || 'Vehicle'}
              </Caption>
            </View>
            <Pill label={healthLabel(hq)} color={hc} />
          </Row>

          {/* ⚠️ HALF EACH, TOP-ALIGNED (build 45). A provisional health carries
              a sentence of reason, and with auto-width columns it took the whole
              row and pushed Charge off the card (seen in the simulator). */}
          <Row style={{ marginTop: space.lg, alignItems: 'flex-start' }} gap={space.xl}>
            <View style={{ flex: 1 }}>
              <Caption>Health</Caption>
              <Text style={{ fontSize: 26, fontWeight: '700', color: prov ? t.textDim : hc, fontVariant: ['tabular-nums'] }}>
                {hq ? hv.label : prov ? (pv ? pv.label : `≈${Math.round(prov.soh * 100)}%`) : '—'}
              </Text>
              {/* ⚠️ THE RANGE AND THE TIER ARE PART OF THE NUMBER (B4.1, PRE-4). */}
              {hq ? <Caption>{hv.range ? `${hv.range} · ${hv.tierWord}` : `${hv.tierWord} · ${hv.reason}`}</Caption> : null}
              {/* ⚠️ "no crank data" IS ONLY TRUE OF ONE OF THESE. A vehicle
                  that has never been started with the monitor fitted and one
                  whose starts were all rejected want opposite advice, and the
                  card said the same thing to both. See SohResult.cranksSeen. */}
              {prov
                ? <Caption>{`provisional${pv ? ` · ${pv.range ? `${pv.range} · ` : ''}${pv.tierWord}` : ''} · ${prov.reason}${untieredProvisionalLine(prov) ? ` · ${untieredProvisionalLine(prov)}` : ''}`}</Caption>
                : hq && headlineCcaRangeShort(soh)
                ? <Caption>{headlineCcaRangeShort(soh)}</Caption>
                : hq
                  ? null
                : !soh || soh.cranksSeen === 0
                  ? <Caption>no starts recorded</Caption>
                  : soh.cranksUsable === 0
                    ? <Caption>{soh.cranksSeen} start{soh.cranksSeen === 1 ? '' : 's'}, none usable yet</Caption>
                    : <Caption>{soh.cranksUsable} of {MIN_CRANKS_FOR_A_BAND} usable starts</Caption>}
            </View>

            <View style={{ flex: 1 }}>
              <Caption>Charge</Caption>
              <Text style={{ fontSize: 26, fontWeight: '700', color: charge.kind === 'measured' ? t.text : t.textDim, fontVariant: ['tabular-nums'] }}>
                {cv.label}
              </Text>
              {cv.range ? <Caption>{`${cv.range} · ${cv.tierWord}`}</Caption> : null}
              {/* B4.1 review round 3: a WITHHELD figure says so and why, as the Health block does - not only
                  chargeFigure's label (on the voltage path "estimate, reads high · ..." under a dash). Only
                  when there is a qualifier to withhold: "not measured" (no q) stays as its label says. */}
              {charge.q && cv.tier === 'withheld' ? <Caption>{`${cv.tierWord} · ${cv.reason}`}</Caption> : null}
              {/* B5.4: not the reason a second time (chargeLabelLine). */}
              {chargeLabelLine(charge.label, cv, !!charge.q && cv.tier === 'withheld') ? <Caption>{charge.label}</Caption> : null}
              {/* B4.1 review: why a shown figure has its tier, as on the vehicle gauge. */}
              {chargeReason ? <Caption>{chargeReason}</Caption> : null}
            </View>
            {/* ⚠️ NO "~N mo" (B4.1, SOH-11). The per-crank projection it printed
                is gone (C4); the wear trend's range belongs on the vehicle
                screen with its caveat, and a bare figure here would read as a
                date. The card shows nothing rather than that. */}
          </Row>

          <Row style={{ marginTop: space.md, justifyContent: 'space-between' }}>
            <Caption>{battery ? `${battery.brand ?? 'Battery'}${battery.rated_cca ? ` · ${battery.rated_cca} CCA` : ''}` : 'No battery configured'}</Caption>
            <Caption>Updated {lastSeen}</Caption>
          </Row>
          {stale ? <Caption style={{ marginTop: 2, color: t.watch }}>{stale}</Caption> : null}
        </View>
      </View>
    </Card>
  );
}

function relative(epochS: number): string {
  const s = Math.floor(Date.now() / 1000) - epochS;
  if (s < 90) return 'just now';
  if (s < 3600) return `${Math.floor(s / 60)}m ago`;
  if (s < 86400) return `${Math.floor(s / 3600)}h ago`;
  return `${Math.floor(s / 86400)}d ago`;
}
