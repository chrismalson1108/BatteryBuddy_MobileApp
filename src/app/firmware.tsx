import React, { useCallback, useEffect, useState } from 'react';
import { ScrollView, View } from 'react-native';
import { useLocalSearchParams, useNavigation } from 'expo-router';

import * as DB from '../db';
import { checkForUpdate, downloadFirmware, type UpdateCheck } from '../lib/firmwareUpdate';
import { useApp } from '../state/store';
import { OtaError } from '../domain/otaTransfer';
import { Body, Button, Caption, Card, Divider, Heading, KeyValue, ProgressBar, Row, Screen, SectionHeader } from '../ui/components';
import { space, useTheme } from '../ui/theme';

/**
 * Monitor firmware: what is on the board, what is published, what to do.
 *
 * ⚠️ THE SCREEN'S JOB IS TO BE HONEST ABOUT FOUR DIFFERENT ANSWERS, because
 * three of them look identical if you only render "you're up to date":
 *
 *   available             there is newer firmware
 *   up_to_date            we asked and there is not
 *   no_releases           nothing has ever been published to this channel
 *   unavailable           WE COULD NOT ASK
 *
 * The last one is the one that matters. It arrives when the release table is
 * unreachable or refuses the read, and postgrest-js hands that back as an
 * ordinary resolved value rather than throwing - so the easy implementation
 * reports "up to date" to someone whose board is three versions behind, and
 * keeps doing it. It gets its own visible line here.
 */
export default function FirmwareScreen() {
  const t = useTheme();
  const nav = useNavigation();
  const { deviceId } = useLocalSearchParams<{ deviceId?: string }>();

  const transport = useApp((s) => s.transport);
  const connection = useApp((s) => s.connection);

  const [device, setDevice] = useState<DB.DeviceRow | null>(null);
  const [check, setCheck] = useState<UpdateCheck | null>(null);
  const [busy, setBusy] = useState(false);
  const [canOta, setCanOta] = useState<boolean | null>(null);
  const [install, setInstall] = useState<
    | { phase: 'idle' }
    | { phase: 'downloading' }
    | { phase: 'sending'; sent: number; total: number }
    | { phase: 'done' }
    | { phase: 'failed'; message: string }
  >({ phase: 'idle' });

  useEffect(() => { nav.setOptions({ title: 'Monitor firmware' }); }, [nav]);

  const load = useCallback(async () => {
    setBusy(true);
    try {
      const devices = await DB.listDevices();
      const d = deviceId ? devices.find((x) => x.device_id === deviceId) ?? null : devices[0] ?? null;
      setDevice(d);
      setCheck(await checkForUpdate(d?.firmware ?? null));
    } finally {
      setBusy(false);
    }
  }, [deviceId]);

  useEffect(() => { void load(); }, [load]);

  // ⚠️ CAPABILITY BY DISCOVERY, NOT BY VERSION. Firmware before 0.7.0 does not
  // publish the OTA characteristic at all; asking the board what version it is
  // would mean trusting the very field an update changes.
  const live = connection.phase === 'ready';
  useEffect(() => {
    let cancelled = false;
    if (!transport || !live) { setCanOta(null); return; }
    transport.supportsOta().then((ok) => { if (!cancelled) setCanOta(ok); });
    return () => { cancelled = true; };
  }, [transport, live]);

  const installed = device?.firmware ?? null;

  const runInstall = useCallback(async (rel: NonNullable<Extract<UpdateCheck, { state: 'available' }>['latest']>) => {
    if (!transport) return;
    try {
      setInstall({ phase: 'downloading' });
      const image = await downloadFirmware(rel);
      setInstall({ phase: 'sending', sent: 0, total: image.length });
      await transport.installFirmware(image, rel.crc32, {
        onProgress: (sent, total) => setInstall({ phase: 'sending', sent, total }),
      });
      // ⚠️ THE DEVICE REBOOTS HERE, SO THE LINK DROPS AND THAT IS SUCCESS.
      // We do not claim the new image is RUNNING - only that the monitor
      // accepted and verified it. It reverts an image that will not boot, so
      // reconnecting to find the OLD version is a successful rollback rather
      // than a failed install, and saying "updated!" would be a lie in that
      // case. The copy says what actually happened.
      setInstall({ phase: 'done' });
    } catch (e: any) {
      const at = e instanceof OtaError && e.total ? ` (${e.at} of ${e.total} bytes)` : '';
      setInstall({ phase: 'failed', message: `${e?.message ?? 'Update failed.'}${at}` });
    }
  }, [transport]);

  return (
    <Screen>
      <ScrollView contentContainerStyle={{ padding: space.md, gap: space.md }}>
        <Card>
          <SectionHeader title="This monitor" />
          <KeyValue k="Installed" v={installed ? `v${installed}` : 'not known'} />
          {device?.device_id ? <KeyValue k="Device" v={device.device_id} /> : null}
        </Card>

        <Card>
          <SectionHeader title="Latest published" />

          {check === null ? (
            <Body dim>Checking…</Body>
          ) : check.state === 'available' ? (
            <>
              <Heading>v{check.latest.version}</Heading>
              <Caption>
                {(check.latest.size_bytes / 1024).toFixed(0)} KB · published{' '}
                {new Date(check.latest.published_at).toLocaleDateString()}
              </Caption>
              {check.latest.notes ? (
                <>
                  <Divider />
                  <Body>{check.latest.notes}</Body>
                </>
              ) : null}
            </>
          ) : check.state === 'up_to_date' ? (
            <Body>
              v{check.latest.version} is the newest published build, and it is already on this
              monitor.
            </Body>
          ) : check.state === 'no_releases' ? (
            <Body dim>
              No firmware has been published yet. Builds appear here once a version bump is pushed
              to main.
            </Body>
          ) : check.state === 'unknown_device_version' ? (
            <Body dim>
              This monitor has not reported a version we can read
              {check.installed ? ` (it said "${check.installed}")` : ''}, so there is nothing to
              compare against. Connect to it once and come back.
            </Body>
          ) : (
            // ⚠️ NOT "up to date". We did not get an answer, and saying nothing
            // here is how a board sits three versions behind looking healthy.
            <>
              <Body style={{ color: t.watch }}>Could not check for updates.</Body>
              <Caption>{check.reason}</Caption>
              <Caption>
                This is not the same as being up to date — the check did not complete. It will
                retry when you reopen this screen.
              </Caption>
            </>
          )}

          <Divider />
          <Row style={{ gap: space.sm }}>
            <Button label="Check again" onPress={() => void load()} disabled={busy} />
          </Row>
        </Card>

        {check?.state === 'available' ? (
          <Card>
            <SectionHeader title="Installing it" />

            {install.phase === 'downloading' ? (
              <Body>Downloading v{check.latest.version}…</Body>
            ) : install.phase === 'sending' ? (
              <>
                <Body>
                  Sending to the monitor — {Math.round((install.sent / install.total) * 100)}%
                </Body>
                <ProgressBar fraction={install.sent / install.total} />
                {/* ⚠️ SAY HOW LONG AND SAY TO STAY PUT. ~16 KB/s over BLE is
                    about 75 seconds for a full image, which with no guidance
                    reads as a hang - and walking away mid-transfer is the one
                    thing that reliably wastes it. */}
                <Caption>
                  Keep the phone near the monitor and stay on this screen. This takes about a
                  minute and a half. Nothing is changed on the monitor until every byte has
                  arrived and been checked.
                </Caption>
              </>
            ) : install.phase === 'done' ? (
              <>
                <Body>Sent and verified. The monitor is restarting.</Body>
                <Caption>
                  Reconnect in a few seconds and check the version above. If it still reads
                  v{installed}, the monitor rejected the new image on boot and put itself back —
                  that is the safety net working, not a failed update.
                </Caption>
              </>
            ) : install.phase === 'failed' ? (
              <>
                <Body style={{ color: t.bad }}>{install.message}</Body>
                <Caption>
                  The monitor is untouched — a partial transfer only ever reaches the spare
                  partition, and the boot pointer was never moved. Safe to try again.
                </Caption>
                <Divider />
                <Row style={{ gap: space.sm }}>
                  <Button label="Try again" onPress={() => void runInstall(check.latest)} />
                </Row>
              </>
            ) : canOta === false ? (
              // The board predates the OTA characteristic. Not an error.
              <>
                <Body>This monitor's firmware is too old to update over the air.</Body>
                <Caption>Flash it once over USB and later updates can go wirelessly:</Caption>
                <Caption>  git pull && pio run -t upload</Caption>
              </>
            ) : !live ? (
              <Body dim>Connect to the monitor to install this update.</Body>
            ) : check.latest.crc32 == null ? (
              // ⚠️ REFUSED, NOT SENT WITH A ZERO. The firmware reads an
              // expected CRC of 0 as "do not verify".
              <>
                <Body>This release was published without a checksum, so it cannot be verified.</Body>
                <Caption>Install it over USB instead.</Caption>
              </>
            ) : (
              <>
                <Body>
                  v{check.latest.version} is ready to install over Bluetooth
                  {' '}({(check.latest.size_bytes / 1024).toFixed(0)} KB).
                </Body>
                <Divider />
                <Row style={{ gap: space.sm }}>
                  <Button label="Install update" onPress={() => void runInstall(check.latest)} />
                </Row>
              </>
            )}
          </Card>
        ) : null}
      </ScrollView>
    </Screen>
  );
}
