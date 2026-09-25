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
/**
 * What the transfer is actually doing, measured.
 *
 * ⚠️ MEASURED, NOT PREDICTED. The first version of this screen promised "about
 * a minute and a half", which was my arithmetic and not a measurement — the
 * real transfer is nearer three minutes, because a Bluetooth write that waits
 * for an acknowledgement goes one per connection interval and iOS chooses the
 * interval. An estimate at half the real time is worse than none: it turns a
 * working transfer into an apparent hang at the ninety-second mark.
 *
 * Below 8 KB it says nothing rather than extrapolating a remaining time from
 * three chunks.
 */
function rateLine(s: { sent: number; total: number; startedAt: number }): string {
  const secs = (Date.now() - s.startedAt) / 1000;
  if (s.sent < 8192 || secs < 3) return 'Starting…';
  const rate = s.sent / secs;
  const left = Math.max(0, (s.total - s.sent) / rate);
  const mins = Math.floor(left / 60);
  const rest = Math.round(left % 60);
  return `${(rate / 1024).toFixed(1)} KB/s  ·  about ${mins ? `${mins} min ${rest}s` : `${rest}s`} left`;
}

export default function FirmwareScreen() {
  const t = useTheme();
  const nav = useNavigation();
  const { deviceId } = useLocalSearchParams<{ deviceId?: string }>();

  const transport = useApp((s) => s.transport);
  const connection = useApp((s) => s.connection);
  const reconnectIfIdle = useApp((s) => s.reconnectIfIdle);

  const [device, setDevice] = useState<DB.DeviceRow | null>(null);
  const [check, setCheck] = useState<UpdateCheck | null>(null);
  const [busy, setBusy] = useState(false);
  const [canOta, setCanOta] = useState<boolean | null>(null);
  const [install, setInstall] = useState<
    | { phase: 'idle' }
    | { phase: 'downloading' }
    | { phase: 'sending'; sent: number; total: number; startedAt: number }
    | { phase: 'rebooting' }
    | { phase: 'verified'; version: string }
    | { phase: 'reverted'; version: string }
    | { phase: 'unconfirmed'; message: string }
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
    const startedAt = Date.now();
    try {
      setInstall({ phase: 'downloading' });
      const image = await downloadFirmware(rel);
      setInstall({ phase: 'sending', sent: 0, total: image.length, startedAt });
      await transport.installFirmware(image, rel.crc32, {
        onProgress: (sent, total) => setInstall({ phase: 'sending', sent, total, startedAt }),
      });
    } catch (e: any) {
      const at = e instanceof OtaError && e.total ? ` (${e.at} of ${e.total} bytes)` : '';
      setInstall({ phase: 'failed', message: `${e?.message ?? 'Update failed.'}${at}` });
      return;
    }

    /* ---- the device is rebooting; find out what it came back as ---------- *
     * ⚠️ THE APP USED TO STOP HERE AND SAY "restarting", LEAVING THE USER TO
     * RECONNECT BY HAND AND COMPARE VERSION NUMBERS THEMSELVES. It had all the
     * information needed to answer the only question that matters — did it
     * work — and made the person do it. Worse, going back to the vehicle found
     * it disconnected with no explanation, which reads as the update having
     * broken something.
     *
     * ⚠️ REVERTED IS NOT FAILED. The device runs an image for three boots
     * before committing it; one that will not start is rolled back to the
     * previous partition. Coming back as the OLD version is the safety net
     * working, and calling that "failed" would send someone looking for a
     * problem with the transfer that did not happen.
     * --------------------------------------------------------------------- */
    setInstall({ phase: 'rebooting' });
    try {
      // The board reboots, runs its rollback check and re-advertises. Under
      // ten seconds in practice; the retries cover a slow advertise rather
      // than a long boot.
      let info: { firmware: string } | null = null;
      for (let attempt = 0; attempt < 6 && !info; attempt++) {
        await new Promise((r) => setTimeout(r, attempt === 0 ? 6000 : 4000));
        try {
          await reconnectIfIdle();
          const t = useApp.getState().transport;
          if (t) info = await t.readInfo();
        } catch { /* still coming up */ }
      }
      if (!info) {
        setInstall({ phase: 'unconfirmed',
          message: 'The update was sent and verified, but the monitor has not come back on Bluetooth yet.' });
        return;
      }
      setInstall(info.firmware === rel.version
        ? { phase: 'verified', version: info.firmware }
        : { phase: 'reverted', version: info.firmware });
      await load();
    } catch (e: any) {
      setInstall({ phase: 'unconfirmed', message: e?.message ?? 'Could not read the version back.' });
    }
  }, [transport, reconnectIfIdle, load]);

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
                <Caption>{rateLine(install)}</Caption>
                <Caption>
                  Keep the phone near the monitor and stay on this screen. Nothing changes on the
                  monitor until every byte has arrived and its checksum matches, so stopping now
                  costs the transfer and nothing else.
                </Caption>
              </>
            ) : install.phase === 'rebooting' ? (
              <>
                <Body>Sent and verified. Waiting for the monitor to restart…</Body>
                <Caption>Reconnecting automatically to read the version back.</Caption>
              </>
            ) : install.phase === 'verified' ? (
              <>
                <Body style={{ color: t.good }}>Updated. The monitor is running v{install.version}.</Body>
                <Caption>Reconnected and read the version back from the board itself.</Caption>
              </>
            ) : install.phase === 'reverted' ? (
              <>
                {/* ⚠️ NOT "FAILED". The device runs a new image for three boots
                    before committing it, and rolls back one that will not start.
                    Coming back as the old version is that net working; calling
                    it a failure sends someone hunting for a transfer problem
                    that did not happen. */}
                <Body style={{ color: t.watch }}>
                  The monitor came back on v{install.version} — the version it had before.
                </Body>
                <Caption>
                  The new firmware transferred and verified, but did not start cleanly, so the
                  monitor restored the previous one by itself. Nothing is broken. Worth reporting,
                  because it means that build has a problem on this hardware.
                </Caption>
                <Divider />
                <Row style={{ gap: space.sm }}>
                  <Button label="Try again" onPress={() => void runInstall(check.latest)} />
                </Row>
              </>
            ) : install.phase === 'unconfirmed' ? (
              <>
                <Body style={{ color: t.watch }}>{install.message}</Body>
                <Caption>
                  The transfer finished and passed its checksum. Move closer to the monitor and
                  reopen this screen to check the version.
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
                <Caption>
                  Expect two to four minutes. Bluetooth sends this a few hundred bytes at a time
                  and waits for each one to be acknowledged, which is slow and is what makes a
                  half-finished update recoverable rather than a brick.
                </Caption>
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
