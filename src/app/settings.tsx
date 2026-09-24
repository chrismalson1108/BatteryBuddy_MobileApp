import React, { useState } from 'react';
import { ScrollView, View, Text, Alert } from 'react-native';
import { useRouter } from 'expo-router';
import Constants from 'expo-constants';

import * as DB from '../db';
import { useApp } from '../state/store';
import { CONTRACT_VERSION } from '../device/contract';
import { Body, Button, Caption, Card, Divider, Heading, KeyValue, Row, Screen, SectionHeader } from '../ui/components';
import { space, useTheme } from '../ui/theme';
import { Wordmark } from '../ui/Wordmark';
import { exportCsv } from '../lib/export';
import { isCloudConfigured } from '../lib/supabase';
import { syncToCloud } from '../lib/sync';

export default function SettingsScreen() {
  const t = useTheme();
  const router = useRouter();
  const { fleet, refreshFleet, seedDemoFleet, disconnect } = useApp();
  const [busy, setBusy] = useState(false);
  const [cloudBusy, setCloudBusy] = useState(false);
  const cloudReady = isCloudConfigured();

  const doExport = async () => {
    setBusy(true);
    try {
      const path = await exportCsv();
      if (!path) Alert.alert('Nothing to export', 'No readings have been recorded yet.');
    } catch (e: any) {
      Alert.alert('Export failed', e?.message ?? String(e));
    } finally { setBusy(false); }
  };

  const dropDemo = async () => {
    setBusy(true);
    try {
      const n = await DB.removeDemoData();
      await refreshFleet();
      Alert.alert(
        n ? 'Demo data removed' : 'No demo data',
        n ? `Removed ${n} simulated vehicle${n === 1 ? '' : 's'}. Your real measurements are untouched.`
          : 'There are no simulated vehicles on this phone.');
    } catch (e: any) {
      Alert.alert('Could not remove demo data', e?.message ?? String(e));
    } finally { setBusy(false); }
  };

  const wipe = () => {
    Alert.alert(
      'Delete all local data?',
      'Every vehicle, battery record, crank event and reading stored on this phone will be removed. This cannot be undone.',
      [
        { text: 'Cancel', style: 'cancel' },
        {
          text: 'Delete everything', style: 'destructive',
          onPress: async () => {
            await disconnect();
            await DB.resetAll();
            await refreshFleet();
            // back(), not replace('/') — replacing pushed a SECOND copy of the
            // fleet screen onto the stack, so the header rendered its own title
            // as the back-button label.
            router.back();
          },
        },
      ]
    );
  };

  return (
    <Screen>
      <ScrollView contentContainerStyle={{ padding: space.lg, gap: space.md, paddingBottom: 60 }}>
        <SectionHeader title="Data" />
        <Card>
          <View style={{ gap: space.sm }}>
            <Button label="Export readings as CSV" variant="secondary" onPress={doExport} loading={busy} />
            <Button label="Load demo fleet" variant="ghost" onPress={() => void seedDemoFleet()} />
            <Button label="Remove demo vehicles" variant="ghost" onPress={() => void dropDemo()} />
          </View>
          <Divider />
          <Caption>
            Everything this app records lives on this phone. Nothing leaves it unless you turn on cloud sync below.
          </Caption>
        </Card>

        <SectionHeader title="Cloud sync" />
        <Card>
          {cloudReady ? (
            <>
              <Body dim style={{ marginBottom: space.md }}>
                Mirrors your vehicles, batteries and crank history to Supabase so a fleet is visible from more than
                one phone. The monitor itself never talks to the cloud — this phone does.
              </Body>
              <Button
                label="Sync now"
                variant="secondary"
                loading={cloudBusy}
                onPress={async () => {
                  setCloudBusy(true);
                  try {
                    const r = await syncToCloud();
                    if (r.skipped) Alert.alert('Not synced', r.skipped);
                    else Alert.alert('Synced',
                      `Uploaded ${r.pushed.vehicles} vehicles, ${r.pushed.cranks} crank events, ` +
                      `${r.pushed.rollups} hourly summaries.` +
                      (r.pulled.vehicles ? `\nPulled ${r.pulled.vehicles} new vehicle(s).` : ''));
                  } catch (e: any) {
                    Alert.alert('Sync failed', e?.message ?? String(e));
                  } finally { setCloudBusy(false); }
                }}
              />
            </>
          ) : (
            <>
              <Heading>Not configured</Heading>
              <Caption style={{ marginTop: 4 }}>
                The app works fully without this. To turn it on, put your project URL and anon key in
                {' '}<Text style={{ fontWeight: '700' }}>.env.local</Text> and restart the dev server —
                see docs/SUPABASE.md. Nothing is uploaded until you do.
              </Caption>
            </>
          )}
        </Card>

        <SectionHeader title="About" />
        <Card>
          <View style={{ alignItems: 'center', paddingVertical: space.md }}>
            <Wordmark size={21} />
          </View>
          <Divider />
          <KeyValue k="App version" v={Constants.expoConfig?.version ?? '1.0.0'} />
          <KeyValue k="Device contract" v={`v${CONTRACT_VERSION}`} />
          <KeyValue k="Vehicles tracked" v={String(fleet.length)} />
          <Divider />
          <Body dim>
            BatteryBuddy estimates the charge and health of a 12 V lead-acid starter battery from three measured
            signals — terminal voltage, current, and temperature — captured by an ESP32 with a 24-bit
            simultaneous-sampling ADC.
          </Body>
        </Card>

        <SectionHeader title="Danger zone" />
        <Card>
          <Button label="Delete all local data" variant="danger" onPress={wipe} />
        </Card>
      </ScrollView>
    </Screen>
  );
}
