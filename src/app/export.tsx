import React, { useCallback, useEffect, useMemo, useState } from 'react';
import { ScrollView, View, Pressable, Alert } from 'react-native';
import { useNavigation } from 'expo-router';

import * as DB from '../db';
import { useApp } from '../state/store';
import { exportArchive } from '../lib/export';
import { appVersionLabel } from '../version';
import {
  DEFAULT_SELECTION, EXPORT_KINDS, has, toggle,
  type ExportSelection, type ExportKind,
} from '../domain/exportSelection';
import { Body, Button, Caption, Card, Divider, Heading, Row, Screen, SectionHeader } from '../ui/components';
import { radius, space, type as T, useTheme } from '../ui/theme';

/** A tappable row with a tick. Plain, because there are a lot of them. */
function Check({ on, label, hint, onPress }: {
  on: boolean; label: string; hint?: string; onPress: () => void;
}) {
  const t = useTheme();
  return (
    <Pressable
      onPress={onPress}
      accessibilityRole="checkbox"
      accessibilityState={{ checked: on }}
      accessibilityLabel={label}
      style={{ paddingVertical: space.sm, flexDirection: 'row', gap: space.sm, alignItems: 'flex-start' }}
    >
      <View style={{
        width: 22, height: 22, borderRadius: radius.sm, marginTop: 1,
        borderWidth: on ? 0 : 1.5, borderColor: t.textDim,
        backgroundColor: on ? t.accent : 'transparent',
        alignItems: 'center', justifyContent: 'center',
      }}>
        {on ? <Body style={{ color: '#fff', fontWeight: '800', lineHeight: 20 }}>✓</Body> : null}
      </View>
      <View style={{ flex: 1 }}>
        <Body>{label}</Body>
        {hint ? <Caption>{hint}</Caption> : null}
      </View>
    </Pressable>
  );
}

const DAY = 86400;

/**
 * Choosing what to export.
 *
 * ⚠️ THE OLD EXPORT WAS ONE BUTTON AND ONE FILE. It produced a single CSV
 * containing every section of every vehicle with a `section` column, which is
 * unusable in a spreadsheet and impossible to aim — you could not ask for one
 * car, one date range, or one crank, and the raw numbers were not in it at all.
 * Chris asked to be able to "select which data we're downloading... what
 * cranking test from what car".
 */
export default function ExportScreen() {
  const t = useTheme();
  const nav = useNavigation();
  const fleet = useApp((s) => s.fleet);

  const [sel, setSel] = useState<ExportSelection>(DEFAULT_SELECTION);
  const [vehicles, setVehicles] = useState<DB.VehicleRow[]>([]);
  const [busy, setBusy] = useState(false);
  const [done, setDone] = useState<{ files: number; bytes: number } | null>(null);

  useEffect(() => { nav.setOptions({ title: 'Export data' }); }, [nav]);
  useEffect(() => { void DB.listAllVehicles().then(setVehicles).catch(() => {}); }, [fleet]);

  const setRange = (days: number | null) => setSel((s) => ({
    ...s,
    from: days == null ? null : Math.floor(Date.now() / 1000) - days * DAY,
    to: null,
  }));

  const rangeLabel = useMemo(() => {
    if (sel.from == null) return 'Everything';
    const days = Math.round((Date.now() / 1000 - sel.from) / DAY);
    return days >= 365 ? 'Last year' : `Last ${days} days`;
  }, [sel.from]);

  const run = useCallback(async () => {
    setBusy(true);
    setDone(null);
    try {
      const r = await exportArchive(sel, appVersionLabel());
      setDone({ files: r.files, bytes: r.bytes });
    } catch (e: any) {
      // ⚠️ SURFACE IT. An export that fails silently looks like a share sheet
      // the user dismissed, and they try again rather than telling anyone.
      Alert.alert('Export failed', e?.message ?? String(e));
    } finally {
      setBusy(false);
    }
  }, [sel]);

  const heavy = has(sel, 'waveforms') || has(sel, 'graphs');

  return (
    <Screen>
      <ScrollView contentContainerStyle={{ padding: space.lg, gap: space.md, paddingBottom: 80 }}>
        <Card>
          <SectionHeader title="Vehicles" />
          <Check
            on={sel.vehicleIds.length === 0}
            label="All vehicles"
            hint="Includes archived ones — their measurements are the point of archiving."
            onPress={() => setSel((s) => ({ ...s, vehicleIds: [] }))}
          />
          {vehicles.map((v) => (
            <Check
              key={v.id}
              on={sel.vehicleIds.includes(v.id)}
              label={v.name + (v.archived_at ? '  (archived)' : '')}
              onPress={() => setSel((s) => ({
                ...s,
                vehicleIds: s.vehicleIds.includes(v.id)
                  ? s.vehicleIds.filter((x) => x !== v.id)
                  : [...s.vehicleIds, v.id],
              }))}
            />
          ))}
        </Card>

        <Card>
          <SectionHeader title="What to include" />
          {EXPORT_KINDS.map(({ kind, label, hint }) => (
            <Check
              key={kind}
              on={has(sel, kind)}
              label={label}
              hint={hint}
              onPress={() => setSel((s) => toggle(s, kind as ExportKind))}
            />
          ))}
          {has(sel, 'locations') ? (
            /* !! SAY IT AT THE MOMENT OF CHOOSING. Every other kind in this
               list describes a battery; this one describes where the driver
               went, and the archive is a file that gets emailed. */
            <Caption style={{ color: t.watch }}>
              Drive routes include where the vehicle was driven. Leave this off if the archive is
              going to anyone outside the project.
            </Caption>
          ) : null}
          <Divider />
          <Row style={{ gap: space.sm, flexWrap: 'wrap' }}>
            <Button label="Everything" variant="ghost"
              onPress={() => setSel((s) => ({ ...s, kinds: EXPORT_KINDS.map((k) => k.kind) }))} />
            <Button label="Nothing" variant="ghost"
              onPress={() => setSel((s) => ({ ...s, kinds: [] }))} />
          </Row>
          {heavy ? (
            <Caption style={{ color: t.watch }}>
              Waveforms are 8,192 points per start, so this can run to hundreds of megabytes.
              The archive is uncompressed — a spreadsheet will still open it, it is just large.
            </Caption>
          ) : null}
        </Card>

        <Card>
          <SectionHeader title="Date range" />
          <Row style={{ gap: space.sm, flexWrap: 'wrap' }}>
            {[['Everything', null], ['Last 7 days', 7], ['Last 30 days', 30],
              ['Last 90 days', 90], ['Last year', 365]].map(([label, days]) => (
              <Button
                key={String(label)}
                label={String(label)}
                variant={rangeLabel === label ? 'secondary' : 'ghost'}
                onPress={() => setRange(days as number | null)}
              />
            ))}
          </Row>
          <Caption>
            {/* ⚠️ SAY THIS OUT LOUD. Cranks captured before the monitor had a
                time sync carry no timestamp, and those are the earliest
                measurements on any install — a date filter that dropped them
                would look like it worked. */}
            Readings taken before the monitor knew the date have no timestamp, so they are
            always included.
          </Caption>
        </Card>

        <Card>
          <SectionHeader title="Format" />
          <Body>
            One .zip containing a folder per data type, plus a README describing every column
            and its units.
          </Body>
          <Caption>
            Measurements are exported as recorded — resistance in ohms at the temperature it was
            measured at — alongside the derived values, and both temperature normalisations, so
            the numbers can be re-analysed rather than only read.
          </Caption>
        </Card>

        {done ? (
          <Card>
            <Heading>Exported</Heading>
            <Body>{done.files} files, {(done.bytes / 1024 / 1024).toFixed(1)} MB.</Body>
            <Caption>If the share sheet closed before you picked somewhere, run it again.</Caption>
          </Card>
        ) : null}

        <Button
          label={busy ? 'Building…' : 'Export'}
          onPress={() => void run()}
          loading={busy}
          disabled={busy || sel.kinds.length === 0}
        />
        {sel.kinds.length === 0 ? <Caption>Pick at least one thing to include.</Caption> : null}
      </ScrollView>
    </Screen>
  );
}
