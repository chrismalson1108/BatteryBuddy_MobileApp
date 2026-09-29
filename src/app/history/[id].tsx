import React, { useCallback, useEffect, useState } from 'react';
import { FlatList, View, Text, Pressable, useWindowDimensions, Alert } from 'react-native';
import { useLocalSearchParams, useNavigation, useRouter } from 'expo-router';

import * as DB from '../../db';
import { useApp } from '../../state/store';
import type { CrankEvent } from '../../device/contract';
import { internalResistance } from '../../domain/estimation';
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
  const transport = useApp((s) => s.transport);
  const connection = useApp((s) => s.connection);
  const activeDeviceId = useApp((s) => s.activeDeviceId);
  const pushToCloud = useApp((s) => s.pushToCloud);

  const summary = fleet.find((f) => f.vehicle.id === id);
  const deviceId = summary?.device?.device_id ?? null;
  const live = activeDeviceId === deviceId && connection.phase === 'ready';
  const [cranks, setCranks] = useState<CrankEvent[]>([]);
  const [haveWave, setHaveWave] = useState<Set<number>>(new Set());
  const [fetching, setFetching] = useState<number | null>(null);

  // ⚠️ THE SUMMARY AND THE WAVEFORM ARE DIFFERENT DOWNLOADS, AND ONLY ONE IS
  // CHEAP. A crank record is 64 bytes and every new one arrives automatically;
  // its waveform is up to 32 KB and takes seconds over BLE at 12 ms a frame.
  // Pulling every trace on sync would make each connect a minute-long transfer
  // for data the user may never open - so the list shows which ones are held
  // locally and lets one be fetched deliberately.
  const fetchWave = async (c: CrankEvent) => {
    if (!deviceId || !transport) return;
    setFetching(c.seq);
    try {
      const w = await transport.getWaveform(c.seq, {
        bucketMs: c.bucketMs, prePoints: c.prePoints, durationMs: c.durationMs,
      });
      if (w?.length) {
        await DB.saveWaveform(deviceId, c.seq, w);
        setHaveWave(await DB.waveformSeqs(deviceId));
        void pushToCloud();
      }
    } catch (e: any) {
      Alert.alert('Could not download', e?.message ?? String(e));
    } finally { setFetching(null); }
  };

  useEffect(() => { nav.setOptions({ title: summary ? `${summary.vehicle.name} history` : 'History' }); }, [nav, summary]);

  const load = useCallback(async () => {
    if (!deviceId) return;
    setCranks(await DB.listCranks(deviceId, 300, summary?.battery?.id ?? null));
    setHaveWave(await DB.waveformSeqs(deviceId));
  }, [deviceId, summary?.battery?.id]);

  // Same staleness bug the vehicle screen had: `load` only changes identity
  // when the device or battery id does, so this ran once and never saw anything
  // a sync had written since. `fleet` is rebuilt by every sync path.
  useEffect(() => { void load(); }, [load, fleet]);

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
          // ⚠️ NO "WEAK" FROM vMin. This compared the inrush instant against a
          // SUSTAINED floor - the defect crankQuality.ts documents as wrong on
          // 10 of 10 healthy cranks - so the list said Weak on nearly every row
          // while the crank screen one tap away said Normal. The list holds no
          // waveforms, so it gives no verdict; the crank screen does.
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
                  <Text style={[T.label, { color: t.textDim, fontVariant: ['tabular-nums'] }]}>
                    {r ? `${(r * 1000).toFixed(1)} mΩ` : '—'}
                  </Text>
                  <Row gap={6}>
                    {haveWave.has(item.seq)
                      ? <Pill label="Graph" color={t.good} />
                      : live
                        ? <Pressable
                            onPress={(e) => { e.stopPropagation?.(); void fetchWave(item); }}
                            hitSlop={8}
                          >
                            <Pill
                              label={fetching === item.seq ? 'Getting…' : 'Get graph'}
                              color={t.textDim}
                            />
                          </Pressable>
                        : null}
                  </Row>
                </View>
              </Row>
            </Card>
          );
        }}
      />
    </Screen>
  );
}
