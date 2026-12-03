import React, { useCallback, useState } from 'react';
import { ScrollView, Text, View, Pressable, RefreshControl, Alert as RNAlert } from 'react-native';
import { useFocusEffect } from 'expo-router';
import { useRouter } from '../../ui/nav';
import { useShallow } from 'zustand/react/shallow';

import * as DB from '../../db';
import { useApp } from '../../state/store';
import {
  Body, Button, Caption, Card, Chevron, EmptyState, Heading, MAX_FONT_SCALE, Pill, Row, Screen, SectionHeader, Skeleton,
} from '../../ui/components';
import { animateLayout } from '../../ui/motion';
import { space, toneText, type as T, useTheme, type Theme, type Tone } from '../../ui/theme';
import { contentStyle, MEASURE, useLayout } from '../../ui/layout';
import { useNowS } from '../../ui/clock';
import { fmtAgo, fmtWhen } from '../../ui/format';
import {
  alertHeadline, groupAlerts, OTHER_VEHICLES, SEVERITY_WORDS, severityTone, WHAT_TO_DO_FALLBACK, whatToDo,
  type AlertGroup, type AlertSeverity,
} from '../../ui/alertDisplay';
import { useRenderOnResume } from '../../lib/clock';
import { alertGroupKey, selectOpenAlerts } from '../../domain/openAlerts';

/** The reading width from which a card's three buttons sit side by side (spec A.8.7); stacked below it. */
export const ALERT_BUTTONS_SIDE_BY_SIDE_FROM = 480;

const SEV_RANK: Readonly<Record<string, number>> = { critical: 3, warn: 2, info: 1 };

/** The severity's FILL, for the card's 4-pt edge. ⚠️ FROM severityTone, NOT severityColor: info was the green accent. */
function severityFill(t: Theme, tone: Tone): string {
  return tone === 'bad' ? t.bad : tone === 'watch' ? t.watch : tone === 'good' ? t.good : t.unknown;
}

/**
 * ⚠️ E45: A NEW BATTERY GRADED ON ITS RATING IS NOT "WEARING". domain/alerts.ts newBatteryWording raises soh_watch /
 * soh_replace for a battery fitted within NEW_BATTERY_DAYS and graded on the resistance its CCA rating implies, with its
 * own title ("{v}: new battery reads (far) weaker than its rating") and a body that says to check the rating on the
 * label, never to plan a replacement (e45Alerts.test.ts, the E44 Camry). GLANCE_TITLE.soh_watch ("Battery is wearing")
 * and WHAT_TO_DO's soh_watch / soh_replace lines ("plan to replace it") would undo that at Glance, so such a row keeps
 * its domain title as its headline and gets the label check as its What to do. The domain carries no marker for it
 * (src/domain is not P4's), so its title is the marker: the durable fix is a field on the alert.
 */
const NEW_BATTERY_RATED = /: new battery reads (far )?weaker than its rating$/;
export const NEW_BATTERY_WHAT_TO_DO = 'Check the CCA rating on the battery\'s label against the one entered. If they match, have the battery load-tested.';
export function isNewBatteryRatedAlert(a: { kind: string; title: string }): boolean {
  return (a.kind === 'soh_watch' || a.kind === 'soh_replace') && NEW_BATTERY_RATED.test(a.title ?? '');
}

/** An alert no longer open (cleared by the alert pass, or dismissed with Got it): listed only in the dismissed view. */
const isClosedAlert = (a: { acknowledged_at: number | null; resolved_at: number | null }) => a.acknowledged_at != null || a.resolved_at != null;

/** The closed "Other vehicles" row names its worst news, because a closed row still shows bad news (spec A.8.7). */
export function otherVehiclesSummary(worst: AlertSeverity | null, items: readonly { row: { severity: string } }[]): string | null {
  if (worst == null) return null;
  const k = items.filter((i) => i.row.severity === worst).length;
  if (worst === 'critical') return `${k} need${k === 1 ? 's' : ''} attention`;
  if (worst === 'warn') return `${k} to check soon`;
  return `${k} note${k === 1 ? '' : 's'}`;
}

export default function AlertsScreen() {
  const t = useTheme();
  const L = useLayout();
  // ⚠️ E46 (spec B.3a): THE CLOCK IS STATE. This screen is compiled by the React Compiler, which cached
  // alertsEmptyBody(alertsCheckedAt, Date.now()) on [alertsCheckedAt, showAll], so "Last checked 5 min ago" never
  // moved on a device. nowS moves on resume and every minute, so whatever reads it is computed again.
  const nowS = useNowS();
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
  // E46 (spec A.6): two skeleton cards until the first load resolves. "No open alerts" flashed first, before
  // anything had been read.
  const [loaded, setLoaded] = useState(false);
  const [refreshing, setRefreshing] = useState(false);
  const [otherOpen, setOtherOpen] = useState(false);
  // ⚠️ A FAILED READ IS NOT AN EMPTY LIST (spec A.6, honesty): it says so, with Try again, never "No open alerts".
  const [failed, setFailed] = useState(false);
  // Each card's Details, by alert id: the toggle sits at the end of the date line (spec A.8.7 wireframe), its body
  // below, so the screen holds which are open.
  const [detailsOpen, setDetailsOpen] = useState<ReadonlySet<string>>(() => new Set());

  const load = useCallback(async () => {
    try {
      setRows(await DB.listAlerts(showAll));
      setFailed(false);
    } catch {
      setFailed(true);
    } finally {
      setLoaded(true);
    }
    // Every vehicle's name, archived ones included: "Show alerts you've dismissed" lists their alerts.
    try {
      setNames(new Map((await DB.listAllVehicles()).map((v) => [v.id, { name: v.name, archived: v.archived_at != null }])));
    } catch { /* names from the fleet */ }
  }, [showAll]);

  useFocusEffect(useCallback(() => { void load(); }, [load]));

  // Pull to refresh (spec A.8.7): the screen's own load, then the fleet.
  const onRefresh = async () => {
    setRefreshing(true);
    try { await load(); await refreshFleet(); } catch { /* the list keeps what it holds */ } finally { setRefreshing(false); }
  };

  // ⚠️ E46: THE OPEN VIEW IS THE SAME LIST THE BADGE AND THE HOME BANNER COUNT (domain/openAlerts): vehicles still in
  // the fleet, one card per vehicle and kind, the most severe standing for it. It listed every open row raw, so a
  // warn on an archived vehicle - which no alert pass ever judges again - sat here with no badge pointing at it, and
  // the same condition raised on two phones was two cards. Those rows are still listed under "Show alerts you've
  // dismissed". An alert with no vehicle stays listed here (it can be acknowledged); the badge does not count it.
  const alerts = showAll ? rows : selectOpenAlerts(rows, fleet, { keepUnassigned: true });
  const notShown = showAll ? 0 : rows.length - alerts.length;

  /** The name an alert's vehicle is held under: in the fleet, else (archived) from the database; null if unknown. */
  const heldName = (id: string | null): string | null => {
    const inFleet = fleet.find((f) => f.vehicle.id === id)?.vehicle.name;
    if (inFleet) return inFleet;
    const held = id ? names.get(id) : undefined;
    if (!held) return null;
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
    ? `${notShown} more open alert${notShown === 1 ? ' is' : 's are'} not shown: for an archived vehicle, or the same condition raised twice. "Show alerts you've dismissed" lists ${notShown === 1 ? 'it' : 'them'}.`
    : null;

  // Presentation only (spec A.8.7): by vehicle in fleet order, most severe first, then newest. The open view is one
  // row per (vehicle, kind) already; "and N earlier" counts the other open rows of that condition, which Got it and
  // Snooze act on too. ⚠️ THE DISMISSED VIEW IS NOT COLLAPSED: it is the record of what was raised, and a row folded
  // into another there would have no way back to its own body.
  const inFleet = new Set(fleet.map((f) => f.vehicle.id));
  const groups: AlertGroup<DB.AlertRow>[] = groupAlerts(alerts, fleet).map((g) => (showAll
    ? {
      ...g,
      items: alerts
        .filter((a) => (g.vehicleId != null ? a.vehicle_id === g.vehicleId : a.vehicle_id == null || !inFleet.has(a.vehicle_id)))
        .sort((x, y) => (SEV_RANK[y.severity] ?? 0) - (SEV_RANK[x.severity] ?? 0) || y.created_at - x.created_at)
        .map((row) => ({ row, earlier: 0 })),
    }
    : { ...g, items: g.items.map((i) => ({ row: i.row, earlier: Math.max(0, group(i.row).length - 1) })) }));

  /** "and 2 earlier" when every other row of the condition is older than the shown one, else "and 2 more": the shown
   *  row is the MOST SEVERE, so a newer, milder repeat must not be called earlier. */
  const othersText = (a: DB.AlertRow, n: number): string | null => {
    if (n <= 0) return null;
    const newer = group(a).some((x) => x.id !== a.id && x.created_at > a.created_at);
    return `and ${n} ${newer ? 'more' : 'earlier'}`;
  };

  const sideBySide = L.contentWidth('reading') >= ALERT_BUTTONS_SIDE_BY_SIDE_FROM;
  const toggleLabel = showAll ? 'Show open only' : 'Show alerts you\'ve dismissed';

  const toggleDetails = (id: string) => {
    animateLayout();
    setDetailsOpen((open) => {
      const next = new Set(open);
      if (next.has(id)) next.delete(id); else next.add(id);
      return next;
    });
  };

  const card = (a: DB.AlertRow, earlier: number, inOther: boolean) => {
    // ⚠️ A CLEARED OR DISMISSED ROW (the dismissed view) MAKES NO PRESENT-TENSE CLAIM: its pill says what became of it
    // and the date line what it was. "Needs attention" on an alert the pass has cleared would be false.
    const closed = isClosedAlert(a);
    const tone: Tone = closed ? 'neutral' : severityTone(a.severity);
    const acked = a.acknowledged_at != null;
    const name = heldName(a.vehicle_id);
    const newBattery = isNewBatteryRatedAlert(a);
    const headline = alertHeadline(newBattery ? { title: a.title, kind: '' } : a, name);
    const todo = newBattery ? NEW_BATTERY_WHAT_TO_DO : (whatToDo(a.kind) ?? WHAT_TO_DO_FALLBACK);
    const when = [
      fmtWhen(a.created_at, 'day', { nowS }), othersText(a, earlier), closed ? `Was: ${SEVERITY_WORDS[a.severity]}` : null,
    ].filter(Boolean).join(' · ');
    const pill = closed ? (a.resolved_at != null ? 'Cleared' : 'Dismissed') : SEVERITY_WORDS[a.severity];
    const open = detailsOpen.has(a.id);
    const flex = sideBySide ? { flex: 1 } : undefined;
    return (
      <Card key={a.id} testID={`alerts-${a.id}`}
        style={{ opacity: acked ? 0.55 : 1, borderLeftWidth: 4, borderLeftColor: severityFill(t, tone) }}>
        <Row style={{ justifyContent: 'space-between', alignItems: 'flex-start' }}>
          <View style={{ flex: 1, minWidth: 0 }}>
            <Heading>{headline}</Heading>
            {inOther ? <Caption testID={`alerts-${a.id}-vehicle`}>{name ?? 'No vehicle'}</Caption> : null}
          </View>
          <Pill label={pill} tone={tone} testID={`alerts-${a.id}-severity`} />
        </Row>
        <Body dim style={{ marginTop: space.sm, maxWidth: MEASURE }}>{todo}</Body>
        {/* ⚠️ DETAILS IS CLOSED FOR EVERY KIND (spec A.8.7): the domain title, verbatim, is its first line, then the
            full body, unchanged. Open by default, an agm_undercharge body put 90 words at Glance. The toggle ends the
            date line, as in the wireframe, so it adds no row of its own. */}
        <Row style={{ justifyContent: 'space-between', alignItems: 'center', columnGap: space.sm, marginTop: space.xs }}>
          <Caption testID={`alerts-${a.id}-when`} style={{ flex: 1, minWidth: 0 }}>{when}</Caption>
          <Pressable
            testID={`alerts-${a.id}-body-toggle`}
            accessibilityRole="button"
            accessibilityState={{ expanded: open }}
            onPress={() => toggleDetails(a.id)}
            style={({ pressed }) => ({ minHeight: 44, flexDirection: 'row', alignItems: 'center', gap: 6, opacity: pressed ? 0.7 : 1 })}
          >
            <Text maxFontSizeMultiplier={MAX_FONT_SCALE} style={[T.label, { color: t.link, fontSize: 15, lineHeight: 20 }]}>Details</Text>
            <Chevron open={open} color={t.link} size={11} />
          </Pressable>
        </Row>
        {open ? (
          <View style={{ maxWidth: MEASURE, gap: space.xs }}>
            <Body>{a.title}</Body>
            {a.body ? <Body dim>{a.body}</Body> : null}
          </View>
        ) : null}

        {!acked ? (
          <View testID={`alerts-${a.id}-actions`}
            style={sideBySide ? { flexDirection: 'row', gap: space.sm, marginTop: space.sm } : { gap: space.sm, marginTop: space.sm }}>
            <Button label="Got it" variant="secondary" style={flex} onPress={() => void ack(a)} />
            <Button label="Snooze" variant="ghost" style={flex} onPress={() => snooze(a)} />
            {a.vehicle_id ? (
              <Button label="Open vehicle" variant="ghost" style={flex} onPress={() => router.push(`/vehicle/${a.vehicle_id}`)} />
            ) : null}
          </View>
        ) : null}
      </Card>
    );
  };

  let body: React.ReactNode;
  if (!loaded) {
    body = (
      <View testID="alerts-loading" style={{ gap: L.gap }}>
        {[0, 1].map((k) => (
          <Card key={k}>
            <Skeleton height={20} width="60%" />
            <View style={{ height: space.sm }} />
            <Skeleton height={44} />
          </Card>
        ))}
      </View>
    );
  } else if (failed && !rows.length) {
    body = (
      <View testID="alerts-failed" style={{ gap: space.sm }}>
        <Caption style={{ maxWidth: MEASURE }}>Couldn't read the alerts on this device.</Caption>
        <Button label="Try again" variant="secondary" fullWidth={false} onPress={() => { void load(); }} />
      </View>
    );
  } else if (!alerts.length) {
    body = (
      <EmptyState
        title={showAll ? 'No alerts recorded' : 'No open alerts'}
        body={showAll ? 'Nothing has been raised yet.' : [alertsEmptyBody(alertsCheckedAt, nowS), notShownLine].filter(Boolean).join('\n\n')}
        action={<Button label={toggleLabel} variant="ghost" onPress={() => setShowAll((v) => !v)} />}
      />
    );
  } else {
    body = (
      <>
        {groups.map((g) => {
          if (g.vehicleId != null) {
            return (
              <View key={g.vehicleId} testID={`alerts-group-${g.vehicleId}`} style={{ gap: L.gap }}>
                <SectionHeader title={g.name} />
                {g.items.map((i) => card(i.row, i.earlier, false))}
              </View>
            );
          }
          // Rows whose vehicle is not in the fleet: a last group, closed, that still names its worst news. ⚠️ ONLY OPEN
          // ROWS COUNT: the dismissed view lists cleared and dismissed rows too, and "1 needs attention" for a cleared
          // critical would be false.
          const openItems = g.items.filter((i) => !isClosedAlert(i.row));
          const worstOpen = openItems.reduce<AlertSeverity | null>((w, i) => {
            const s = i.row.severity as AlertSeverity;
            return w == null || (SEV_RANK[s] ?? 0) > (SEV_RANK[w] ?? 0) ? s : w;
          }, null);
          const summary = otherVehiclesSummary(worstOpen, openItems);
          const tone = severityTone(worstOpen ?? 'info');
          const title = `${OTHER_VEHICLES} (${g.items.length})`;
          return (
            <View key="other" testID="alerts-group-other" style={{ gap: L.gap }}>
              <Pressable
                testID="alerts-other-toggle"
                accessibilityRole="button"
                accessibilityState={{ expanded: otherOpen }}
                accessibilityLabel={summary ? `${title}, ${summary}` : title}
                onPress={() => setOtherOpen((o) => !o)}
                style={({ pressed }) => ({
                  minHeight: 44, flexDirection: 'row', alignItems: 'center', flexWrap: 'wrap', columnGap: space.sm,
                  marginTop: space.lg, opacity: pressed ? 0.7 : 1,
                })}
              >
                <Chevron open={otherOpen} color={t.textDim} />
                <Heading style={{ fontSize: 16 }}>{title}</Heading>
                {summary ? <Caption testID="alerts-other-summary" style={[T.label, { color: toneText(t, tone) }]}>{summary}</Caption> : null}
              </Pressable>
              {otherOpen ? g.items.map((i) => card(i.row, i.earlier, true)) : null}
            </View>
          );
        })}
        {notShownLine ? <Caption testID="alerts-not-shown" style={{ maxWidth: MEASURE }}>{notShownLine}</Caption> : null}
        <Button label={toggleLabel} variant="ghost" onPress={() => setShowAll((v) => !v)} />
      </>
    );
  }

  return (
    <Screen>
      <ScrollView
        testID="alerts-scroll"
        contentContainerStyle={[contentStyle(L, 'reading'), { paddingTop: L.pad, paddingBottom: 60, gap: L.gap }]}
        refreshControl={<RefreshControl refreshing={refreshing} onRefresh={() => { void onRefresh(); }} />}
      >
        {body}
      </ScrollView>
    </Screen>
  );
}

/**
 * ⚠️ B5.4: WHAT AN EMPTY LIST CAN CLAIM. It said "Every monitored battery is within its normal range" beside a
 * battery at the replace line, because no alert pass had run: the pass runs only after a board sync or on live
 * telemetry (store.ts runAlertPass), so a device that has not synced this launch has checked nothing. It says no
 * alert is raised, and when the check last ran - or that it has not run since the app opened.
 *
 * `checkedAtMs` is the store's alertsCheckedAt (milliseconds). `nowS` is the screen's useNowS() (spec B.3a): this
 * never reads the clock itself, so the compiled screen recomputes it whenever the time moves.
 */
export function alertsEmptyBody(checkedAtMs: number | null | undefined, nowS: number): string {
  if (checkedAtMs == null || !Number.isFinite(checkedAtMs)) {
    return 'Not checked yet since the app opened. Alerts are checked after the app talks to a monitor, so an empty '
      + 'list doesn\'t mean every battery is fine. Each vehicle\'s screen shows its latest figures.';
  }
  return `Last checked ${fmtAgo(checkedAtMs / 1000, nowS)}, on the data held on this device then. `
    + 'Alerts are checked again after the next sync with a monitor.';
}
