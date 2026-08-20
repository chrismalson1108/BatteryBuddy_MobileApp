import React, { useCallback, useEffect, useState } from 'react';
import { FlatList, View, Text, Pressable, useWindowDimensions } from 'react-native';
import { useLocalSearchParams, useNavigation, useRouter } from 'expo-router';

import * as DB from '../../db';
import { useApp } from '../../state/store';
import type { CrankEvent } from '../../device/contract';
import { internalResistance } from '../../domain/estimation';
import { CRANK_FLOOR_V } from '../../domain/chemistry';
import { Body, Caption, Card, EmptyState, Heading, Pill, Row, Screen, SectionHeader } from '../../ui/components';
import { TrendChart, type TrendPoint } from '../../ui/charts';
import { space, type as T, useTheme } from '../../ui/theme';

export default function HistoryScreen() {
  const { id } = useLocalSearchParams<{ id: string }>();
  const t = useTheme();
  const router = useRouter();
  const nav = useNavigation();
  const { width } = useWindowDimensions();
  const fleet = useApp((s) => s.fleet);

  const summary = fleet.find((f) => f.vehicle.id === id);
  const deviceId = summary?.device?.device_id ?? null;
  const [cranks, setCranks] = useState<CrankEvent[]>([]);

  useEffect(() => { nav.setOptions({ title: summary ? `${summary.vehicle.name} history` : 'History' }); }, [nav, summary]);

  const load = useCallback(async () => {
    if (!deviceId) return;
    setCranks(await DB.listCranks(deviceId, 300, summary?.battery?.id ?? null));
  }, [deviceId, summary?.battery?.id]);

  useEffect(() => { void load(); }, [load]);

  if (!cranks.length) {
    return <Screen><EmptyState title="No crank events yet" body="Once the engine is started with the monitor connected, each start is recorded here." /></Screen>;
  }

  // Resistance over time is the health story — rendered oldest-first so the
  // upward drift of a degrading battery reads left to right.
  const trend: TrendPoint[] = cranks
    .filter((c) => c.epochS && internalResistance(c))
    .map((c) => ({ t: c.epochS!, v: internalResistance(c)! * 1000 }))
    .sort((a, b) => a.t - b.t);

  const chartW = width - space.lg * 4;

  return (
    <Screen>
      <FlatList
        data={cranks}
        keyExtractor={(c) => String(c.seq)}
        contentContainerStyle={{ padding: space.lg, gap: space.sm, paddingBottom: 60 }}
        ListHeaderComponent={
          trend.length > 3 ? (
            <View style={{ marginBottom: space.md }}>
              <SectionHeader title="Internal resistance over time" />
              <Card>
                <TrendChart data={trend} width={chartW} color={t.watch} unit="mΩ" />
                <Caption style={{ marginTop: space.sm }}>
                  Internal resistance climbing is the clearest sign of a battery wearing out — it is what makes the
                  voltage sag further on every start. A flat line here means the battery is holding up.
                </Caption>
              </Card>
              <SectionHeader title={`${cranks.length} recorded starts`} />
            </View>
          ) : <SectionHeader title={`${cranks.length} recorded starts`} />
        }
        renderItem={({ item }) => {
          const r = internalResistance(item);
          const weak = item.vMin < CRANK_FLOOR_V;
          return (
            <Card onPress={() => router.push(`/crank/${deviceId}:${item.seq}`)} style={{ paddingVertical: space.md }}>
              <Row style={{ justifyContent: 'space-between' }}>
                <View style={{ flex: 1 }}>
                  <Text style={[T.body, { color: t.text, fontWeight: '600' }]}>
                    {item.epochS ? new Date(item.epochS * 1000).toLocaleString([], { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' }) : `Event #${item.seq}`}
                  </Text>
                  <Caption>
                    dipped to {item.vMin.toFixed(2)} V · {Math.abs(item.iPeak).toFixed(0)} A
                    {item.tempC != null ? ` · ${item.tempC.toFixed(0)} °C` : ''}
                  </Caption>
                </View>
                <View style={{ alignItems: 'flex-end', gap: 4 }}>
                  <Text style={[T.label, { color: weak ? t.watch : t.textDim, fontVariant: ['tabular-nums'] }]}>
                    {r ? `${(r * 1000).toFixed(1)} mΩ` : '—'}
                  </Text>
                  {weak ? <Pill label="Weak" color={t.watch} /> : null}
                </View>
              </Row>
            </Card>
          );
        }}
      />
    </Screen>
  );
}
