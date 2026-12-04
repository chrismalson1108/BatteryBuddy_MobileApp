/**
 * Settings -> Problems & events (JS build 40).
 *
 * Everything the app knows went wrong, in one list, newest first: the board's
 * own restarts and crash reports (link_events), the connection coming and
 * going, board downloads that failed, cloud uploads that were refused,
 * firmware updates, and the app's own exceptions (app_events). Tap an entry
 * for the detail; Share sends the visible list as text.
 *
 * Opening the screen marks everything seen, so the Settings card can count
 * what is new since the last look.
 */
import React, { useCallback, useMemo, useState } from 'react';
import { FlatList, Pressable, RefreshControl, Share, Switch, Text, View } from 'react-native';
import { useFocusEffect } from 'expo-router';

import {
  CATEGORY_LABELS, emptyListCopy, filterTimeline, hiddenNotes, routineDropSummary, timelineText, visibleEntries,
  type ProblemCategory, type ProblemEntry,
} from '../domain/problems';
import {
  loadTimeline, markSeen, seenMs, setShowLinkLost, setShowRoutine, showLinkLost, showRoutine, TIMELINE_DAYS,
} from '../lib/problemsData';
import { logError } from '../lib/eventLog';
import { Body, Button, Caption, Card, EmptyState, Screen } from '../ui/components';
import { radius, space, type as T, useTheme, type Theme } from '../ui/theme';
import { contentStyle, useLayout } from '../ui/layout';

const FILTERS: (ProblemCategory | 'all')[] = ['all', 'board', 'connection', 'sync', 'cloud', 'firmware', 'trip', 'app'];

function fmtTime(ms: number): string {
  return new Date(ms).toLocaleString(undefined, {
    month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit', second: '2-digit',
  });
}

function severityColor(t: Theme, s: ProblemEntry['severity']): string {
  return s === 'error' ? t.bad : s === 'warning' ? t.watch : t.unknown;
}

const SEVERITY_WORD: Record<ProblemEntry['severity'], string> = {
  error: 'Error', warning: 'Warning', info: 'Info',
};

export default function ProblemsScreen() {
  const t = useTheme();
  // E46 (spec A.8.12): the reading width.
  const L = useLayout();
  const [entries, setEntries] = useState<ProblemEntry[] | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [filter, setFilter] = useState<ProblemCategory | 'all'>('all');
  const [open, setOpen] = useState<Set<string>>(new Set());
  const [lastSeen, setLastSeen] = useState(0);
  const [refreshing, setRefreshing] = useState(false);
  // Automatic attempts to reach a board that was not nearby: hidden unless
  // asked for (isRoutineAttempt). The choice is remembered on this phone.
  const [routineOn, setRoutineOn] = useState(false);
  // Ordinary drops - the phone walking out of range - and their reconnects:
  // hidden unless asked for (routineDrops). A drop that looks like a fault is
  // never hidden. Remembered on this phone.
  const [dropsOn, setDropsOn] = useState(false);

  const load = useCallback(async () => {
    try {
      const [list, seen, routine, drops] = await Promise.all([loadTimeline(), seenMs(), showRoutine(), showLinkLost()]);
      setEntries(list);
      setLastSeen(seen);
      setRoutineOn(routine);
      setDropsOn(drops);
      setLoadError(null);
      await markSeen();
    } catch (e: any) {
      setLoadError(e?.message ?? String(e));
      logError(e, { category: 'app', severity: 'error', code: 'problems.load_failed',
        message: 'The problems list could not be loaded' });
    }
  }, []);

  useFocusEffect(useCallback(() => { void load(); }, [load]));

  const shown = useMemo(() => (entries ? filterTimeline(entries, filter, routineOn, dropsOn) : []),
    [entries, filter, routineOn, dropsOn]);
  const visible = useMemo(() => (entries ? visibleEntries(entries, routineOn, dropsOn) : []), [entries, routineOn, dropsOn]);
  const routineCount = useMemo(() => (entries ?? []).filter((e) => e.routine).length, [entries]);
  const dropSummary = useMemo(() => routineDropSummary(entries ?? []), [entries]);
  // What the switches hide from the category on screen: said in the share
  // text and the empty list, so neither reads as "nothing happened".
  const notes = useMemo(() => hiddenNotes(
    (entries ?? []).filter((e) => filter === 'all' || e.category === filter), routineOn, dropsOn),
  [entries, filter, routineOn, dropsOn]);

  const toggleRoutine = (on: boolean) => {
    setRoutineOn(on);
    setShowRoutine(on).catch((e) => logError(e, { category: 'app', severity: 'warning',
      code: 'problems.setting_failed', message: 'Could not save the connection-attempts setting' }));
  };

  const toggleDrops = (on: boolean) => {
    setDropsOn(on);
    setShowLinkLost(on).catch((e) => logError(e, { category: 'app', severity: 'warning',
      code: 'problems.setting_failed', message: 'Could not save the lost-connections setting' }));
  };

  const toggle = (key: string) => setOpen((cur) => {
    const next = new Set(cur);
    if (next.has(key)) next.delete(key); else next.add(key);
    return next;
  });

  const share = async () => {
    try {
      await Share.share({ message: timelineText(shown, fmtTime, notes) });
    } catch (e) {
      logError(e, { category: 'app', severity: 'warning', code: 'problems.share_failed',
        message: 'Sharing the problems list failed' });
    }
  };

  const header = (
    <View>
      <Body dim>
        The last {TIMELINE_DAYS} days of board restarts, connection drops, failed downloads and uploads, firmware
        updates, trip route recording and app errors. Tap an entry for the detail.
      </Body>
      <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: space.sm, marginVertical: space.md }}>
        {FILTERS.map((f) => {
          const on = f === filter;
          const n = f === 'all' ? visible.length : visible.filter((e) => e.category === f).length;
          return (
            <Pressable key={f} onPress={() => setFilter(f)} accessibilityRole="button"
              accessibilityState={{ selected: on }} testID={`problems-filter-${f}`}
              style={{
                paddingHorizontal: 12, paddingVertical: 6, borderRadius: radius.pill,
                backgroundColor: on ? t.accent : t.surfaceAlt,
              }}>
              <Text style={[T.caption, { color: on ? '#fff' : t.text, fontWeight: '600' }]}>
                {f === 'all' ? 'All' : CATEGORY_LABELS[f]} {n}
              </Text>
            </Pressable>
          );
        })}
      </View>
      <View style={{ flexDirection: 'row', alignItems: 'center', gap: space.md, marginBottom: space.md }}>
        <View style={{ flex: 1 }}>
          <Text style={[T.body, { color: t.text }]}>Show connection attempts</Text>
          <Caption>
            The app tries every board when it opens. Attempts to reach one that was not nearby, or made while
            the phone's Bluetooth was off{routineCount ? ` (${routineCount} recorded)` : ''}, are hidden unless this is on.
          </Caption>
        </View>
        <Switch testID="problems-show-routine" value={routineOn} onValueChange={toggleRoutine}
          accessibilityLabel="Show connection attempts" />
      </View>
      <View style={{ flexDirection: 'row', alignItems: 'center', gap: space.md, marginBottom: space.md }}>
        <View style={{ flex: 1 }}>
          <Text style={[T.body, { color: t.text }]}>Show lost connections</Text>
          <Caption testID="problems-link-lost-caption">
            The connection drops every time the phone leaves the car. Hidden unless this is on: a drop that lasted
            over a minute, with no board restart around it, no download or firmware update under way and no run of
            other drops - and the reconnect or failed reconnect right after it. Every other drop is shown, including
            any the app cannot check yet.
            {dropSummary ? (dropsOn ? ` (${dropSummary.replace(/ hidden$/, '')} shown.)` : ` ${dropSummary}.`) : ''}
          </Caption>
        </View>
        <Switch testID="problems-show-link-lost" value={dropsOn} onValueChange={toggleDrops}
          accessibilityLabel="Show lost connections" />
      </View>
      {shown.length ? (
        <Button label="Share this list" variant="secondary" onPress={share} style={{ marginBottom: space.md }} />
      ) : null}
    </View>
  );

  if (loadError) {
    return (
      <Screen>
        <EmptyState title="Could not load problems" body={loadError}
          action={<Button label="Try again" onPress={() => void load()} />} />
      </Screen>
    );
  }

  return (
    <Screen style={{ paddingHorizontal: 0 }}>
      <FlatList
        testID="problems-list"
        data={shown}
        keyExtractor={(e) => e.key}
        contentContainerStyle={[contentStyle(L, 'reading'), { paddingTop: L.pad, paddingBottom: space.xxl }]}
        ListHeaderComponent={header}
        refreshControl={<RefreshControl refreshing={refreshing}
          onRefresh={async () => { setRefreshing(true); await load(); setRefreshing(false); }} />}
        ListEmptyComponent={entries == null ? null : (
          <EmptyState {...emptyListCopy(entries, filter, routineOn, dropsOn)} />
        )}
        renderItem={({ item: e }) => {
          const expanded = open.has(e.key);
          const isNew = e.atMs > lastSeen && e.severity !== 'info';
          const color = severityColor(t, e.severity);
          return (
            <Card onPress={() => toggle(e.key)} style={{ marginBottom: space.sm, borderLeftWidth: 4, borderLeftColor: color }}>
              {/* The left side wraps; the severity tag keeps its width. Without
                  flex/flexShrink a vehicle name pushed "Warning" off the card. */}
              <View style={{ flexDirection: 'row', justifyContent: 'space-between', alignItems: 'flex-start', marginBottom: 4, gap: space.sm }}>
                <Caption style={{ flex: 1, flexShrink: 1 }}>
                  {fmtTime(e.atMs)} · {CATEGORY_LABELS[e.category]}
                  {e.deviceName ? ` · ${e.deviceName}` : ''}
                </Caption>
                <Text style={[T.caption, { color, fontWeight: '700', flexShrink: 0 }]}>
                  {isNew ? 'NEW · ' : ''}{SEVERITY_WORD[e.severity]}
                </Text>
              </View>
              <Text style={[T.body, { color: t.text, fontWeight: '600' }]}>{e.title}</Text>
              {expanded ? (
                <View style={{ marginTop: space.sm }}>
                  {e.detail.length ? e.detail.map((l, i) => (
                    <Text key={i} selectable style={[T.caption, { color: t.textDim, marginBottom: 2 }]}>{l}</Text>
                  )) : <Caption>No further detail was recorded.</Caption>}
                  {e.deviceId ? <Caption>Board id {e.deviceId}</Caption> : null}
                </View>
              ) : null}
            </Card>
          );
        }}
      />
    </Screen>
  );
}
