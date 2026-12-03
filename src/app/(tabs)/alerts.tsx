import React, { useCallback, useState } from 'react';
import { ScrollView, View, Text, Pressable, Alert as RNAlert } from 'react-native';
import { useFocusEffect } from 'expo-router';
import { useRouter } from '../../ui/nav';
import { useShallow } from 'zustand/react/shallow';

import * as DB from '../../db';
import { useApp } from '../../state/store';
import { Body, Button, Caption, Card, Divider, EmptyState, Heading, Pill, Row, Screen, SectionHeader } from '../../ui/components';
import { severityColor, space, type as T, useTheme } from '../../ui/theme';
import { useRenderOnResume } from '../../lib/clock';
import { alertGroupKey, selectOpenAlerts } from '../../domain/openAlerts';

export default function AlertsScreen() {
  const t = useTheme();
  // E36: the clock is read in this body, so it is read again when the app comes back to the foreground (lib/clock).
  useRenderOnResume();
  const router = useRouter();
  // ⚠️ A SELECTOR, NOT A BARE useApp() (APP-09): the bare hook re-rendered this
  // screen on every store write, including 2 Hz telemetry it never shows.
  const { fleet, refreshFleet, alertsCheckedAt } = useApp(useShallow((s) => ({
    fleet: s.fleet, refreshFleet: s.refreshFleet, alertsCheckedAt: (s.alertsCheckedAt ?? null) as number | null,
  })));
  const [rows, setRows] = useState<DB.AlertRow[]>([]);
  const [names, setNames] = useState<Map<string, { name: string; archived: boolean }>>(new Map());
  const [showAll, setShowAll] = useState(false);

  const load = useCallback(async () => {
    setRows(await DB.listAlerts(showAll));
    // Every vehicle's name, archived ones included: "Show acknowledged too" lists their alerts.
    try {
      setNames(new Map((await DB.listAllVehicles()).map((v) => [v.id, { name: v.name, archived: v.archived_at != null }])));
    } catch { /* names from the fleet */ }
  }, [showAll]);

  useFocusEffect(useCallback(() => { void load(); }, [load]));

  // ⚠️ E46: THE OPEN VIEW IS THE SAME LIST THE BADGE AND THE HOME BANNER COUNT (domain/openAlerts): vehicles still in
  // the fleet, one card per vehicle and kind, the most severe standing for it. It listed every open row raw, so a
  // warn on an archived vehicle - which no alert pass ever judges again - sat here with no badge pointing at it, and
  // the same condition raised on two phones was two cards. Those rows are still listed under "Show acknowledged too".
  // An alert with no vehicle stays listed here (it can be acknowledged); the badge does not count it.
  const alerts = showAll ? rows : selectOpenAlerts(rows, fleet, { keepUnassigned: true });
  const notShown = showAll ? 0 : rows.length - alerts.length;

  const vehicleName = (id: string | null) => {
    const inFleet = fleet.find((f) => f.vehicle.id === id)?.vehicle.name;
    if (inFleet) return inFleet;
    const held = id ? names.get(id) : undefined;
    if (!held) return 'Unknown vehicle';
    return held.archived ? `${held.name} (archived)` : held.name;
  };

  // One card stands for every open row of its vehicle and kind, so "Got it" and "Snooze" act on all of them: acting
  // on the shown row alone would bring its duplicate up in its place.
  const group = (a: DB.AlertRow) => (showAll ? [a]
    : rows.filter((x) => alertGroupKey(x) === alertGroupKey(a) && x.acknowledged_at == null && x.resolved_at == null));

  const ack = async (a: DB.AlertRow) => {
    for (const x of group(a)) await DB.acknowledgeAlert(x.id);
    await load();
    await refreshFleet();
  };

  const snoozeFor = async (a: DB.AlertRow, days: number) => {
    for (const x of group(a)) await DB.snoozeAlert(x.id, days);
    await load();
    await refreshFleet();
  };

  const snooze = (a: DB.AlertRow) => {
    RNAlert.alert('Snooze this alert', 'It will come back if the condition is still there.', [
      { text: 'Cancel', style: 'cancel' },
      { text: '3 days', onPress: () => { void snoozeFor(a, 3); } },
      { text: '30 days', onPress: () => { void snoozeFor(a, 30); } },
    ]);
  };

  const notShownLine = notShown > 0
    ? `${notShown} more open alert${notShown === 1 ? ' is' : 's are'} not shown: for an archived vehicle, or the same condition raised twice. "Show acknowledged too" lists ${notShown === 1 ? 'it' : 'them'}.`
    : null;

  if (!alerts.length) {
    return (
      <Screen>
        <EmptyState
          title={showAll ? 'No alerts recorded' : 'No open alerts'}
          body={showAll ? 'Nothing has been raised yet.' : [alertsEmptyBody(alertsCheckedAt, Date.now()), notShownLine].filter(Boolean).join('\n\n')}
          action={<Button label={showAll ? 'Show open only' : 'Show acknowledged too'} variant="ghost" onPress={() => setShowAll((v) => !v)} />}
        />
      </Screen>
    );
  }

  return (
    <Screen>
      <ScrollView contentContainerStyle={{ padding: space.lg, gap: space.md, paddingBottom: 60 }}>
        {alerts.map((a) => {
          const c = severityColor(t, a.severity);
          const acked = a.acknowledged_at != null;
          return (
            <Card key={a.id} style={{ opacity: acked ? 0.55 : 1, borderLeftWidth: 4, borderLeftColor: c }}>
              <Row style={{ justifyContent: 'space-between', alignItems: 'flex-start' }}>
                <View style={{ flex: 1 }}>
                  <Heading>{a.title}</Heading>
                  <Caption>{vehicleName(a.vehicle_id)} · {new Date(a.created_at * 1000).toLocaleDateString()}</Caption>
                </View>
                <Pill label={a.severity} color={c} />
              </Row>
              {a.body ? <Body dim style={{ marginTop: space.sm }}>{a.body}</Body> : null}

              {!acked ? (
                <>
                  <Divider />
                  <Row gap={space.sm}>
                    <Button label="Got it" variant="secondary" style={{ flex: 1 }} onPress={() => void ack(a)} />
                    <Button label="Snooze" variant="ghost" style={{ flex: 1 }} onPress={() => snooze(a)} />
                    {a.vehicle_id ? (
                      <Button label="Open" variant="ghost" style={{ flex: 1 }} onPress={() => router.push(`/vehicle/${a.vehicle_id}`)} />
                    ) : null}
                  </Row>
                </>
              ) : null}
            </Card>
          );
        })}
        {notShownLine ? <Caption testID="alerts-not-shown">{notShownLine}</Caption> : null}
        <Button label={showAll ? 'Show open only' : 'Show acknowledged too'} variant="ghost" onPress={() => setShowAll((v) => !v)} />
      </ScrollView>
    </Screen>
  );
}

/**
 * ⚠️ B5.4: WHAT AN EMPTY LIST CAN CLAIM. It said "Every monitored battery is within its normal range" beside a
 * battery at the replace line, because no alert pass had run: the pass runs only after a board sync or on live
 * telemetry (store.ts runAlertPass), so a phone that has not synced this launch has checked nothing. It now says
 * no alert is raised, and when the check last ran - or that it has not run since the app opened.
 */
export function alertsEmptyBody(checkedAtMs: number | null | undefined, nowMs: number): string {
  if (checkedAtMs == null || !Number.isFinite(checkedAtMs)) {
    return 'Not checked yet since the app opened: alerts are checked after a sync with a monitor, and while one is connected. '
      + 'An empty list here is not a clean bill of health; each vehicle\'s own screen shows its figures.';
  }
  const ageMin = Math.max(0, Math.round((nowMs - checkedAtMs) / 60_000));
  const when = ageMin < 1 ? 'less than a minute ago' : ageMin < 90 ? `${ageMin} min ago` : `${Math.round(ageMin / 60)} h ago`;
  return `Last checked ${when}, on the data this phone held then. Alerts are checked again after the next sync with a monitor.`;
}
