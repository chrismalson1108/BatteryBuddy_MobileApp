import React, { useCallback, useEffect, useState } from 'react';
import { ScrollView, View } from 'react-native';
import { useLocalSearchParams, useNavigation } from 'expo-router';

import * as DB from '../db';
import { checkForUpdate, type UpdateCheck } from '../lib/firmwareUpdate';
import { Body, Button, Caption, Card, Divider, Heading, KeyValue, Row, Screen, SectionHeader } from '../ui/components';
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

  const [device, setDevice] = useState<DB.DeviceRow | null>(null);
  const [check, setCheck] = useState<UpdateCheck | null>(null);
  const [busy, setBusy] = useState(false);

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

  const installed = device?.firmware ?? null;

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
            {/* ⚠️ THERE IS NO INSTALL BUTTON YET, AND AN INACTIVE ONE WOULD BE
                WORSE THAN NONE. The device-side receiver is written and tested
                (ota::begin/write/finish, three rollback layers) but nothing in
                the BLE layer calls it, so the phone has no way to deliver the
                bytes. A greyed-out "Install" reads as a temporary glitch and
                invites tapping; saying plainly what the route is does not. */}
            <Body>
              Over-the-air install is not wired up yet. Flash this build over USB:
            </Body>
            <Caption>  git pull && pio run -t upload</Caption>
            <Divider />
            <Caption>
              The device already carries the receiving half — a partial transfer changes nothing,
              and an image that flashes but does not boot is reverted automatically. What is
              missing is the BLE transport that carries the image to it.
            </Caption>
          </Card>
        ) : null}
      </ScrollView>
    </Screen>
  );
}
