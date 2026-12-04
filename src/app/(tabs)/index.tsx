import React, { useCallback, useState } from 'react';
import { FlatList, RefreshControl, View } from 'react-native';
import { useFocusEffect } from 'expo-router';
import { useRouter } from '../../ui/nav';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { useShallow } from 'zustand/react/shallow';

import { useApp } from '../../state/store';
import { useAlertCounts, useOpenAlerts } from '../../state/alertSelectors';
import { msSinceFleetRefresh } from '../../state/refreshClock';
import { Body, Button, Caption, Card, EmptyState, Heading, Screen } from '../../ui/components';
import { space, useTheme } from '../../ui/theme';
import { fleetCacheLine } from '../../state/fleetCache';
import { Mark, Wordmark } from '../../ui/Wordmark';
import { useRenderOnResume } from '../../lib/clock';
import { useNowS } from '../../ui/clock';
import { contentStyle, useLayout } from '../../ui/layout';
import { attentionCounts } from '../../ui/alertDisplay';
import { UpdatePendingNotice } from '../../ui/UpdatePendingNotice';
import { AttentionBanner } from '../../ui/fleet/AttentionBanner';
import { FleetSkeletons, VehicleCard } from '../../ui/fleet/VehicleCard';
import { liveReadingS } from '../../domain/syncHealth';

/** Coming back to Home re-grades the fleet only when the last refresh is older than this. */
export const HOME_FOCUS_REFRESH_MS = 60_000;

/**
 * The live frame's time is read in steps of this many seconds, so 2 Hz telemetry re-renders My Vehicles at most once
 * a step (APP-09), and "Updated" still reads "just now" (under fmtAgo's 90 s) while the monitor streams.
 */
export const LIVE_STAMP_STEP_S = 30;

export default function FleetScreen() {
  useRenderOnResume();
  const t = useTheme();
  // E46 (spec C.0: added directly after useTheme). The width decides the grid (A.8.1); the clock is state, read once
  // here and passed down (B.3a); the open alerts are the store's, active vehicles only, one per vehicle and kind (E46
  // data track); and which cards have "How sure is this?" open is held here, so a resize that changes the column count
  // (a new FlatList key, so a remount) does not close them.
  const L = useLayout();
  const nowS = useNowS();
  const openAlerts = useOpenAlerts();
  const [openCards, setOpenCards] = useState<ReadonlySet<string>>(() => new Set());
  const router = useRouter();
  const insets = useSafeAreaInsets();
  // ⚠️ A SELECTOR, NOT A BARE useApp() (APP-09): the bare hook re-rendered this
  // screen on every store write, including 2 Hz telemetry it never shows.
  // E46 QA-D: the live frame only as a stepped time (LIVE_STAMP_STEP_S), never the frame itself.
  const {
    fleet, ready, refreshFleet, pushToCloud, startupError, startupPhase, init, fleetCachedAt, fleetRefreshError, alertsCheckedAt,
    activeDeviceId, liveStampS,
  } = useApp(useShallow((s) => {
    const live = s.connection.phase === 'ready' ? liveReadingS(s.telemetry) : null;
    return {
      fleet: s.fleet, ready: s.ready, refreshFleet: s.refreshFleet, pushToCloud: s.pushToCloud,
      startupError: s.startupError, startupPhase: s.startupPhase, init: s.init,
      fleetCachedAt: s.fleetCachedAt, fleetRefreshError: s.fleetRefreshError, alertsCheckedAt: s.alertsCheckedAt,
      activeDeviceId: s.activeDeviceId,
      liveStampS: live != null ? live - (live % LIVE_STAMP_STEP_S) : null,
    };
  }));
  // ⚠️ A LIVE FRAME IS A READING (syncHealth.liveReadingS), for the ONE car whose own board this device holds: the
  // vehicle screen's rule (its isLive), so a car whose board has moved on, or another car, is never made current by it.
  const liveSFor = (item: (typeof fleet)[number]) =>
    !item.movedBoard && activeDeviceId != null && item.device?.device_id === activeDeviceId ? liveStampS : null;
  // F1: while the cards are the fleet kept from the last launch, say how old they are (and if the refresh
  // behind them failed). Gone the moment this launch's own refresh lands.
  const cacheLine = fleetCacheLine({ fleetCachedAt, fleetRefreshError }, nowS * 1000);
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
  // E46 A.8.1: the banner counts VEHICLES with an open warn or critical alert (attentionCounts); info never banners.
  const counts = useAlertCounts();
  const attention = counts.attention > 0 ? attentionCounts(openAlerts, fleet, nowS) : NO_ATTENTION;
  // The store's alertsCheckedAt is milliseconds; batteryStatus reads it (for "Why this status" only) in seconds.
  const alertsCheckedAtS = alertsCheckedAt != null ? Math.floor(alertsCheckedAt / 1000) : null;
  const toggleCard = (id: string, open: boolean) => setOpenCards((cur) => {
    if (cur.has(id) === open) return cur;
    const next = new Set(cur);
    if (open) next.add(id); else next.delete(id);
    return next;
  });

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
    <Card style={{ borderWidth: 1, borderColor: t.bad }}>
      <Heading style={{ color: t.badText }}>{updateFailed ? 'Could not update' : 'Could not start'}</Heading>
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
          <View style={[contentStyle(L, 'reading'), { paddingTop: L.pad }]}>{startupCard}</View>
        ) : <EmptyState
          title="No vehicles yet"
          body="BatteryBuddy watches your car battery's charge and health. Add a monitor to get started."
          action={
            <View style={{ width: Math.min(360, Math.max(0, L.contentWidth('dashboard') - 2 * space.lg)) }}>
              {/* The sign-in escape hatch that used to live here is gone on
                  purpose: there is a login gate in front of the app now, so
                  nobody can reach an empty fleet while signed out, and Settings
                  is a permanent tab rather than a link buried in a list footer
                  that this early-returning branch never rendered. */}
              <Button testID="fleet-empty-add" label="Add a monitor" onPress={() => router.push('/connect')} />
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

  // E46 A.8.1. ⚠️ columnWrapperStyle ONLY WHEN n > 1: FlatList throws "columnWrapperStyle not supported for single
  // column lists" (FlatList.js:504-510), in production too, so the naive version crashes every phone. The key changes
  // with n because React Native cannot change numColumns on a mounted list (FlatList.js:458-459). The wide cards (the
  // vehicle hero's composition, gauges at L.gauge.size) are one column, at expanded, for 2 vehicles or fewer.
  const wide = L.sizeClass === 'expanded' && fleet.length > 0 && fleet.length <= 2;
  const n = wide ? 1 : Math.max(1, Math.min(L.fleetColumns, fleet.length));
  const cellWidth = n > 1 ? L.columnWidth('dashboard', n) : undefined;

  return (
    <Screen>
      {/* `fleet-wide` marks the wide shape on a wrapper that is ALWAYS there (only its testID changes, as Columns does),
          so the list keeps its own `fleet-list` at every width (spec D.1: every 390 testID at every width). */}
      <View style={{ flex: 1 }} testID={wide ? 'fleet-wide' : undefined}>
        <FlatList
          key={`cols${n}`}
          testID="fleet-list"
          data={fleet}
          numColumns={n}
          columnWrapperStyle={n > 1 ? { gap: L.gap, alignItems: 'stretch' } : undefined}
          keyExtractor={(v) => v.vehicle.id}
          extraData={[openCards, nowS, L, openAlerts, alertsCheckedAtS, activeDeviceId, liveStampS]}
          contentContainerStyle={[contentStyle(L, 'dashboard'), { paddingTop: L.pad, paddingBottom: insets.bottom + 90, gap: L.gap }]}
          refreshControl={<RefreshControl refreshing={refreshing} onRefresh={onRefresh} tintColor={t.textDim} />}
          ListHeaderComponent={
            <View style={{ gap: space.sm }}>
            {startupCard}
            {/* The data track's slot (spec C.3, C.9): the update-pending notice, first after the startup card. It renders
                nothing unless an update is waiting. */}
            <UpdatePendingNotice />
            {/* F1: a first launch (no cached fleet) waits for the refresh; say so, over two skeleton cards. */}
            {!ready && !startupCard ? <Caption>Loading your vehicles…</Caption> : null}
            {cacheLine ? (
              <Caption style={{ color: fleetRefreshError ? t.watchText : t.textDim }}>{cacheLine}</Caption>
            ) : null}
            <AttentionBanner counts={attention} onPress={() => router.push('/alerts')} />
            </View>
          }
          ListEmptyComponent={!ready && !startupCard ? <FleetSkeletons /> : null}
          renderItem={({ item }) => (
            <View style={{ width: cellWidth ?? '100%' }}>
              <VehicleCard
                summary={item}
                onPress={() => router.push(`/vehicle/${item.vehicle.id}`)}
                nowS={nowS}
                alerts={openAlerts}
                alertsCheckedAtS={alertsCheckedAtS}
                wide={wide}
                detailsOpen={openCards.has(item.vehicle.id)}
                onToggleDetails={(open) => toggleCard(item.vehicle.id, open)}
                liveS={liveSFor(item)}
              />
            </View>
          )}
          ListFooterComponent={
            <View style={{ marginTop: space.lg, alignItems: 'center' }}>
              <Button testID="fleet-add-monitor" label="Add a monitor" variant="secondary" fullWidth={false}
                style={{ alignSelf: 'center', width: '100%' }} onPress={() => router.push('/connect')} />
            </View>
          }
        />
      </View>
    </Screen>
  );
}

/** No vehicle needs attention: the banner is hidden. */
const NO_ATTENTION = Object.freeze({ criticalVehicles: 0, warnVehicles: 0, badge: 0, anyCritical: false });
