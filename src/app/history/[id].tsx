import React, { useCallback, useEffect, useState } from 'react';
import { FlatList, View, Text, Pressable, useWindowDimensions, Alert } from 'react-native';
import { useLocalSearchParams, useNavigation, useRouter } from 'expo-router';

import * as DB from '../../db';
import { useApp } from '../../state/store';
import type { CrankEvent, WaveformPoint } from '../../device/contract';
import { internalResistance } from '../../domain/estimation';
import { isWeakCrank } from '../../domain/crankQuality';
import { WEAR_TREND_MIN_DAYS } from '../../domain/estimation';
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
  const transport = useApp((s) => s.transport);
  const connection = useApp((s) => s.connection);
  const activeDeviceId = useApp((s) => s.activeDeviceId);
  const pushToCloud = useApp((s) => s.pushToCloud);

  const summary = fleet.find((f) => f.vehicle.id === id);
  const deviceId = summary?.device?.device_id ?? null;
  const live = activeDeviceId === deviceId && connection.phase === 'ready';
  const [cranks, setCranks] = useState<CrankEvent[]>([]);
  const [haveWave, setHaveWave] = useState<Set<number>>(new Set());
  const [waves, setWaves] = useState<Map<number, WaveformPoint[]>>(new Map());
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
    const rows = await DB.listCranks(deviceId, 300, summary?.battery?.id ?? null);
    setCranks(rows);
    const seqs = await DB.waveformSeqs(deviceId);
    setHaveWave(seqs);
    // The weak verdict needs the waveform, and these are already on the phone -
    // the device ring holds at most 12, so this is bounded and local. Cranks we
    // hold no waveform for simply get no badge, which is isWeakCrank's contract.
    const m = new Map<number, WaveformPoint[]>();
    for (const c of rows) {
      if (!seqs.has(c.seq)) continue;
      const w = await DB.getWaveform(deviceId, c.seq);
      if (w) m.set(c.seq, w);
    }
    setWaves(m);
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

  // ⚠️ A TREND NEEDS A TIMEBASE, AND FOUR CRANKS IN ONE EVENING IS NOT ONE.
  // Luke's four starts span 30 minutes and rise 4.85 -> 5.14 mOhm, which this
  // chart drew as a clean climbing line under the words "the clearest sign of a
  // battery wearing out". It is not wear; it is the measurement's own scatter,
  // which CRANK_R_UNCERTAINTY puts at about 5% - and 4.85 to 5.14 is 6%. The
  // end-of-life card on the vehicle screen already refuses this ("needs cranks
  // spread over months"); the chart was contradicting it one tap away.
  //
  // Drawing it is still right - seeing the spread is useful - but the copy has
  // to say which of the two it is showing.
  const trendSpanDays = trend.length > 1
    ? (trend[trend.length - 1].t - trend[0].t) / 86400
    : 0;
  const trendIsWear = trendSpanDays >= WEAR_TREND_MIN_DAYS;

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
                  {trendIsWear
                    ? 'Internal resistance climbing is the clearest sign of a battery wearing out — it is what makes the '
                      + 'voltage sag further on every start. A flat line here means the battery is holding up.'
                    : `These ${trend.length} starts span ${trendSpanDays < 1 ? 'less than a day' : `${Math.round(trendSpanDays)} days`}, `
                      + 'which is far too short to show wear. What you are looking at is how much the measurement itself '
                      + 'moves with temperature and how hard each start happened to be — normally a few percent. '
                      + `Once starts are spread over ${WEAR_TREND_MIN_DAYS} days or more, the line starts to mean something.`}
                </Caption>
              </Card>
              <SectionHeader title={`${cranks.length} recorded starts`} />
            </View>
          ) : <SectionHeader title={`${cranks.length} recorded starts`} />
        }
        renderItem={({ item }) => {
          const r = internalResistance(item);
          // ⚠️ NOT `vMin < CRANK_FLOOR_V`. That test was removed from the alert
          // and from the crank detail screen because it was wrong 10 times out
          // of 10 on real cranks - locked-rotor inrush takes every healthy
          // vehicle below the floor for ~16 ms - and it survived HERE and on
          // the vehicle card. So Luke's list showed "Weak" on all four of his
          // cranks while opening any one of them said "Normal". A verdict that
          // disagrees with itself one tap apart is worse than no verdict.
          // null means no waveform, which means no verdict: render nothing.
          const weak = isWeakCrank(item, waves.get(item.seq));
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
                  <Text style={[T.label, { color: weak === true ? t.watch : t.textDim, fontVariant: ['tabular-nums'] }]}>
                    {r ? `${(r * 1000).toFixed(1)} mΩ` : '—'}
                  </Text>
                  <Row gap={6}>
                    {weak === true ? <Pill label="Weak" color={t.watch} /> : null}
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
