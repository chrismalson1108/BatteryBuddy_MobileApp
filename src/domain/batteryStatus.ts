/**
 * "Is my battery OK?" (E46 spec A.7): ONE status for a vehicle, for the fleet card and the vehicle hero alike.
 *
 * ⚠️ GREEN NEEDS EVERYTHING ELSE TO HAVE FAILED. The rules run in order and the first that matches wins; a 'good' tone
 * is reached only by R13, R13b and R14-R16, which need a health label of 'Good' (the whole DISPLAYED interval at or
 * above the watch line), no open warn or critical alert, a charge that is not low and a monitor that can see a battery.
 * Provisional, withheld, wide and Unknown health is never green (R12 is neutral; the green rules also refuse those
 * flags outright, R17).
 *
 * ⚠️ AGE CHANGES THE WORDS, NEVER THE COLOUR (Chris, 2026-12-03: "Nothing should turn grey after day old"). Data over
 * STATUS_FRESH_S old (R13) and a health figure not re-measured within HEALTH_STALE_AFTER_S (R13b) keep the good tone of
 * the health they report, and say that it is old: the clock glyph and the past tense ("No recent readings · Last data
 * 2 days ago. Health was good then."). Only fresh data and a recent health figure say "looks healthy" (R14-R16).
 *
 * ⚠️ NO SENTENCE PROMISES WHAT HAPPENS NEXT (vehicleView.ts noHealthFigureLine). "Have it tested", never "more starts
 * will tell". And no headline or detail names a line ("watch line", "replace line", "threshold"): the zones are given
 * as numbers computed from the constants.
 *
 * Pure. It reads no clock (nowS is an input: a value a compiled component derives from Date.now() never moves on a
 * device, spec B.3a) and imports nothing from src/ui (the caller computes the health label with theme.healthLabel).
 */
import { SOC_GOOD_FROM_PCT, SOC_LOW_PCT, isNewBatteryRatedAlert } from './alerts';
import { chargeAgoText } from './socEstimation';
import { MIN_CRANKS_FOR_A_BAND, SOH_REPLACE_BELOW, SOH_WATCH_BELOW } from './sohEstimation';
import { HEALTH_STALE_AFTER_S } from './vehicleView';

export type StatusTone = 'good' | 'watch' | 'bad' | 'neutral';
export type StatusGlyph = 'check' | 'triangle' | 'octagon' | 'hourglass' | 'clock';
export type StatusRule = 'R1' | 'R2' | 'R3' | 'R4' | 'R5' | 'R6' | 'R7a' | 'R7b' | 'R7c' | 'R7d' | 'R8' | 'R9' | 'R10'
  | 'R11' | 'R12' | 'R13' | 'R13b' | 'R14' | 'R15' | 'R16' | 'R17';
/** The same union as theme.ts's HealthLabel; batteryStatus.test.ts asserts they are mutually assignable. */
export type StatusHealthLabel =
  | 'Good' | 'At watch line' | 'Watch' | 'At replace line' | 'Watch or replace - undetermined' | 'Replace' | 'Unknown';

/** Data older than this is spoken of in the past tense (R13), never as the battery now. */
export const STATUS_FRESH_S = 86_400;

export interface StatusAlert {
  vehicle_id: string | null; kind: string; severity: 'info' | 'warn' | 'critical'; title: string;
  created_at: number; acknowledged_at: number | null; snoozed_until: number | null; resolved_at: number | null;
}

export interface BatteryStatusInput {
  nowS: number;
  vehicleId: string;
  vehicleName: string;
  /** movedBoardText(summary.movedBoard), or null when the monitor has not moved on. */
  movedBoardText: string | null;
  /** May contain other vehicles' rows; filtered by vehicleId inside. */
  alerts: readonly StatusAlert[];
  /** For `why` only. */
  alertsCheckedAtS: number | null;
  /** theme.healthLabel(hq), computed by the caller. */
  healthLabel: StatusHealthLabel;
  /** toneOf(t, healthColor(t, hq)), for R1 only. */
  healthToneIfLabelled: StatusTone;
  /** healthLabelWords(label), for R1's detail. */
  healthWordsForR1: string | null;
  /** soh?.asOfEpochS ?? null */
  healthAsOfS: number | null;
  /** summary.sohProvisional != null && displaySoh(soh) == null */
  provisional: boolean;
  /** hq != null && gaugeView(hq).value01 == null */
  healthWithheld: boolean;
  /** hq != null && hq.tier === 'withheld' && gaugeView(hq).value01 != null (a number past the Rough bar, E12) */
  healthWide: boolean;
  /** soh?.cranksSeen ?? null */
  cranksSeen: number | null;
  /** soh?.cranksUsable ?? null */
  cranksUsable: number | null;
  /** The figure PRINTED on this screen: shownFraction(plainFigure(cv.label), cv.value01). */
  charge01: number | null;
  /** !!wideFigureRange(cv) */
  chargeWide: boolean;
  /** charge.kind === 'last-rest' */
  chargeFromRest: boolean;
  /** chargeClosedHint(cv, charge, !!movedBoard) */
  chargeAgeHint: string | null;
  /**
   * E56: for a figure past the Rough bar (chargeWide), its label without the range ("last rest, 35 h ago · has been
   * driven since"); null otherwise. The status line never prints that range: the figure under it does (E12/E40).
   */
  chargeWideLabel?: string | null;
  /** lastUpdatedAt(summary, nowS) */
  updatedAtS: number | null;
  /** Vehicle screen only: rinJump?.state === 'rise'. */
  rinRise?: boolean;
  /**
   * The health figure is a recent replacement battery's, graded against the rating entered for it
   * (alerts.newBatteryGradedOnRating). The tone and the rule stay; the words say what that figure supports: check the
   * rating on the label. Absent: no.
   */
  newBatteryRated?: boolean;
  /** The health words + tier word + tierReasonLine, built by the caller (why[0]). */
  whyHealthLine?: string | null;
}

export interface BatteryStatus {
  tone: StatusTone; glyph: StatusGlyph; headline: string; detail: string | null; rule: StatusRule;
  /** The inputs that decided it, in plain words, for "Why this status" (Explain), in the A.7 order. */
  why: string[];
  /** The newest open info alert, for the hero's "Note" line; never affects tone. */
  note: StatusAlert | null;
}

/** "Wearing below {W} %": the watch line as a whole percentage (75). */
export const STATUS_WATCH_PCT = Math.round(SOH_WATCH_BELOW * 100);
/**
 * "Replace below {R} %": ONE decimal (46.2). SOH_REPLACE_BELOW is 0.4615, so "46" would put a 46.1 % reading under a
 * sentence that says it is below 46 (spec A.5).
 */
export const STATUS_REPLACE_PCT = Number((SOH_REPLACE_BELOW * 100).toFixed(1));

/**
 * ⚠️ A NEW BATTERY GRADED ON ITS RATING IS NOT "WEARING" (E45, alerts.ts newBatteryWording; E46 P7). A low figure on a
 * battery fitted weeks ago most likely means the rating entered for it is not the one on its label, so every Glance
 * surface says to check the label and none says it is wearing or to plan a replacement. The colour and the glyph are
 * the ones any battery with that figure gets: only the diagnosis changes. One text for the status line and the Alerts
 * tab's "What to do". (No "CCA" here: Glance, spec A.2.3. The alert's own body, in Details, names it.)
 */
export const NEW_BATTERY_WHAT_TO_DO = 'Check the rating on the battery\'s label against the one entered. If they match, have the battery load-tested.';

/* ------------------------------------------------------------------ alerts */

/** "Open" (spec A.7): not acknowledged, not resolved, not snoozed past now. */
export function isOpenAlert(a: StatusAlert, nowS: number): boolean {
  return !a.acknowledged_at && !a.resolved_at && !(a.snoozed_until != null && a.snoozed_until > nowS);
}

const newestFirst = (a: StatusAlert, b: StatusAlert) => b.created_at - a.created_at;

/** The open warn/critical rows for one vehicle (unacknowledged, unresolved, not snoozed past nowS), newest first. */
export function openAttention(alerts: readonly StatusAlert[], vehicleId: string, nowS: number): { critical: StatusAlert[]; warn: StatusAlert[] } {
  const mine = alerts.filter((a) => a.vehicle_id === vehicleId && isOpenAlert(a, nowS));
  return {
    critical: mine.filter((a) => a.severity === 'critical').sort(newestFirst),
    warn: mine.filter((a) => a.severity === 'warn').sort(newestFirst),
  };
}

/**
 * The one-word-per-concept title where the domain's differs (spec A.2.4, A.8.7). The domain title stays verbatim at
 * Explain (the first line inside an alert's Details).
 */
export const GLANCE_TITLE: Readonly<Partial<Record<string, string>>> = { soh_watch: 'Battery is wearing' };

/**
 * Domain titles whose words are retired from Glance (spec A.2.3: no "threshold", "watch line" or "replace line" at
 * Glance), by their stripped text, with the coarsening that says no more than they do. soh_replace's
 * "battery is at the replace threshold" is the interval ON the replacement line within its uncertainty - healthLabel's
 * 'At replace line', whose Glance words are "May need replacing" (statusWords.healthLabelWords).
 */
const GLANCE_REWORD: readonly (readonly [RegExp, string])[] = [
  [/^battery is at the replace threshold$/i, 'Battery may need replacing'],
];

/**
 * An alert's Glance headline: a new-battery alert keeps its own title (isNewBatteryRatedAlert: GLANCE_TITLE's "Battery
 * is wearing" is the diagnosis E45 took off it); GLANCE_TITLE[kind] when set; else the title with a leading "{vehicleName}: " (else any
 * prefix of up to 60 characters before ": ") stripped, and its first letter capitalised (GLANCE_REWORD rewords the
 * one domain title that names a line).
 */
export function alertHeadline(a: { title: string; kind: string }, vehicleName: string | null): string {
  const glance = isNewBatteryRatedAlert(a) ? undefined : GLANCE_TITLE[a.kind];
  if (glance) return glance;
  let s = a.title ?? '';
  const own = vehicleName ? `${vehicleName}: ` : null;
  if (own && s.startsWith(own)) s = s.slice(own.length);
  else {
    const m = /^[^:]{1,60}:\s+(\S[\s\S]*)$/.exec(s);
    if (m) s = m[1];
  }
  const reworded = GLANCE_REWORD.find(([re]) => re.test(s.trim()));
  if (reworded) return reworded[1];
  return s ? s[0].toUpperCase() + s.slice(1) : s;
}

/* ------------------------------------------------------------------ words */

/**
 * "29 min ago", the one relative format (src/ui/format.ts fmtAgo, which this must equal: batteryStatus.test.ts pins
 * it). Repeated here only because src/domain never imports src/ui.
 */
function agoText(epochS: number, nowS: number): string {
  const age = nowS - epochS;
  return age < 90 ? 'just now' : chargeAgoText(age);
}

const plain = (s: string) => s.replace(/[  ]/g, ' ');
/** "Dec 2" (+ ", 2025" when not this year): src/ui/format.ts fmtWhen(epochS, 'day', { nowS }), pinned equal in the test. */
function dayText(epochS: number, nowS: number): string {
  const d = new Date(epochS * 1000);
  const sameYear = new Date(nowS * 1000).getFullYear() === d.getFullYear();
  return plain(d.toLocaleDateString([], sameYear ? { month: 'short', day: 'numeric' } : { month: 'short', day: 'numeric', year: 'numeric' }));
}

const plural = (n: number, one: string, many: string) => `${n} ${n === 1 ? one : many}`;

/** R12's detail: where health stands, in the first words that apply. Never "{n} of {MIN}" with n >= MIN. */
function learningDetail(i: BatteryStatusInput): string {
  if (i.provisional || i.healthWide) return 'Early estimate only so far';
  if (i.healthWithheld) return 'Not certain enough for a number yet';
  const seen = i.cranksSeen ?? 0;
  if (!(seen > 0)) return 'No engine starts recorded yet';
  const usable = i.cranksUsable ?? 0;
  if (!(usable > 0)) return `${plural(seen, 'engine start', 'engine starts')} so far; none could be measured yet`;
  if (usable < MIN_CRANKS_FOR_A_BAND) return `${usable} of ${MIN_CRANKS_FOR_A_BAND} measurable engine starts so far`;
  return 'Not certain enough for a number yet';
}

/** An open alert as the status line's detail: its headline and, for a new battery graded on its rating, the one thing to do. */
function alertDetail(a: StatusAlert, vehicleName: string): string {
  const headline = alertHeadline(a, vehicleName);
  return isNewBatteryRatedAlert(a) ? `${headline}. Check the rating on its label.` : headline;
}

const withHint = (s: string, hint: string | null) => (hint ? `${s} · ${hint}` : s);

/* ------------------------------------------------------------------ the rules */

type Verdict = Omit<BatteryStatus, 'why' | 'note'>;
const v = (rule: StatusRule, tone: StatusTone, glyph: StatusGlyph, headline: string, detail: string | null): Verdict =>
  ({ rule, tone, glyph, headline, detail });

function verdict(i: BatteryStatusInput, open: { critical: StatusAlert[]; warn: StatusAlert[] }): Verdict {
  const label = i.healthLabel;
  const hint = i.chargeAgeHint;
  const chargePct = i.charge01 != null && Number.isFinite(i.charge01) ? i.charge01 * 100 : null;

  // R1: the monitor moved on. What is here stops at its last start, so it is history, in the health's own tone.
  if (i.movedBoardText != null) {
    const labelled = label !== 'Good' && label !== 'Unknown';
    const said = label !== 'Unknown' && i.healthWordsForR1 ? `Last health reading: ${i.healthWordsForR1}. ${i.movedBoardText}` : i.movedBoardText;
    // healthColor is never green for these labels; a caller that passes 'good' anyway gets neutral, never a green
    // "History only" (history is not a current verdict).
    const tone = labelled && i.healthToneIfLabelled !== 'good' ? i.healthToneIfLabelled : 'neutral';
    return v('R1', tone, 'clock', 'History only', said);
  }

  // R2: nothing at all yet. ⚠️ Only when that is TRUE: recorded starts, a withheld health or a charge hint that is a
  // reading ('withheld', 'no battery connected') are data, and fall to the rules that say what they are.
  const noData = i.updatedAtS == null && label === 'Unknown' && !i.provisional && !i.healthWithheld && !i.healthWide
    && !((i.cranksSeen ?? 0) > 0) && chargePct == null && (hint == null || hint === 'no reading yet');
  if (noData) {
    return v('R2', 'neutral', 'hourglass', 'Waiting for the first reading', 'Readings start once the monitor is fitted and the car is started.');
  }

  if (open.critical.length) return v('R3', 'bad', 'octagon', 'Needs attention now', alertDetail(open.critical[0], i.vehicleName));

  // ⚠️ R4-R6, R10, R11 ON A NEW BATTERY GRADED ON ITS RATING: the same rule, tone and glyph, with the label check in place
  // of "wearing" and "replace" (NEW_BATTERY_WHAT_TO_DO). "reads" / "may read" follows the interval, as the pill does.
  const nb = i.newBatteryRated === true;
  if (nb && label === 'Replace') return v('R4', 'bad', 'octagon', 'New battery reads far weaker than its rating', NEW_BATTERY_WHAT_TO_DO);
  if (nb && label === 'At replace line') return v('R5', 'bad', 'triangle', 'New battery may read far weaker than its rating', NEW_BATTERY_WHAT_TO_DO);
  if (nb && label === 'Watch or replace - undetermined') return v('R6', 'bad', 'triangle', 'Battery health is uncertain', NEW_BATTERY_WHAT_TO_DO);
  if (label === 'Replace') return v('R4', 'bad', 'octagon', 'Plan to replace this battery', `Its health is below ${STATUS_REPLACE_PCT} %.`);
  if (label === 'At replace line') {
    return v('R5', 'bad', 'triangle', 'This battery may need replacing soon', `Its health may be below ${STATUS_REPLACE_PCT} %. Have it tested.`);
  }
  if (label === 'Watch or replace - undetermined') {
    return v('R6', 'bad', 'triangle', 'Battery health is uncertain', 'It could be worn or still healthy. Have it tested.');
  }

  if (chargePct != null && chargePct < SOC_LOW_PCT) {
    // A wide figure says "may"; a rest says when; only a firm, current figure says "is". E56: "may" with the figure's
    // age, never its range (E59: the range is under "How sure is this?", not on the closed view).
    if (i.chargeWide) return v('R7a', 'watch', 'triangle', 'Charge may be low', i.chargeWideLabel ?? null);
    if (i.chargeFromRest) return v('R7b', 'watch', 'triangle', 'Charge was low at the last rest', withHint('Drive or charge it soon', hint));
    return v('R7c', 'bad', 'triangle', 'Charge is low', withHint('Drive or charge it soon', hint));
  }
  if (hint === 'no battery connected') {
    return v('R7d', 'watch', 'triangle', 'The monitor can\'t see a battery', 'It reads no battery voltage. Check that it is connected to the battery.');
  }

  if (open.warn.length) return v('R8', 'watch', 'triangle', 'Check soon', alertDetail(open.warn[0], i.vehicleName));

  if (i.rinRise) {
    return v('R9', 'watch', 'triangle', 'Keep an eye on this battery',
      'Its last engine start showed a sudden jump in resistance. Check that the terminals are clean and tight.');
  }

  if (nb && label === 'Watch') return v('R10', 'watch', 'triangle', 'New battery reads weaker than its rating', NEW_BATTERY_WHAT_TO_DO);
  if (nb && label === 'At watch line') return v('R11', 'watch', 'triangle', 'New battery may read weaker than its rating', NEW_BATTERY_WHAT_TO_DO);
  if (label === 'Watch') return v('R10', 'watch', 'triangle', 'Battery is wearing', `Its health is below ${STATUS_WATCH_PCT} %. No action needed yet.`);
  if (label === 'At watch line') {
    return v('R11', 'watch', 'triangle', 'This battery may be starting to wear', `Its health is close to ${STATUS_WATCH_PCT} %. Keep an eye on it.`);
  }

  if (label === 'Unknown') return v('R12', 'neutral', 'hourglass', 'Still learning this battery\'s health', learningDetail(i));

  // From here the label is 'Good'. ⚠️ DEFENSIVE: a Good label can never come with these flags (provisional and
  // withheld have no interval, so healthLabel is Unknown), but if a caller ever passes one, nothing below may be green.
  if (label !== 'Good' || i.provisional || i.healthWithheld || i.healthWide) return v('R17', 'neutral', 'hourglass', 'No verdict yet', null);

  // Old data keeps the good tone; the clock glyph and the past tense say it is old (Chris, 2026-12-03, header).
  if (i.updatedAtS == null) {
    return v('R13', 'good', 'clock', 'No recent readings', 'When this data arrived is not known. Health was good when last measured.');
  }
  if (i.nowS - i.updatedAtS > STATUS_FRESH_S) {
    return v('R13', 'good', 'clock', 'No recent readings', `Last data ${agoText(i.updatedAtS, i.nowS)}. Health was good then.`);
  }
  if (i.healthAsOfS != null && i.nowS - i.healthAsOfS > HEALTH_STALE_AFTER_S) {
    return v('R13b', 'good', 'clock', 'Health was good when last measured',
      `Last measured ${dayText(i.healthAsOfS, i.nowS)}. No engine start since then has been used for health.`);
  }

  // ⚠️ A REST OF ANY AGE IS NOT A CURRENT CHARGE (E35): whenever chargeClosedHint has something to say (a rest's age,
  // a range), it is said beside "charged".
  if (chargePct != null && !i.chargeWide && chargePct >= SOC_GOOD_FROM_PCT) {
    return v('R14', 'good', 'check', 'Battery looks healthy', withHint('Well charged', hint));
  }
  if (chargePct != null && !i.chargeWide) {
    return v('R15', 'good', 'check', 'Battery health looks good', hint ? `Partly charged · ${hint}` : 'Partly charged. A longer drive helps.');
  }
  // R16: charge unknown or wide. A wide or unknown charge is never "Well charged".
  // ⚠️ E56 (Chris, 2026-12-09: "Get rid of the wide range part. Get rid of it on the my vehicles screen too"): a wide
  // charge adds no line here. It read "State of charge has a wide range: 40–100% · last rest, 35 h ago · ..." on both
  // screens; the figure under the status line already prints that number with its age (its range one tap away, E59).
  const r16 = i.chargeWide ? null
    : hint === 'no reading yet' ? 'No charge reading yet'
      : hint === 'withheld' ? 'State of charge: no number yet'
        : null;
  return v('R16', 'good', 'check', 'Battery health looks good', r16);
}

/** "Why this status" (Explain), in the A.7 order: health, health age, charge, alerts counted, updated. */
function whyLines(i: BatteryStatusInput, openCount: number): string[] {
  const why: string[] = [];
  if (i.whyHealthLine) why.push(i.whyHealthLine);
  if (i.healthAsOfS != null && Number.isFinite(i.healthAsOfS)) why.push(`Health last measured ${dayText(i.healthAsOfS, i.nowS)}`);
  if (i.charge01 != null && Number.isFinite(i.charge01)) {
    why.push(withHint(`State of charge ${Math.round(i.charge01 * 100)}%`, i.chargeAgeHint));
  } else if (i.chargeAgeHint) {
    why.push(`State of charge: ${i.chargeAgeHint}`);
  }
  why.push(openCount ? `${plural(openCount, 'open alert', 'open alerts')}` : 'No open alerts');
  why.push('Alerts you dismissed or snoozed are not counted.');
  why.push(i.alertsCheckedAtS != null && Number.isFinite(i.alertsCheckedAtS)
    ? `Alerts last checked ${agoText(i.alertsCheckedAtS, i.nowS)}`
    : 'No alert check has run on this device since the app opened');
  if (i.updatedAtS != null && Number.isFinite(i.updatedAtS)) why.push(`Updated ${agoText(i.updatedAtS, i.nowS)}`);
  return why;
}

export function batteryStatus(i: BatteryStatusInput): BatteryStatus {
  const open = openAttention(i.alerts, i.vehicleId, i.nowS);
  // An info alert never changes the status: it is the hero's one "Note" line (an open agm_undercharge must not sit
  // unseen beside "Well charged").
  const note = i.alerts
    .filter((a) => a.vehicle_id === i.vehicleId && a.severity === 'info' && isOpenAlert(a, i.nowS))
    .sort(newestFirst)[0] ?? null;
  return { ...verdict(i, open), why: whyLines(i, open.critical.length + open.warn.length), note };
}
