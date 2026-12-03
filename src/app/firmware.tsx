import React, { useCallback, useEffect, useRef, useState } from 'react';
import { logError, logEvent } from '../lib/eventLog';
import { Alert, ScrollView, View } from 'react-native';
import { useLocalSearchParams, useNavigation } from 'expo-router';

import * as DB from '../db';
import {
  UNVERIFIABLE_RELEASE, buildRefusal, checkForUpdate, downloadFirmware, firmwareChannelFor, hasVerifiableCrc,
  tooLargeText, type FirmwareChannel, type UpdateCheck,
} from '../lib/firmwareUpdate';
import type { WifiLink } from '../device/contract';
import { useApp } from '../state/store';
import { knownBoardWifi, rememberBoardWifi } from '../state/boardWifi';
import { OtaError } from '../domain/otaTransfer';
import { Body, Button, Caption, Card, Divider, Heading, KeyValue, ProgressBar, Row, Screen, SectionHeader } from '../ui/components';
import { space, useTheme } from '../ui/theme';
import { contentStyle, useLayout } from '../ui/layout';
import { devModeUnlocked } from '../state/devMode';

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
export function rateLine(s: { sent: number; total: number; startedAt: number }, now: number = Date.now()): string {
  const secs = (now - s.startedAt) / 1000;
  if (s.sent < 8192 || secs < 3) return 'Starting…';
  const rate = s.sent / secs;
  const left = Math.max(0, (s.total - s.sent) / rate);
  const mins = Math.floor(left / 60);
  const rest = Math.round(left % 60);
  return `${(rate / 1024).toFixed(1)} KB/s  ·  about ${mins ? `${mins} min ${rest}s` : `${rest}s`} left`;
}

/**
 * The board this screen describes: the one it was opened for, or none.
 *
 * ⚠️ NEVER GUESS WHICH BOARD. This fell back to devices[0], and
 * listDevices() orders by created_at ASC - so with no deviceId it showed the
 * OLDEST monitor ever paired, whatever vehicle you came from. On 2026-09-26
 * the vehicle page said v0.15.0 and this screen said v0.14.0 for the same
 * tap, because it was reporting a different car's board - and this screen is
 * where you press Update. A missing or unknown deviceId is nothing rather
 * than an arbitrary something; the render says so.
 */
export function describedDevice<D extends { device_id: string }>(
  devices: D[], deviceId: string | null | undefined,
): D | null {
  return deviceId ? devices.find((x) => x.device_id === deviceId) ?? null : null;
}

/**
 * Why an install must not start, or null when the described board IS the
 * connected one.
 *
 * ⚠️ BOTH SIDES MUST BE KNOWN. The inline check this replaces only refused
 * when both ids were present and differed, so an unknown on either side let
 * the install through - comparing nothing and flashing the connected board
 * against a version read off no board at all.
 */
export function installRefusal(
  device: { device_id: string } | null, activeDeviceId: string | null, vehicleName: string | null = null,
): string | null {
  if (!device) {
    return 'This page is not describing a monitor, so there is no installed version to update from. '
      + 'Open it from the vehicle the monitor is fitted to.';
  }
  if (!activeDeviceId) {
    return 'The phone does not know which monitor it is connected to yet. Wait for the connection to finish and try again.';
  }
  if (device.device_id !== activeDeviceId) {
    return `This page is describing ${device.device_id}`
      + `${vehicleName ? ` (${vehicleName})` : ''}, but the phone is connected to `
      + `${activeDeviceId}. Updating would flash the connected board against another one's `
      + 'version. Connect to the right monitor and try again.';
  }
  return null;
}

export default function FirmwareScreen() {
  const t = useTheme();
  // E46 (spec A.8.12): the reading width, with the padding from the layout (it was 12 here, 16 everywhere else).
  const L = useLayout();
  const nav = useNavigation();
  const { deviceId } = useLocalSearchParams<{ deviceId?: string }>();
  const [vehicleName, setVehicleName] = useState<string | null>(null);

  const transport = useApp((s) => s.transport);
  const connection = useApp((s) => s.connection);
  const reconnectIfIdle = useApp((s) => s.reconnectIfIdle);
  const activeDeviceId = useApp((s) => s.activeDeviceId);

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

  /**
   * Which build the board runs, as GATT.WIFI says (null = no GATT.WIFI, a 4 MB
   * build), and the channel the offer below was looked up on.
   * `undefined` link = not known: never asked, or the read failed.
   */
  const [build, setBuild] = useState<{ link: WifiLink | null | undefined; channel: FirmwareChannel | null }>(
    { link: undefined, channel: 'stable' });

  useEffect(() => { nav.setOptions({ title: 'Monitor firmware' }); }, [nav]);

  const live = connection.phase === 'ready';

  const load = useCallback(async () => {
    setBusy(true);
    try {
      const devices = await DB.listDevices();
      const d = describedDevice(devices, deviceId);
      // Shown on the card so the board can be tied to a car at a glance.
      if (d?.vehicle_id) {
        try { setVehicleName((await DB.getVehicle(d.vehicle_id))?.name ?? null); }
        catch { setVehicleName(null); }
      } else setVehicleName(null);
      setDevice(d);

      /* ---- which channel: asked of the board (firmwareChannelFor) -------- *
       * ⚠️ A wifi16 BOARD MUST NEVER BE OFFERED THE 4 MB IMAGE, AND THE REVERSE.
       * The board is asked when it is the one connected; otherwise this
       * session's earlier answer is used; with neither, `stable` - which is
       * what every board was offered before wifi16 existed. Installing needs
       * the live link anyway, and runInstall reads the board again first. */
      let link: WifiLink | null | undefined = d ? knownBoardWifi(d.device_id)?.link : undefined;
      let readFailed: string | null = null;
      if (d && transport && live && activeDeviceId === d.device_id) {
        try {
          link = await transport.readWifiLink();
          rememberBoardWifi(d.device_id, link);
        } catch (e: any) {
          link = undefined;
          readFailed = e?.message ?? String(e);
        }
      }
      const channel = readFailed ? null : firmwareChannelFor({ wifiLink: link ?? null });
      setBuild({ link, channel });
      setCheck(readFailed
        ? { state: 'unavailable', reason: `could not read which firmware build this monitor runs (${readFailed})` }
        : await checkForUpdate(d?.firmware ?? null, channel, { slotBytes: link?.appSlotBytes ?? null }));
    } finally {
      setBusy(false);
    }
  }, [deviceId, transport, live, activeDeviceId]);

  // Re-checked when the link comes up (so the board can be asked its build),
  // but ⚠️ NOT WHILE AN INSTALL RUNS: the board reboots at the end of one, the
  // link drops and returns, and re-checking then would swap the card that is
  // reporting the install's outcome for a fresh "up to date" mid-sentence.
  // runInstall re-checks itself once the version has been read back.
  const installPhase = useRef(install.phase);
  installPhase.current = install.phase;
  useEffect(() => {
    if (installPhase.current === 'idle' || installPhase.current === 'failed') void load();
  }, [load]);

  // ⚠️ CAPABILITY BY DISCOVERY, NOT BY VERSION. Firmware before 0.7.0 does not
  // publish the OTA characteristic at all; asking the board what version it is
  // would mean trusting the very field an update changes.
  useEffect(() => {
    let cancelled = false;
    if (!transport || !live) { setCanOta(null); return; }
    transport.supportsOta().then((ok) => { if (!cancelled) setCanOta(ok); });
    return () => { cancelled = true; };
  }, [transport, live]);

  const installed = device?.firmware ?? null;

  /**
   * ⚠️ THE VERSION ON SCREEN AND THE BOARD THAT GETS FLASHED WERE TWO DIFFERENT
   * THINGS. `installed` reads the DB row for the deviceId this screen was
   * opened with, while installFirmware writes over the CONNECTED transport - so
   * with the wrong deviceId (which is how this screen behaved until
   * 2026-09-26) you could read "v0.14.0 installed, v0.18.0 available" about one
   * car's monitor and flash another's.
   *
   * The flash itself would still land valid firmware, which is what makes this
   * quiet. The damage is to the DECISION: a board that is already current gets
   * reflashed, and worse, a board that is OUT of date reads "up to date"
   * because the screen is describing a different one, so it never gets updated
   * at all.
   *
   * Passing the deviceId fixes the display. This is the belt: refuse outright
   * when the board being described is not the board on the other end of the
   * link.
   */
  const runInstall = useCallback(async (rel: NonNullable<Extract<UpdateCheck, { state: 'available' }>['latest']>) => {
    if (!transport) return;
    // The belt to the render's braces: no path reaches the radio without a usable CRC.
    if (!hasVerifiableCrc(rel)) { Alert.alert('Cannot install', UNVERIFIABLE_RELEASE); return; }
    const refusal = installRefusal(device, activeDeviceId, vehicleName);
    if (refusal) {
      Alert.alert(device && activeDeviceId ? 'Wrong monitor connected' : 'Cannot install yet', refusal);
      return;
    }
    // ⚠️ AND THE RIGHT BUILD: the board is asked again, now, and must still be
    // the build the release was looked up for (firmwareUpdate.buildRefusal).
    let liveLink: WifiLink | null;
    try {
      liveLink = await transport.readWifiLink();
    } catch (e: any) {
      Alert.alert('Cannot install yet', `Could not read which firmware build this monitor runs (${e?.message ?? String(e)}).`);
      return;
    }
    const wrongBuild = buildRefusal(liveLink, build.channel, rel);
    if (wrongBuild) {
      Alert.alert('Cannot install', wrongBuild);
      return;
    }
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
      logError(e, { category: 'firmware', severity: 'error', code: 'ota.failed', deviceId: activeDeviceId,
        message: `Firmware update to ${rel.version} failed${at}` });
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
        logEvent({ category: 'firmware', severity: 'warning', code: 'ota.unconfirmed', deviceId: activeDeviceId,
          message: `Firmware ${rel.version} was sent, but the board did not come back to confirm it` });
        return;
      }
      const verified = info.firmware === rel.version;
      setInstall(verified
        ? { phase: 'verified', version: info.firmware }
        : { phase: 'reverted', version: info.firmware });
      // ⚠️ REVERTED IS A WARNING, NOT AN ERROR: the rollback is the safety net
      // working (see above). It is still recorded, because a board that keeps
      // rejecting an image is exactly what nobody would otherwise notice.
      logEvent(verified
        ? { category: 'firmware', severity: 'info', code: 'ota.verified', deviceId: activeDeviceId,
            message: `Firmware updated to ${info.firmware}` }
        : { category: 'firmware', severity: 'warning', code: 'ota.reverted', deviceId: activeDeviceId,
            message: `Firmware ${rel.version} was rejected by the board, which went back to ${info.firmware}` });
      await load();
    } catch (e: any) {
      setInstall({ phase: 'unconfirmed', message: e?.message ?? 'Could not read the version back.' });
      logError(e, { category: 'firmware', severity: 'warning', code: 'ota.unconfirmed', deviceId: activeDeviceId,
        message: `Could not confirm which firmware the board is running after updating to ${rel.version}` });
    }
    // ⚠️ device, activeDeviceId AND vehicleName ARE DEPENDENCIES. This list
    // was [transport, reconnectIfIdle, load], so the callback kept the
    // `device` of the render in which the transport last changed - null, when
    // the board was already connected as the screen opened - and the
    // wrong-board guard above compared nothing.
  }, [transport, reconnectIfIdle, load, device, activeDeviceId, vehicleName, build.channel]);

  return (
    <Screen>
      <ScrollView contentContainerStyle={[contentStyle(L, 'reading'), { paddingVertical: L.pad, gap: space.md }]}>
        <Card>
          <SectionHeader title="This monitor" />
          {/* ⚠️ NAME THE BOARD, ALWAYS. This card used to show a version and an
              id with nothing tying them to a vehicle, so when the screen was
              describing a DIFFERENT car's monitor there was no way to tell -
              it just looked like the vehicle page was wrong. */}
          {device ? (
            <>
              <KeyValue k="Installed" v={installed ? `v${installed}` : 'not known'} />
              <KeyValue k="Device" v={device.device_id} />
              {vehicleName ? <KeyValue k="Fitted to" v={vehicleName} /> : null}
              {/* Which build, as the board said it (GATT.WIFI), and so which channel. */}
              <KeyValue
                k="Build"
                v={build.link === undefined ? 'not known until the monitor is connected'
                  : build.link === null ? '4 MB build (no WiFi)'
                    : build.link.variant === 1 ? 'WiFi build (wifi16)' : `unknown build variant ${build.link.variant}`}
              />
              <KeyValue k="Update channel" v={build.channel ?? 'none (unknown build)'} />
            </>
          ) : (
            <Body dim>
              No monitor was specified, so there is nothing to report here. Open this from a
              vehicle&apos;s Monitor firmware row and it will describe that vehicle&apos;s board.
            </Body>
          )}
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
          ) : check.state === 'too_large' ? (
            // Newer, and refused: it cannot fit the slot the board reports.
            <>
              <Body style={{ color: t.watch }}>An update exists but does not fit this monitor.</Body>
              <Caption>{tooLargeText(check)}</Caption>
            </>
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
                {/* E46 (spec A.8.12): the build command is for whoever has the firmware repository, so it shows
                    only in a development build or with Developer Mode unlocked. */}
                {__DEV__ || devModeUnlocked() ? (
                  <>
                    <Caption>Flash it once over USB and later updates can go wirelessly:</Caption>
                    <Caption>  git pull && pio run -t upload</Caption>
                  </>
                ) : (
                  <Caption>Flash it once over USB and later updates can go wirelessly.</Caption>
                )}
              </>
            ) : !live ? (
              <Body dim>Connect to the monitor to install this update.</Body>
            ) : !hasVerifiableCrc(check.latest) ? (
              // ⚠️ REFUSED, NOT SENT WITH A ZERO - AND A PUBLISHED ZERO IS
              // REFUSED TOO (fw:FW-11). Firmware before 0.28 reads an expected
              // CRC of 0 as "do not verify"; this tested `== null` only, so a
              // row with crc32 = 0 offered an install with the check off.
              <Body>{UNVERIFIABLE_RELEASE}</Body>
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
