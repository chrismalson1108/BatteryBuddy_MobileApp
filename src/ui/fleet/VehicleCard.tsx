/**
 * One vehicle on My vehicles (E46 spec A.8.1): its status line, State of charge and State of health with their ages,
 * "Updated X ago", and "How sure is this?". Two shapes of the SAME card:
 *  - the grid card (every width): the figures side by side, the health pill on its own line under them;
 *  - the wide card (expanded, 2 vehicles or fewer, `fleet-wide`): the vehicle hero's composition, the name and status
 *    on the left and the two figures as ArcGauges at L.gauge.size on the right.
 * Both read ONE model (fleetCardModel), so the values, colour helpers, hints, pill, edge bar and testIDs cannot differ
 * (the wide card adds only `fleet-card-wide-row` and `fleet-card-open-figures`).
 *
 * ⚠️ NO CLOCK BELOW THE SCREEN (spec B.3a). `nowS` comes from the screen's useNowS(); this file is compiled by the React
 * Compiler on a device, where a Date.now() here would be cached on the card's props and "Updated 5 min ago" would
 * never move.
 *
 * ⚠️ COARSER, NEVER FIRMER (spec A.1 P2, CLAUDE.md's honesty rule). Every Glance word here is drawn from an existing
 * verdict: the status from batteryStatus (with the SAME derivations as the vehicle hero, statusInputFor), the pill
 * from healthLabel, the number's colour from chargeColor / healthFigureShade (never green while health is Unknown),
 * the charge line from chargeClosedHint (its age; a wide figure's range is in Details since E59). What a figure is NOT
 * sure of (the tier, the reason, "Withheld", the exact label) stays one tap away under "How sure is this?".
 *
 * ⚠️ NO "NO RECENT READINGS" OR "STILL LEARNING" LINE HERE (E50, Chris 2026-12-03: "Can you get rid of those no recent
 * readings or still learning part on the vehicles page"). The card draws no status line for FLEET_QUIET_RULES: R12
 * (health still being learned), R13 (no recent readings) and R13b (health last measured long ago). The figures keep
 * saying what that line said: "Updated 2 days ago", a charge's "last rest, 2 days ago", and the health figure's "early
 * estimate" or "No number yet". The vehicle screen keeps the line, with "Why this status".
 */
import React from 'react';
import { Pressable, Text, View } from 'react-native';

import type { VehicleSummary } from '../../state/store';
import { batteryStatus, type BatteryStatus, type StatusAlert } from '../../domain/batteryStatus';
import { MIN_CRANKS_FOR_A_BAND, displaySoh } from '../../domain/estimation';
import { shownChargeFigure } from '../../domain/shownCharge';
import { lastUpdatedAt, newerReadingS, staleSyncShort } from '../../domain/syncHealth';
import {
  chargeClosedHint, chargeLabelLine, gaugeView, headlineCcaRangeShort, movedBoardText, plainFigure, tierReasonLine,
  untieredProvisionalLine, wideFigureRange,
} from '../../domain/vehicleView';
import {
  ArcGauge, Caption, Card, Chevron, DetailsToggle, Divider, Heading, MAX_FONT_SCALE, MAX_FONT_SCALE_FIGURE, Pill, ProgressBar,
  Skeleton, StatusLine,
} from '../components';
import { fmtAgo } from '../format';
import { MEASURE, useLayout, type Layout } from '../layout';
import {
  chargeHintWords, healthDialWords, healthFigureShade, healthLabelWords, newBatteryDialWords, newBatteryLabelWords, newBatteryOnRating, statusInputFor,
} from '../statusWords';
import {
  chargeColor, chargeWords, healthColor, healthLabel, shownFraction, space, textOn, type as T, useTheme, type HealthLabel,
  type Theme,
} from '../theme';

/* ------------------------------------------------------------------ the words (A.9 rows 8-12b) */

/**
 * Why there is no health number, in plain words (A.9 rows 8-10). ⚠️ "No engine starts recorded yet" IS ONLY TRUE OF
 * ONE OF THESE: a vehicle never started with the monitor fitted and one whose starts were all refused want opposite
 * advice (SohResult.cranksSeen). ⚠️ NEVER "8 of 3": at or past MIN_CRANKS_FOR_A_BAND the count is not the reason, so
 * it says the figure is not certain enough.
 */
export function noHealthWords(soh: VehicleSummary['soh']): string {
  if (!soh || !(soh.cranksSeen > 0)) return 'No engine starts recorded yet';
  if (!(soh.cranksUsable > 0)) {
    return `${soh.cranksSeen} engine start${soh.cranksSeen === 1 ? '' : 's'} so far; none could be measured yet`;
  }
  if (soh.cranksUsable < MIN_CRANKS_FOR_A_BAND) return `${soh.cranksUsable} of ${MIN_CRANKS_FOR_A_BAND} measurable engine starts so far`;
  return 'Not certain enough for a number yet';
}

/** The home banner's line (A.9 row 28): critical vehicles first, else warn; null when neither (info never banners). */
export function attentionBannerWords(c: { criticalVehicles: number; warnVehicles: number }): { text: string; critical: boolean } | null {
  if (c.criticalVehicles > 0) {
    const n = c.criticalVehicles;
    return { text: `${n} vehicle${n === 1 ? '' : 's'} need${n === 1 ? 's' : ''} attention now`, critical: true };
  }
  if (c.warnVehicles > 0) {
    const n = c.warnVehicles;
    return { text: `${n} vehicle${n === 1 ? '' : 's'} to check soon`, critical: false };
  }
  return null;
}

/* ------------------------------------------------------------------ the model */

/** One figure as the card prints it. `color` is the FILL the verdict helper chose; text takes textOn(t, color). */
export interface FleetFigureModel {
  title: 'State of charge' | 'State of health';
  /** "45%", or "—" when there is no number. */
  text: string;
  fraction: number | null;
  color: string;
  /** The Glance line under the number (the charge's age or range; the health's "early estimate" or why none). */
  hint: string | null;
  /** The words under the dial (the wide card only). */
  words: string | null;
  /**
   * The words' colour (spec A.8.2: the hero's dial words). Charge: by its number, as the figure. Health: by the PILL's
   * colour, textOn(healthColor), which judges the whole interval: "Uncertain - have it tested" is never green beside a
   * red "Uncertain" pill (A.7: never softer than the pill). The arc and the number stay on healthFigureShade (E24).
   */
  wordsColor: string;
}

/**
 * The statuses My Vehicles does not draw (E50, header): they report an age or an estimate that the card's figures
 * already carry ("Updated ...", "last rest, ...", "early estimate"). Warnings, "Battery looks healthy", "Waiting for the
 * first reading" (an empty card says why) and "History only" (a board that moved on) are still drawn.
 */
export const FLEET_QUIET_RULES: ReadonlySet<BatteryStatus['rule']> = new Set<BatteryStatus['rule']>(['R12', 'R13', 'R13b']);

export interface FleetCardModel {
  status: BatteryStatus;
  /** False for FLEET_QUIET_RULES: the card draws no status line, and VoiceOver reads none. */
  showStatus: boolean;
  verdict: HealthLabel;
  /** healthColor: the pill and the edge bar (they judge the whole interval). */
  verdictColor: string;
  pill: string | null;
  charge: FleetFigureModel;
  health: FleetFigureModel;
  updatedText: string;
  stale: string | null;
  a11yLabel: string;
}

/**
 * One figure as VoiceOver reads it, WITH THE LINE UNDER IT. ⚠️ The card's Pressable carries this label, so VoiceOver
 * never reaches the hint captions inside it: without the hint here a wide charge would lose its range (E40, A.2.3: the
 * range never leaves the number), a rest of any age would be spoken as a current charge (E35), and a provisional or
 * withheld health would lose "early estimate" (CLAUDE.md's honesty rule). " · " is spoken as a pause.
 */
export const spokenFigure = (f: FleetFigureModel) => {
  const n = /^\d+(\.\d+)?%$/.test(f.text) ? `${f.title} ${f.text.replace('%', '')} percent` : `${f.title} no number yet`;
  return f.hint ? `${n}, ${f.hint.replace(/ · /g, ', ')}` : n;
};
const sentence = (x: string) => (/[.!?]$/.test(x.trim()) ? x.trim() : `${x.trim()}.`);

/**
 * Everything the card prints, from the summary alone (pure; `nowS` and the alerts are the screen's). The charge figure
 * is shownChargeFigure's, the SAME function and summary as the vehicle screen (E35), and it is handed to
 * statusInputFor so the status judges the figure this card prints.
 *
 * `liveS`: this device's live frame from THIS car's own board (syncHealth.liveReadingS; the screen decides whose board
 * it is), or null. It moves only "Updated" and the status's freshness, as the vehicle screen's does; the figures stay
 * the summary's.
 */
export function fleetCardModel(t: Theme, summary: VehicleSummary, o: {
  nowS: number; alerts: readonly StatusAlert[]; alertsCheckedAtS: number | null; liveS?: number | null;
}): FleetCardModel {
  const { vehicle, soh, lastSample, movedBoard } = summary;
  const { nowS } = o;
  // B4.1 (SOH-8, TEM-6(2)): the label and its colour come from the FULL interval, never the point.
  const hq = displaySoh(soh) != null ? soh?.q ?? null : null;
  const hv = gaugeView(hq);
  const verdict = healthLabel(hq);
  const verdictColor = healthColor(t, hq);
  // Build 45: a provisional health (no band yet) is shown with its word, and moves neither the pill, the edge bar,
  // the alerts nor the order.
  const prov = displaySoh(soh) == null ? summary.sohProvisional ?? null : null;
  const pv = prov?.q ? gaugeView(prov.q) : null;

  // ⚠️ E35: THE VEHICLE SCREEN'S FIGURE, FROM THE SAME FUNCTION ON THE SAME SUMMARY (domain/shownCharge.ts).
  const charge = shownChargeFigure(summary, nowS);
  const cv = gaugeView(charge.q);
  const chargeText = plainFigure(cv.label);
  const chargePrinted = shownFraction(chargeText, cv.value01);
  const chargeWideRange = wideFigureRange(cv);
  // ⚠️ A REST OF ANY AGE IS NOT A CURRENT CHARGE: its age is under it. E59: a figure past the Rough bar has its age
  // and no range beside it (the range is in Details).
  // The domain line (the vehicle gauge prints the same one); only its no-number words are made plain (A.9 row 12a).
  const chargeHintDomain = chargeClosedHint(cv, charge, !!movedBoard);

  const healthText = plainFigure(hq ? hv.label : prov ? (pv ? pv.label : `${Math.round(prov.soh * 100)}%`) : '—');
  const healthFraction = hq ? hv.value01 : prov ? (pv ? pv.value01 : prov.soh) : null;
  const healthPrinted = shownFraction(healthText, healthFraction);
  const healthWide = !!wideFigureRange(hv);
  // ⚠️ NO HEALTH RANGE ON SCREEN (E21). A shown figure that is not a measurement says so in a word (A.9 rows 11, 12b);
  // a withheld one says there is no number (row 12); none at all says why (rows 8-10).
  const healthHint = prov || healthWide ? 'early estimate'
    : healthFraction == null ? (hq ? 'No number yet' : noHealthWords(soh)) : null;

  // A new battery graded on its rating: the pill and the dial say what the status line says, never "Wearing".
  const newBattery = newBatteryOnRating(summary, nowS);
  // ⚠️ E46 QA-D: A LIVE FRAME IS A READING HERE TOO (syncHealth.liveReadingS). Without it this card said "No recent
  // readings · Last data 2 days ago" while the vehicle screen behind it said "Live" and "Updated just now".
  const liveS = movedBoard ? null : o.liveS ?? null;
  const status = batteryStatus(statusInputFor(t, summary, {
    nowS, alerts: o.alerts, alertsCheckedAtS: o.alertsCheckedAtS, charge, liveS,
  }));

  // ⚠️ THE NEWEST DATA ON THIS DEVICE, FROM WHICHEVER DEVICE TOOK IT (lastUpdatedAt, Chris 2026-11-04), or this
  // device's live frame when that is newer - the same time the status above judged.
  const updatedAt = newerReadingS(lastUpdatedAt(summary, nowS), liveS);
  // A board that has moved on has no "updated": what is here stops at its last start on this battery.
  const updatedText = movedBoard
    ? `Last data ${new Date(movedBoard.lastCrankS * 1000).toLocaleDateString([], { month: 'short', day: 'numeric' })}`
    : `Updated ${updatedAt != null ? fmtAgo(updatedAt, nowS) : 'never connected'}`;
  const stale = staleSyncShort(summary.syncHealth, nowS, lastSample?.epoch_s ?? null);

  const chargeFig: FleetFigureModel = {
    title: 'State of charge', text: chargeText, fraction: cv.value01,
    // E24 (Chris, 2026-11-05): coloured by the number, a last rest too; its age stays printed under it.
    color: chargeColor(t, chargePrinted),
    hint: chargeHintWords(chargeHintDomain),
    // ⚠️ A WIDE CHARGE IS NEVER CALLED "Well charged" (spec A.7, R16), not even "(wide range)" (E56): its age says
    // what it is, and Details says Withheld and gives its range.
    words: chargeWideRange ? null : chargeWords(chargePrinted),
    wordsColor: textOn(t, chargeColor(t, chargePrinted)),
  };
  const healthFig: FleetFigureModel = {
    title: 'State of health', text: healthText, fraction: healthFraction,
    // E24 by the number, with the one narrowing (spec A.4.2): never green while the label is Unknown.
    color: healthFigureShade(t, healthPrinted, verdict),
    hint: healthHint,
    // Only under a number: with none, "Early estimate - too soon to call" would describe an estimate that is not there
    // (the line under it says why there is none).
    words: healthPrinted != null ? (newBattery ? newBatteryDialWords : healthDialWords)(verdict, healthPrinted, !!prov || healthWide) : null,
    // The pill's colour, never the number's (spec A.8.2); unknownText while the label is Unknown.
    wordsColor: textOn(t, verdictColor),
  };

  // E50: a status the card does not draw is not spoken either; the figures' own lines and "Updated" still are.
  const showStatus = !FLEET_QUIET_RULES.has(status.rule);
  const a11yLabel = [
    vehicle.name, showStatus ? status.headline : null, showStatus ? status.detail : null,
    spokenFigure(chargeFig), spokenFigure(healthFig), updatedText,
  ].filter((x): x is string => !!x && !!x.trim()).map(sentence).join(' ');

  return {
    status, showStatus, verdict, verdictColor, pill: (newBattery ? newBatteryLabelWords(verdict) : null) ?? healthLabelWords(verdict), charge: chargeFig, health: healthFig,
    updatedText, stale, a11yLabel,
  };
}

/* ------------------------------------------------------------------ "How sure is this?" */

/** The battery's brand and ratings, as Details has always printed them. */
function batteryLine(battery: VehicleSummary['battery']): string {
  if (!battery) return 'No battery configured';
  const parts = [battery.brand, battery.rated_cca ? `${battery.rated_cca} CCA` : null, battery.rated_ah ? `${battery.rated_ah} Ah` : null]
    .filter(Boolean);
  return parts.length ? parts.join(' · ') : 'No rating set';
}

/**
 * Today's Details content, unchanged except the jargon reworded (A.9 rows 8-10), the exact health label (row 17's
 * Explain), and, for a health figure past the Rough bar, "Withheld · {its tier sentence}": the tier is never out of
 * reach (A.8.1). "provisional" and "Withheld" stay here verbatim (rows 11, 12: Explain keeps them).
 */
function CardDetails({ summary, nowS }: { summary: VehicleSummary; nowS: number }) {
  const t = useTheme();
  const { battery, soh, movedBoard } = summary;
  const hq = displaySoh(soh) != null ? soh?.q ?? null : null;
  const hv = gaugeView(hq);
  const verdict = healthLabel(hq);
  const prov = displaySoh(soh) == null ? summary.sohProvisional ?? null : null;
  const pv = prov?.q ? gaugeView(prov.q) : null;
  const charge = shownChargeFigure(summary, nowS);
  const cv = gaugeView(charge.q);
  const chargeReason = tierReasonLine(cv, [charge.label]);
  const chargeWide = wideFigureRange(cv);
  const healthWide = wideFigureRange(hv);
  const sub = { color: t.textDim, fontWeight: '700' as const };
  return (
    <View testID="fleet-card-details">
      <Divider />
      <Caption style={sub}>State of charge</Caption>
      {movedBoard ? <Caption>{movedBoardText(movedBoard)}</Caption> : (
        <>
          {cv.range && !chargeWide ? <Caption>{`${cv.range} · ${cv.tierWord}`}</Caption> : null}
          {/* B4.1 review round 3: a WITHHELD figure says so and why, as the Health block does. */}
          {charge.q && cv.tier === 'withheld' ? <Caption>{`${cv.tierWord} · ${cv.reason}`}</Caption> : null}
          {/* E59 (Chris, 2026-12-09, of "40–100% · last rest, 2 days ago": "I said get rid of these"): a figure past the
              Rough bar has no range beside its number any more, so its range is here, after "Withheld" and why - the
              order the vehicle screen's "How sure is this?" uses. */}
          {chargeWide ? <Caption testID="fleet-card-charge-range">{`Range ${chargeWide}`}</Caption> : null}
          {/* B5.4: not the reason a second time (chargeLabelLine). */}
          {chargeLabelLine(charge.label, cv, !!charge.q && cv.tier === 'withheld') ? <Caption>{charge.label}</Caption> : null}
          {chargeReason ? <Caption>{chargeReason}</Caption> : null}
          {/* E40: an older rest is shown because the newer one gives no number; why, as on the vehicle gauge. */}
          {charge.newerRest ? <Caption testID="fleet-card-newer-rest">{charge.newerRest}</Caption> : null}
        </>
      )}

      <Caption style={[sub, { marginTop: space.sm }]}>State of health</Caption>
      {/* Row 17 (Explain): the exact label the pill coarsens. */}
      {verdict !== 'Unknown' ? <Caption testID="fleet-card-health-label">{verdict}</Caption> : null}
      {/* No range (E21), and no tier word beside a number shown past the Rough bar: it would read "Unknown". */}
      {hq && !healthWide ? <Caption>{hv.range ? hv.tierWord : `${hv.tierWord} · ${hv.reason}`}</Caption> : null}
      {/* A.8.1: a health figure past the Rough bar printed no tier at all; the tier must never be out of reach. */}
      {hq && healthWide ? <Caption testID="fleet-card-health-withheld">{`Withheld · ${hv.tierSentence}`}</Caption> : null}
      {prov
        ? <Caption>{`provisional${pv ? ` · ${pv.tierWord}` : ''} · ${prov.reason}${untieredProvisionalLine(prov) ? ` · ${untieredProvisionalLine(prov)}` : ''}`}</Caption>
        : hq && headlineCcaRangeShort(soh)
          ? <Caption>{headlineCcaRangeShort(soh)}</Caption>
          : hq
            ? null
            : <Caption>{noHealthWords(soh)}</Caption>}
      {/* ⚠️ NO "~N mo" (B4.1, SOH-11): a bare projected life here would read as a date. */}

      <Caption style={[sub, { marginTop: space.sm }]}>Battery</Caption>
      <Caption>{batteryLine(battery)}</Caption>
    </View>
  );
}

/* ------------------------------------------------------------------ the pieces */

/** One figure on the grid card: what it is, the number in its verdict's text shade, a bar in the fill, the line under it. */
export function FleetFigure({ title, text, fraction, color, hint, testID }: {
  title: string; text: string; fraction: number | null; color: string; hint: string | null; testID?: string;
}) {
  const t = useTheme();
  const L = useLayout();
  return (
    <View style={{ flex: 1, minWidth: 0 }} testID={testID}>
      <Caption>{title}</Caption>
      <Text testID={testID ? `${testID}-number` : undefined} numberOfLines={1} adjustsFontSizeToFit minimumFontScale={0.7}
        maxFontSizeMultiplier={MAX_FONT_SCALE_FIGURE}
        style={{ fontSize: L.type.figure, fontWeight: '700', color: textOn(t, color), fontVariant: ['tabular-nums'], marginTop: 2 }}>{text}</Text>
      <View style={{ marginTop: space.xs }}><ProgressBar fraction={fraction ?? 0} color={color} height={8} /></View>
      {hint ? <Caption testID={testID ? `${testID}-hint` : undefined} style={{ marginTop: space.xs }}>{hint}</Caption> : null}
    </View>
  );
}

/** One figure on the wide card: its label, the ArcGauge at L.gauge.size, the words and the same line under it. */
function WideFigure({ fig, L, testID, below }: { fig: FleetFigureModel; L: Layout; testID: string; below?: React.ReactNode }) {
  return (
    <View testID={testID} style={{ width: L.gauge.size + 24, alignItems: 'center' }}>
      <Caption style={{ textAlign: 'center' }}>{fig.title}</Caption>
      {/* The grid card's `-number` ID, kept (A.8.1: the card's testIDs, unchanged); its only text is the gauge's label. */}
      <View testID={`${testID}-number`}>
        <ArcGauge testID={`${testID}-gauge`} value={fig.fraction} size={L.gauge.size} stroke={L.gauge.stroke} color={fig.color}
          label={fig.text} />
      </View>
      {fig.words ? (
        <Text testID={`${testID}-words`} maxFontSizeMultiplier={MAX_FONT_SCALE}
          style={[T.label, { color: fig.wordsColor, textAlign: 'center', marginTop: space.xs }]}>{fig.words}</Text>
      ) : null}
      {fig.hint ? <Caption testID={`${testID}-hint`} style={{ textAlign: 'center', marginTop: 2 }}>{fig.hint}</Caption> : null}
      {below}
    </View>
  );
}

/* ------------------------------------------------------------------ the card */

export interface VehicleCardProps {
  summary: VehicleSummary;
  onPress: () => void;
  nowS: number;
  alerts: readonly StatusAlert[];
  alertsCheckedAtS: number | null;
  /** The wide card (expanded, 2 vehicles or fewer). */
  wide?: boolean;
  /** "How sure is this?" is held by the screen, so an open card stays open when a resize remounts the list. */
  detailsOpen: boolean;
  onToggleDetails: (open: boolean) => void;
  /** This device's live frame from this car's own board, in seconds (fleetCardModel's `liveS`); null otherwise. */
  liveS?: number | null;
}

export function VehicleCard({ summary, onPress, nowS, alerts, alertsCheckedAtS, wide = false, detailsOpen, onToggleDetails, liveS = null }: VehicleCardProps) {
  const t = useTheme();
  const L = useLayout();
  const m = fleetCardModel(t, summary, { nowS, alerts, alertsCheckedAtS, liveS });
  const { vehicle } = summary;
  const subtitle = [vehicle.year, vehicle.make, vehicle.model].filter(Boolean).join(' ') || 'Vehicle';
  const pad = L.cardPad;

  const chevron = <View style={{ marginTop: 5 }}><Chevron /></View>;
  const nameRow = (
    <View style={{ flexDirection: 'row', alignItems: 'flex-start', gap: space.sm }}>
      <View style={{ flex: 1, minWidth: 0 }}>
        <Heading numberOfLines={1}>{vehicle.name}</Heading>
        <Caption numberOfLines={1}>{subtitle}</Caption>
      </View>
      {/* The wide card's chevron is at its trailing edge, after the gauges (A.8.1 wireframe). */}
      {wide ? null : chevron}
    </View>
  );
  // E50: no line for FLEET_QUIET_RULES ("No recent readings", "Still learning ..."); the figures carry their ages.
  const status = m.showStatus
    ? <View style={{ marginTop: space.md }}><StatusLine status={m.status} size="card" testID="fleet-card-status" /></View>
    : null;
  // Moved from the header row (A.8.1): on its own line, left-aligned, because "May need replacing" does not fit a
  // 113-154 pt health column. Coloured by healthColor, which judges the whole interval. No verdict, no pill.
  const pill = m.pill ? (
    <View style={{ marginTop: space.md, alignSelf: 'flex-start' }}><Pill testID="fleet-card-health-pill" label={m.pill} color={m.verdictColor} /></View>
  ) : null;

  // The grid card's footer sits at the bottom ('auto'), so closed cards in a row end level (A.8.1 "Equal heights").
  // ⚠️ NOT ON THE WIDE CARD: it has no neighbour to line up with, and 'auto' left a tall blank between the status and
  // "Updated" beside the dials (E46 QA defect 11). There it follows the status, as the A.8.1 wireframe draws it.
  const footer = (
    <View style={{ marginTop: wide ? 0 : 'auto', paddingHorizontal: pad, paddingBottom: pad }}>
      <View style={{ paddingTop: space.md }}>
        <Caption testID="fleet-card-updated">{m.updatedText}</Caption>
        {m.stale ? <Caption testID="fleet-card-stale" style={{ marginTop: 2, color: t.watchText }}>{m.stale}</Caption> : null}
      </View>
      {/* ⚠️ NOT INSIDE THE CARD'S PRESSABLE. A Pressable is one element to VoiceOver, so a control nested in it cannot be
          reached: the card opens the vehicle, this opens the card's own "How sure is this?". The label never shortens.
          ⚠️ NOT F1's Disclosure: it runs animateLayout() on every toggle, and spec A.4.5 keeps LayoutAnimation out of
          the fleet FlatList. DetailsToggle is the same shape (role button, accessibilityState.expanded) without it; the
          row keeps the 44-pt height, and its hitSlop the 44-pt target. */}
      <View style={{ minHeight: 44, justifyContent: 'center', alignItems: 'flex-start' }}>
        <DetailsToggle testID="fleet-card-details-toggle" title="How sure is this?" color={t.link} open={detailsOpen}
          onPress={() => onToggleDetails(!detailsOpen)} />
      </View>
      {detailsOpen ? <View style={{ maxWidth: MEASURE, gap: space.xs }}><CardDetails summary={summary} nowS={nowS} /></View> : null}
    </View>
  );

  // ⚠️ flexGrow: a grid card is stretched to its row's tallest card, and the Pressable takes that height, so no blank
  // part of the card is dead to a tap. The footer stays outside it (its marginTop 'auto' then resolves to 0).
  // ⚠️ NOT ON THE WIDE CARD (QA pass 2): its left column is stretched to the dials' height, and a growing Pressable
  // took all of it, so "Updated" and "How sure is this?" were still pushed to the card's bottom under a ~280-pt blank
  // even with the footer's marginTop at 0 (the defect-11 fix pinned the margin, not the growth). There the left column
  // flows top-down: name, status, then the footer straight under it.
  const pressStyle = ({ pressed }: { pressed: boolean }) => ({ flexGrow: wide ? 0 : 1, opacity: pressed ? 0.75 : 1, padding: pad, paddingBottom: 0 });
  const cardPress = (children: React.ReactNode) => (
    <Pressable testID="fleet-card-open" onPress={onPress} accessibilityRole="button"
      accessibilityLabel={m.a11yLabel} accessibilityHint="Opens the vehicle" style={pressStyle}>
      {children}
    </Pressable>
  );

  return (
    <Card style={{ padding: 0, overflow: 'hidden', flex: 1 }} testID="fleet-card">
      <View style={{ flexDirection: 'row', flex: 1 }}>
        {/* A verdict is carried by a full-height edge bar as well as colour, so it survives greyscale. No verdict, no bar.
            ⚠️ OVER THE CARD'S LEFT PADDING, NOT BESIDE IT: in the row it pushed a card with a verdict 5 pt to the right of
            one without, so Luke's name and figures did not line up with the Corolla's (E46 QA defect 12). */}
        {m.verdict !== 'Unknown' ? (
          <View testID="fleet-card-edge" style={{ position: 'absolute', left: 0, top: 0, bottom: 0, width: 5, zIndex: 1, backgroundColor: m.verdictColor }} />
        ) : null}
        {wide ? (
          // A.8.1: the hero's composition. Left: name, year/make/model, status and footer. Right: the two gauges with
          // their words, the pill under the health figure, and the chevron at the trailing edge.
          <View testID="fleet-card-wide-row" style={{ flex: 1, minWidth: 0, flexDirection: 'row' }}>
            <View style={{ flex: 1, minWidth: 0 }}>
              {cardPress(<>{nameRow}{status}</>)}
              {footer}
            </View>
            {/* The same tap, but ONE element to VoiceOver: the card's label above already speaks both figures and their
                lines, so this half is hidden from it rather than read twice. */}
            <Pressable testID="fleet-card-open-figures" onPress={onPress} accessible={false} accessibilityElementsHidden
              importantForAccessibility="no-hide-descendants"
              style={({ pressed }) => ({ opacity: pressed ? 0.75 : 1, padding: pad, flexDirection: 'row', gap: space.sm })}>
              <View>
                <View style={{ flexDirection: 'row', gap: space.md }}>
                  <WideFigure fig={m.charge} L={L} testID="fleet-card-charge" />
                  {/* The pill goes WITH THE HEALTH FIGURE it coarsens (A.8.1), under its words: left-aligned under the
                      pair it sat under the State of charge dial and read as the charge's verdict (QA pass 2). The
                      health column is L.gauge.size + 24 wide, so "May need replacing" fits on one line there. */}
                  <WideFigure fig={m.health} L={L} testID="fleet-card-health"
                    below={m.pill ? <View style={{ marginTop: space.sm }}><Pill testID="fleet-card-health-pill" label={m.pill} color={m.verdictColor} /></View> : null} />
                </View>
              </View>
              {chevron}
            </Pressable>
          </View>
        ) : (
          <View style={{ flex: 1, minWidth: 0 }}>
            {cardPress(
              <>
                {nameRow}
                {status}
                {/* ⚠️ HALF EACH, TOP-ALIGNED (build 45): neither figure can push the other off the card. */}
                <View style={{ flexDirection: 'row', marginTop: space.lg, alignItems: 'flex-start', gap: space.xl }}>
                  <FleetFigure testID="fleet-card-charge" title={m.charge.title} text={m.charge.text} fraction={m.charge.fraction}
                    color={m.charge.color} hint={m.charge.hint} />
                  <FleetFigure testID="fleet-card-health" title={m.health.title} text={m.health.text} fraction={m.health.fraction}
                    color={m.health.color} hint={m.health.hint} />
                </View>
                {pill}
              </>,
            )}
            {footer}
          </View>
        )}
      </View>
    </Card>
  );
}

/** Loading (spec A.6): two static skeleton cards, in the grid. */
export function FleetSkeletons() {
  const L = useLayout();
  const n = Math.min(2, L.fleetColumns);
  const w = n > 1 ? L.columnWidth('dashboard', n) : undefined;
  const card = (k: number) => (
    <View key={k} style={w != null ? { width: w } : null}>
      <Card style={{ gap: space.md }}>
        <Skeleton height={22} width="50%" />
        <Skeleton height={18} width="80%" />
        <Skeleton height={64} />
        <Skeleton height={16} width="40%" />
      </Card>
    </View>
  );
  return (
    <View testID="fleet-skeleton" style={n > 1 ? { flexDirection: 'row', gap: L.gap } : { gap: L.gap }}>
      {card(0)}{card(1)}
    </View>
  );
}
