import React, { useCallback, useEffect, useState } from 'react';
import { ScrollView, View, Text, Alert, Pressable } from 'react-native';
import { useFocusEffect } from 'expo-router';
import { useRouter } from '../../ui/nav';
import Constants from 'expo-constants';
import * as Updates from 'expo-updates';
import { useShallow } from 'zustand/react/shallow';
import { appVersionLabel } from '../../version';
import { testflightLine, versionInfo } from '../../lib/versionInfo';
import { UpdatePendingNotice } from '../../ui/UpdatePendingNotice';
import { devModeUnlocked, tapForDevMode } from '../../state/devMode';

import * as DB from '../../db';
import { useApp } from '../../state/store';
import { CONTRACT_VERSION } from '../../device/contract';
import { Body, Button, Caption, Card, Disclosure, Divider, Heading, KeyValue, Row, Screen, SectionHeader } from '../../ui/components';
import { contentStyle, MEASURE, useLayout } from '../../ui/layout';
import { fmtWhen } from '../../ui/format';
import { space, useTheme } from '../../ui/theme';
import { Wordmark } from '../../ui/Wordmark';
import { exportCsv } from '../../lib/export';
import { isCloudConfigured } from '../../lib/supabase';
import { accountState, type AccountState } from '../../lib/account';
import type { SyncResult } from '../../lib/sync';
import { loadTimeline, seenMs } from '../../lib/problemsData';
import { countNew } from '../../domain/problems';
import { PermissionsCard } from '../../ui/PermissionsCard';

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

/** The Sync card's text while the account state is not known to be linked, anonymous or signed out (today's text). */
export const SYNC_TEXT_NOT_CONFIGURED = 'Mirrors your vehicles, batteries, crank history, waveforms, resting-voltage readings and the last 30 '
  + 'days of minute-by-minute log. It runs by itself after every download from the monitor — this button is only for '
  + 'forcing it.';

/** About, at Glance (spec A.9 row 42). The hardware sentence it replaces is under Technical info, verbatim. */
export const ABOUT_TEXT = 'BatteryBuddy measures your battery\'s voltage and current at the same instant, with its temperature, and '
  + 'estimates how charged and how healthy it is, and how sure it is of each.';

export default function SettingsScreen() {
  const t = useTheme();
  const L = useLayout();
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
  // Advanced is controlled so its closed row can still say when a problem is new (spec A.2.3).
  const [advancedOpen, setAdvancedOpen] = useState(false);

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

  // E46 (spec A.8.8): what Sync says follows the account, because the anonymous state is a warning, not a backup.
  // ⚠️ THE ANONYMOUS AND SIGNED-OUT TEXTS NEVER SAY "BACKED UP TO YOUR ACCOUNT": an anonymous backup can be read only by
  // this install, and a signed-out device backs up nothing.
  const syncText = account.kind === 'linked'
    ? 'Your vehicles and history are backed up to your account automatically.'
    : account.kind === 'anonymous'
      ? 'Backed up, but only this install can read the backup until you add an email (Account, above).'
      : account.kind === 'signed-out'
        ? 'Not backed up while you are signed out.'
        : SYNC_TEXT_NOT_CONFIGURED;

  return (
    <Screen>
      <ScrollView testID="settings-scroll" contentContainerStyle={[contentStyle(L, 'reading'), { paddingTop: L.pad, gap: space.md, paddingBottom: 60 }]}>
        {/* E41 (Chris, 2026-11-12): first, so everything the app can use is one screen from turned on. It replaces the
            Trip routes card, whose location row and "Open Settings" are now its Location row. E46: one row while
            everything it needs is on; the whole card whenever anything needs attention. */}
        <SectionHeader title="Permissions" />
        <PermissionsCard collapsible />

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
              <Caption style={{ marginTop: space.sm, maxWidth: MEASURE }}>
                Sign in on any phone or iPad to see the same vehicles.
              </Caption>
              {/* E46: the account screen (sign out, password, what is backed up) was reachable only from the
                  anonymous and signed-out states; a linked account had no way in. */}
              <Button testID="settings-account-link" label="Account" variant="link" chevron fullWidth={false}
                onPress={() => router.push('/account')} />
            </>
          ) : account.kind === 'anonymous' ? (
            <>
              <Body style={{ color: t.watchText, fontWeight: '600' }}>
                This data cannot be recovered yet
              </Body>
              <Body dim style={{ marginTop: space.sm, maxWidth: MEASURE }}>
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
              <Body dim style={{ maxWidth: MEASURE }}>Signed out. Sign in to restore a fleet from another device.</Body>
              <View style={{ marginTop: space.md }}>
                <Button label="Sign in" variant="secondary" onPress={() => router.push('/account?mode=signin')} />
              </View>
            </>
          ) : (
            <Body dim>Cloud sync is not configured for this build.</Body>
          )}
        </Card>

        <SectionHeader title="Sync" />
        <Card>
          {cloudReady ? (
            <>
              <View testID="settings-sync-text"><Body dim style={{ marginBottom: space.md, maxWidth: MEASURE }}>{syncText}</Body></View>
              {cloudSyncedAt ? (
                <KeyValue k="Last synced" v={fmtWhen(cloudSyncedAt / 1000, 'dayTime')} />
              ) : null}
              {/* ⚠️ "WAITING" IS NOT "FAILED". Offline is the expected state in
                  a car park or out of coverage, and the phone did the right
                  thing by keeping the reading. Reporting that as an error
                  buries the failures that actually need attention. */}
              {cloudPending ? (
                <KeyValue k="Status" v="Waiting for a connection — nothing is lost" />
              ) : null}
              {cloudError ? (
                <Caption style={{ color: t.watchText, marginBottom: space.sm, maxWidth: MEASURE }}>{cloudError}</Caption>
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
              <Caption style={{ marginTop: 4, maxWidth: MEASURE }}>
                The app works fully without this. To turn it on, put your project URL and anon key in
                {' '}<Text style={{ fontWeight: '700' }}>.env.local</Text> and restart the dev server —
                see docs/SUPABASE.md. Nothing is uploaded until you do.
              </Caption>
            </>
          )}
        </Card>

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
          {/* E46 (spec A.9 row 40): it said everything stays on this phone unless cloud sync is turned on - false
              once signed in, when sync is on by itself. What is backed up is said under Sync, by account. */}
          <Caption style={{ maxWidth: MEASURE }}>Export makes a copy you can share or keep.</Caption>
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
              <Body dim style={{ marginBottom: space.md, maxWidth: MEASURE }}>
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
                    fullWidth={false}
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
          {/* E46: the binary this OTA runs on, by its runtime (lib/versionInfo): build 11's first session runs the
              October bundle built into it, so "which TestFlight build" is half of "which code". */}
          <KeyValue k="TestFlight build" v={testflightLine(versionInfo())} />
          <UpdatePendingNotice style={{ marginTop: space.sm }} />
          <KeyValue k="Vehicles tracked" v={String(fleet.length)} />
          <Divider />
          {/* E46 (spec A.9 row 42): what it does, in plain words. The hardware sentence is under Technical info. */}
          <Body dim style={{ maxWidth: MEASURE }}>{ABOUT_TEXT}</Body>
          {/* E46 (spec A.8.8 item 6): the update id and its date are under Technical info, moved unedited: "OTA" and
              an 8-hex id are not words for the default view. UpdatePendingNotice stays above, in About. */}
          <Disclosure testID="settings-techinfo-toggle" title="Technical info">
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
            <Body dim>
              BatteryBuddy estimates the charge and health of a 12 V lead-acid starter battery from three measured
              signals — terminal voltage, current, and temperature — captured by an ESP32 with a 24-bit
              simultaneous-sampling ADC.
            </Body>
          </Disclosure>
        </Card>

        {/* E46 (spec A.8.8): where to look when something went wrong, one tap down. A closed row still says when
            something is new (spec A.2.3): the count sits under it, calm (textDim), until Advanced is opened. */}
        <Card>
          <Disclosure testID="settings-advanced-toggle" title="Advanced" open={advancedOpen} onToggle={setAdvancedOpen}>
            <Heading style={{ marginTop: space.xs }}>Problems & events</Heading>
            <Body dim>
              Board restarts and crashes, connection drops, failed downloads and uploads, firmware updates and app
              errors, with the detail of each.
            </Body>
            {problems && problems.fresh > 0 ? (
              <Caption testID="settings-problems-new" style={{ color: t.textDim, marginTop: space.sm }}>
                {problems.fresh} new problem{problems.fresh === 1 ? '' : 's'} since you last looked.
              </Caption>
            ) : problems ? (
              <Caption style={{ marginTop: space.sm }}>Nothing new since you last looked.</Caption>
            ) : null}
            <Button label="Open problems & events" variant="secondary" style={{ marginTop: space.md }}
              onPress={() => router.push('/problems')} />
            <Button testID="settings-how-link" label="How BatteryBuddy measures" variant="link" chevron fullWidth={false}
              style={{ marginTop: space.sm }} onPress={() => router.push('/how')} />
          </Disclosure>
          {!advancedOpen && problems && problems.fresh > 0 ? (
            <Caption testID="settings-advanced-new" style={{ color: t.textDim, maxWidth: MEASURE }}>
              {problems.fresh} new problem{problems.fresh === 1 ? '' : 's'} since you last looked.
            </Caption>
          ) : null}
        </Card>

        {devMode ? (
          <>
            <SectionHeader title="⚠️ Developer Mode" />
            <Card style={{ borderColor: t.bad }}>
              <Body dim style={{ maxWidth: MEASURE }}>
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
