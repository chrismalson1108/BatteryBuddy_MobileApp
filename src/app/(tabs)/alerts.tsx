import React, { useCallback, useState } from 'react';
import { ScrollView, View, Text, Pressable, Alert as RNAlert } from 'react-native';
import { useFocusEffect, useRouter } from 'expo-router';
import { useShallow } from 'zustand/react/shallow';

import * as DB from '../../db';
import { useApp } from '../../state/store';
import { Body, Button, Caption, Card, Divider, EmptyState, Heading, Pill, Row, Screen, SectionHeader } from '../../ui/components';
import { severityColor, space, type as T, useTheme } from '../../ui/theme';

export default function AlertsScreen() {
  const t = useTheme();
  const router = useRouter();
  // ⚠️ A SELECTOR, NOT A BARE useApp() (APP-09): the bare hook re-rendered this
  // screen on every store write, including 2 Hz telemetry it never shows.
  const { fleet, refreshFleet } = useApp(useShallow((s) => ({ fleet: s.fleet, refreshFleet: s.refreshFleet })));
  const [alerts, setAlerts] = useState<DB.AlertRow[]>([]);
  const [showAll, setShowAll] = useState(false);

  const load = useCallback(async () => {
    setAlerts(await DB.listAlerts(showAll));
  }, [showAll]);

  useFocusEffect(useCallback(() => { void load(); }, [load]));

  const vehicleName = (id: string | null) => fleet.find((f) => f.vehicle.id === id)?.vehicle.name ?? 'Unknown vehicle';

  const ack = async (a: DB.AlertRow) => {
    await DB.acknowledgeAlert(a.id);
    await load();
    await refreshFleet();
  };

  const snooze = (a: DB.AlertRow) => {
    RNAlert.alert('Snooze this alert', 'It will come back if the condition is still there.', [
      { text: 'Cancel', style: 'cancel' },
      { text: '3 days', onPress: async () => { await DB.snoozeAlert(a.id, 3); await load(); await refreshFleet(); } },
      { text: '30 days', onPress: async () => { await DB.snoozeAlert(a.id, 30); await load(); await refreshFleet(); } },
    ]);
  };

  if (!alerts.length) {
    return (
      <Screen>
        <EmptyState
          title={showAll ? 'No alerts recorded' : 'Nothing needs attention'}
          body={showAll ? 'Nothing has been raised yet.' : 'Every monitored battery is within its normal range.'}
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
        <Button label={showAll ? 'Show open only' : 'Show acknowledged too'} variant="ghost" onPress={() => setShowAll((v) => !v)} />
      </ScrollView>
    </Screen>
  );
}
