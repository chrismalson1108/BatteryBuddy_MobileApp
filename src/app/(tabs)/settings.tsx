import React, { useCallback, useEffect, useState } from 'react';
import { ScrollView, View, Text, Alert, Linking, Pressable } from 'react-native';
import { useFocusEffect } from 'expo-router';
import { useRouter } from '../../ui/nav';
import Constants from 'expo-constants';
import * as Updates from 'expo-updates';
import { useShallow } from 'zustand/react/shallow';
import { appVersionLabel } from '../../version';
import { devModeUnlocked, tapForDevMode } from '../../state/devMode';

import * as DB from '../../db';
import { useApp } from '../../state/store';
import { CONTRACT_VERSION } from '../../device/contract';
import { Body, Button, Caption, Card, Divider, Heading, KeyValue, Row, Screen, SectionHeader } from '../../ui/components';
import { space, useTheme } from '../../ui/theme';
import { Wordmark } from '../../ui/Wordmark';
import { exportCsv } from '../../lib/export';
import { isCloudConfigured } from '../../lib/supabase';
import { accountState, type AccountState } from '../../lib/account';
import type { SyncResult } from '../../lib/sync';
import { loadTimeline, seenMs } from '../../lib/problemsData';
import { countNew } from '../../domain/problems';
import { routePermission, type RoutePermission } from '../../lib/locationPermission';

/** "1 crank trace", "2 crank traces"; null for zero. */
function count(n: number, one: string, many = `${one}s`): string | null {
  return n > 0 ? `${n} ${n === 1 ? one : many}` : null;
}

/** "a", "a and b", "a, b and c". */
function list(parts: string[]): string {
  return parts.length < 2 ? parts.join('') : `${parts.slice(0, -1).join(', ')} and ${parts[parts.length - 1]}`;
}

/**
 * What one push SENT, in words, from the store's lastPush.
 *
 * ⚠️ ONLY TWO OF THESE COUNTS ARE "NEW", SO ONLY TWO ARE CALLED NEW (W1-091,
 * W2-096). upsertChunked returns rows sent, not rows Postgres changed. Cranks
 * go up past the crank watermark and traces only for the seqs the mirror said
 * it lacks, so those two are exactly the new rows. Samples and rollups re-send
 * an overlap on purpose and OCV goes up whole, so a run that changed nothing
 * still sends some - reported as sent, with that stated. Vehicles, batteries
 * and alerts are re-sent whole every run and are not reported at all: a
 * number that is the same on every tap says nothing.
 */
export function sentSummary(r: SyncResult): string {
  const p = r.pushed;
  const fresh = [count(p.cranks, 'new crank record'), count(p.waveforms, 'new crank trace')]
    .filter((x): x is string => x != null);
  const windowed = [
    count(p.samples, 'log row'), count(p.rollups, 'hourly summary', 'hourly summaries'),
    count(p.ocv, 'resting-voltage reading'),
  ].filter((x): x is string => x != null);
  if (!fresh.length && !windowed.length) {
    return 'Nothing new was sent: the cloud already had every crank, trace and log row on this phone.';
  }
  const lines = [fresh.length ? `Sent ${list(fresh)}.` : 'No new cranks or crank traces were sent.'];
  if (windowed.length) {
    lines.push(`Also sent ${list(windowed)}. Each send repeats a little of the last one, so some of these were already in the cloud.`);
  }
  return lines.join('\n\n');
}

/** True when a push sent any row this screen reports. */
function sentAnything(r: SyncResult): boolean {
  const p = r.pushed;
  return p.cranks + p.waveforms + p.samples + p.rollups + p.ocv > 0;
}

export default function SettingsScreen() {
  const t = useTheme();
  const router = useRouter();
  // ⚠️ A SELECTOR, NOT A BARE useApp() (APP-09): the bare hook re-rendered this
  // screen on every store write, including 2 Hz telemetry it never shows.
  const { fleet, refreshFleet, disconnect, pushToCloud } = useApp(useShallow((s) => ({
    fleet: s.fleet, refreshFleet: s.refreshFleet, disconnect: s.disconnect, pushToCloud: s.pushToCloud,
  })));
  const connected = useApp((s) => s.transport != null && s.connection.phase === 'ready');
  const [devMode, setDevMode] = useState(devModeUnlocked);
  const [busy, setBusy] = useState(false);
  const [cloudBusy, setCloudBusy] = useState(false);
  const cloudReady = isCloudConfigured();
  const { cloudError, cloudSyncedAt, cloudPending } = useApp(useShallow((s) => ({
    cloudError: s.cloudError, cloudSyncedAt: s.cloudSyncedAt, cloudPending: s.cloudPending,
  })));
  const [account, setAccount] = useState<AccountState>({ kind: 'no-cloud' });
  const [archived, setArchived] = useState<DB.VehicleRow[]>([]);
  // ⚠️ RE-READ ON FOCUS. Fetched once on mount, this still said "this data
  // cannot be recovered yet" after the user had just come back from linking an
  // email on the account screen - telling them the thing they had fixed was
  // still broken, in red, directly under the button they had used to fix it.
  useFocusEffect(useCallback(() => { void accountState().then(setAccount); }, []));
  // Problems & events: how many errors and warnings arrived since the screen
  // was last opened. Re-read on focus, like the account state above.
  const [problems, setProblems] = useState<{ total: number; fresh: number } | null>(null);
  useFocusEffect(useCallback(() => {
    void Promise.all([loadTimeline(), seenMs()])
      .then(([list, seen]) => setProblems({ total: list.length, fresh: countNew(list, seen) }))
      .catch(() => setProblems(null));
  }, []));

  // Trip routes: whether location lets them record with the phone locked
  // (build 46). Re-read on focus - the user comes back here from iOS Settings.
  const [routes, setRoutes] = useState<RoutePermission | null>(null);
  useFocusEffect(useCallback(() => {
    void routePermission().then(setRoutes).catch(() => setRoutes(null));
  }, []));

  const doExport = async () => {
    setBusy(true);
    try {
      const path = await exportCsv();
      if (!path) Alert.alert('Nothing to export', 'No readings have been recorded yet.');
    } catch (e: any) {
      Alert.alert('Export failed', e?.message ?? String(e));
    } finally { setBusy(false); }
  };

  useEffect(() => {
    // Refreshed whenever the fleet changes, so archiving a vehicle on another
    // screen is reflected here without a manual reload.
    void DB.listArchivedVehicles().then(setArchived).catch(() => {});
  }, [fleet]);

  return (
    <Screen>
      <ScrollView contentContainerStyle={{ padding: space.lg, gap: space.md, paddingBottom: 60 }}>
        <SectionHeader title="Data" />
        <Card>
          <View style={{ gap: space.sm }}>
            {/* ⚠️ "Remove demo vehicles" WAS HERE AND IS GONE ON PURPOSE.
                Simulated vehicles are no longer offered when pairing, so there
                is nothing for it to remove and a button that reports "no demo
                data" every time is worse than no button. removeDemoData() is
                kept in the data layer for anyone who paired one before this
                and still needs it out. */}
            <Button label="Export data" variant="secondary" onPress={() => router.push('/export')} />
            <Button label="Quick CSV (everything, one file)" variant="ghost" onPress={doExport} loading={busy} />
          </View>
          <Divider />
          <Caption>
            Everything this app records lives on this phone. Nothing leaves it unless you turn on cloud sync below.
          </Caption>
        </Card>

        <SectionHeader title="Account" />
        <Card>
          {/* ⚠️ THE ANONYMOUS STATE IS A WARNING, NOT A NEUTRAL STATUS. An
              anonymous session lives in this phone's storage and nowhere else:
              reinstall, change handset or clear data and GoTrue issues a new
              auth.uid(), while every row stays RLS-scoped to the old one. The
              data is uploaded and permanently unreadable. Saying "synced" next
              to that is the lie this card exists to stop telling. */}
          {account.kind === 'linked' ? (
            <>
              <KeyValue k="Signed in as" v={account.email} />
              <Caption style={{ marginTop: space.sm }}>
                Your vehicles and crank history are recoverable on any device you sign in from.
              </Caption>
            </>
          ) : account.kind === 'anonymous' ? (
            <>
              <Body style={{ color: t.watch, fontWeight: '600' }}>
                This data cannot be recovered yet
              </Body>
              <Body dim style={{ marginTop: space.sm }}>
                Everything is being backed up, but the backup is tied to this install. If you reinstall the app or
                change phones it becomes unreachable — including by us. Adding an email keeps the same data and makes
                it recoverable.
              </Body>
              <View style={{ marginTop: space.md, gap: space.sm }}>
                <Button label="Save my data to an email" onPress={() => router.push('/account')} />
                {/* ⚠️ THE SECOND ROUTE OUT. Someone who has linked before and
                    signed out lands here anonymous again, and "save to an
                    email" is the wrong door for them - their address is already
                    taken, so linking can only fail. */}
                <Button label="I already have an account" variant="ghost"
                        onPress={() => router.push('/account?mode=signin')} />
              </View>
            </>
          ) : account.kind === 'signed-out' ? (
            <>
              <Body dim>Signed out. Sign in to restore a fleet from another device.</Body>
              <View style={{ marginTop: space.md }}>
                <Button label="Sign in" variant="secondary" onPress={() => router.push('/account?mode=signin')} />
              </View>
            </>
          ) : (
            <Body dim>Cloud sync is not configured for this build.</Body>
          )}
        </Card>

        <SectionHeader title="Cloud sync" />
        <Card>
          {cloudReady ? (
            <>
              <Body dim style={{ marginBottom: space.md }}>
                Mirrors your vehicles, batteries, crank history, waveforms, resting-voltage readings and the last 30
                days of minute-by-minute log. It runs by itself after every download from the monitor — this button is
                only for forcing it.
              </Body>
              {cloudSyncedAt ? (
                <KeyValue k="Last mirrored" v={new Date(cloudSyncedAt).toLocaleString()} />
              ) : null}
              {/* ⚠️ "WAITING" IS NOT "FAILED". Offline is the expected state in
                  a car park or out of coverage, and the phone did the right
                  thing by keeping the reading. Reporting that as an error
                  buries the failures that actually need attention. */}
              {cloudPending ? (
                <KeyValue k="Status" v="Waiting for a connection — nothing is lost" />
              ) : null}
              {cloudError ? (
                <Caption style={{ color: t.watch, marginBottom: space.sm }}>{cloudError}</Caption>
              ) : null}
              <Button
                label="Sync now"
                variant="secondary"
                loading={cloudBusy}
                onPress={async () => {
                  // ⚠️ THROUGH THE STORE'S MUTEX, NOT syncToCloud DIRECTLY. The
                  // button ran a second full sync in parallel with the 60 s
                  // poll and the post-download push, each pushing the same rows
                  // (appA:APP-06 item 6). pushToCloud claims the in-flight flag,
                  // checks the network first and never throws; what it sent is
                  // read back from the store's lastPush.
                  //
                  // ⚠️ AND IT SAYS "SENT", NEVER "SYNCED" OR "UPLOADED". See
                  // sentSummary: the counts are rows sent, and only cranks and
                  // traces are exactly the new ones (W1-091, W2-096).
                  // A push already running is named first: the mutex would
                  // return and leave an EARLIER push's error or pending flag
                  // in place, which then read as this tap's outcome.
                  if (useApp.getState().cloudPushing) {
                    Alert.alert('Already sending', 'A sync was already running; it will finish on its own.');
                    return;
                  }
                  setCloudBusy(true);
                  try {
                    const before = useApp.getState().lastPush;
                    await useApp.getState().pushToCloud();
                    const after = useApp.getState();
                    const r = after.lastPush !== before ? after.lastPush : null;
                    if (r?.skipped) {
                      // A partial push still says what did go up; a refused one does not
                      // claim the cloud has everything.
                      Alert.alert('Not sent', sentAnything(r) ? `${r.skipped}\n\n${sentSummary(r)}` : r.skipped);
                    } else if (r) {
                      Alert.alert('Sent', sentSummary(r));
                    } else if (after.cloudError) {
                      Alert.alert('Not sent', after.cloudError);
                    } else if (after.cloudPending) {
                      Alert.alert('Waiting', 'No connection right now. Nothing is lost; it will be sent when the phone is back online.');
                    } else {
                      Alert.alert('Already sending', 'A sync was already running; it will finish on its own.');
                    }
                  } finally { setCloudBusy(false); }
                }}
              />
            </>
          ) : (
            <>
              <Heading>Not configured</Heading>
              <Caption style={{ marginTop: 4 }}>
                The app works fully without this. To turn it on, put your project URL and anon key in
                {' '}<Text style={{ fontWeight: '700' }}>.env.local</Text> and restart the dev server —
                see docs/SUPABASE.md. Nothing is uploaded until you do.
              </Caption>
            </>
          )}
        </Card>

        {/* ⚠️ ARCHIVED VEHICLES MUST BE VISIBLE, OR ARCHIVING IS INDISTINGUISHABLE
            FROM DELETING. The whole promise of the archive is that nothing is
            lost; a vehicle that vanishes with no way to look at it has not kept
            that promise, whatever the database says. This is also where a
            monitor gets freed - archiving is how you retire a car and move its
            board to the next one. */}
        {archived.length ? (
          <>
            <SectionHeader title={`Archived (${archived.length})`} />
            <Card>
              <Body dim style={{ marginBottom: space.md }}>
                Out of your fleet list, with every measurement kept. Restoring one brings back its crank history,
                battery record and monitor pairing.
              </Body>
              {archived.map((v) => (
                <Row key={v.id} style={{ justifyContent: 'space-between', alignItems: 'center', paddingVertical: 6 }}>
                  <View style={{ flex: 1, paddingRight: space.md }}>
                    <Body>{v.name}</Body>
                    <Caption>
                      {[v.year, v.make, v.model].filter(Boolean).join(' ') || 'No details'}
                      {v.archived_at ? ` · archived ${new Date(v.archived_at * 1000).toLocaleDateString()}` : ''}
                    </Caption>
                  </View>
                  <Button
                    label="Restore"
                    variant="secondary"
                    onPress={async () => {
                      await DB.unarchiveVehicle(v.id);
                      await refreshFleet();
                      void pushToCloud();
                    }}
                  />
                </Row>
              ))}
            </Card>
          </>
        ) : null}

        {/* Trip routes come from the phone's GPS; the board records everything
            else. With "While Using" the route stops whenever the phone locks. */}
        <SectionHeader title="Trip routes" />
        <Card>
          <KeyValue k="Location" v={routes === 'always' ? 'Always' : routes === 'while-using' ? 'While Using' : routes === 'off' ? 'Off' : '—'}
            color={routes === 'always' ? t.good : routes ? t.watch : undefined} />
          <Caption style={{ marginTop: space.sm }}>
            {routes === 'always'
              ? 'Routes record with the phone in a pocket, even when the app was not open at the start of the drive.'
              : 'Drives are always recorded by the monitor. The route on the map needs location set to "Always" - with "While Using" it stops whenever the phone is locked.'}
          </Caption>
          {routes && routes !== 'always' ? (
            <Button label="Open Settings" variant="secondary" style={{ marginTop: space.md }}
              onPress={() => { void Linking.openSettings(); }} />
          ) : null}
        </Card>

        {/* At the bottom, by request: where to look when something went wrong. */}
        <SectionHeader title="Problems & events" />
        <Card>
          <Body dim>
            Board restarts and crashes, connection drops, failed downloads and uploads, firmware updates and app
            errors, with the detail of each.
          </Body>
          {problems && problems.fresh > 0 ? (
            <Caption style={{ color: t.bad, marginTop: space.sm }}>
              {problems.fresh} new problem{problems.fresh === 1 ? '' : 's'} since you last looked.
            </Caption>
          ) : problems ? (
            <Caption style={{ marginTop: space.sm }}>Nothing new since you last looked.</Caption>
          ) : null}
          <Button label="Open problems & events" variant="secondary" style={{ marginTop: space.md }}
            onPress={() => router.push('/problems')} />
        </Card>

        <SectionHeader title="About" />
        <Card>
          <View style={{ alignItems: 'center', paddingVertical: space.md }}>
            <Wordmark size={21} />
          </View>
          <Divider />
          {/* ⚠️ THE STORE VERSION ALONE DOES NOT MOVE ON AN OTA, WHICH IS HOW
              MOST CHANGES SHIP HERE. expoConfig.version is baked into the
              binary, so every over-the-air update this project publishes left
              this line reading the same number - and "which build am I
              looking at" is the first question asked when a board behaves
              oddly. The update id is the only thing that actually changes. */}
          {/* Seven taps reveal Developer Mode below (state/devMode.ts). */}
          <Pressable testID="settings-app-version" onPress={() => {
            if (tapForDevMode()) { setDevMode(true); Alert.alert('Developer Mode unlocked', 'Bench calibration is at the bottom of Settings until the app restarts.'); }
          }}>
            <KeyValue k="App version" v={appVersionLabel()} />
          </Pressable>
          <KeyValue
            k="Update"
            v={Updates.isEmbeddedLaunch
              ? 'built in (no OTA yet)'
              : (Updates.updateId ?? 'unknown').slice(0, 8)}
          />
          {Updates.createdAt ? (
            <KeyValue k="Update published" v={Updates.createdAt.toLocaleString()} />
          ) : null}
          <KeyValue k="Device contract" v={`v${CONTRACT_VERSION}`} />
          <KeyValue k="Vehicles tracked" v={String(fleet.length)} />
          <Divider />
          <Body dim>
            BatteryBuddy estimates the charge and health of a 12 V lead-acid starter battery from three measured
            signals — terminal voltage, current, and temperature — captured by an ESP32 with a 24-bit
            simultaneous-sampling ADC.
          </Body>
        </Card>

        {devMode ? (
          <>
            <SectionHeader title="⚠️ Developer Mode" />
            <Card style={{ borderColor: t.bad }}>
              <Body dim>
                Bench calibration over Bluetooth (cal volts / shunt / self / itc / temp / reset, zero), the live readout
                and a console terminal on one screen, for a board with no vehicle set up and no serial cable. Not for an
                installed car.
              </Body>
              <Button label="Pair a board for bench calibration" variant="danger" style={{ marginTop: space.md }}
                onPress={() => router.push({ pathname: '/connect', params: { devMode: '1' } })} />
              {connected ? (
                <Button label="Open with the connected board" variant="secondary" style={{ marginTop: space.sm }}
                  onPress={() => router.push('/developer')} />
              ) : null}
            </Card>
          </>
        ) : null}

        {/* ⚠️ THERE IS NO "DELETE ALL LOCAL DATA" BUTTON, AND THERE SHOULD NOT
            BE ONE. The account is the system of record and this phone is a
            cache of it, so wiping the cache serves no user need - while the one
            thing it can do is destroy a crank waveform that had not synced yet,
            which the monitor's twelve-deep ring has by then overwritten and
            which exists nowhere else. A button whose best case is "nothing
            happens, it all downloads again" and whose worst case is permanent
            loss of the only irreplaceable data in the product is pure downside.
            Signing out is the recoverable way to leave a device. */}
      </ScrollView>
    </Screen>
  );
}
