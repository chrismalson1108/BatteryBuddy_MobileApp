/**
 * Plain words for the status, the health dial and the closed rows (E46 spec A.7, A.8.2, A.9 row 12a), and the ONE
 * derivation of batteryStatus's inputs from a vehicle summary that the fleet card and the vehicle hero share.
 *
 * ⚠️ COARSER, NEVER FIRMER (P2). Every word here is drawn from an existing verdict (healthLabel, healthFigureWords,
 * healthFigureColor, chargeClosedHint, the parked-current pill). None says "Healthy" unless the label is Good, and none
 * says what will happen next.
 */
import type { VehicleSummary } from '../state/store';
import { newBatteryGradedOnRating } from '../domain/alerts';
import type { BatteryStatusInput, StatusAlert, StatusTone } from '../domain/batteryStatus';
import { SOH_WATCH_BELOW, displaySoh } from '../domain/sohEstimation';
import { shownChargeFigure } from '../domain/shownCharge';
import type { QualifiedChargeFigure } from '../domain/socEstimation';
import { lastUpdatedAt, newerReadingS } from '../domain/syncHealth';
import { chargeClosedHint, gaugeView, movedBoardText, plainFigure, tierReasonLine, wideFigureRange } from '../domain/vehicleView';
import {
  healthColor, healthFigureColor, healthFigureWords, healthLabel, shownFraction, toneOf, type HealthLabel, type Theme,
} from './theme';

/** Glance words for a health label (the fleet pill, R1's detail); null for 'Unknown' (no pill). */
export function healthLabelWords(label: HealthLabel): string | null {
  switch (label) {
    case 'Good': return 'Healthy';
    case 'At watch line': return 'May be wearing';
    case 'Watch': return 'Wearing';
    case 'At replace line': return 'May need replacing';
    case 'Watch or replace - undetermined': return 'Uncertain';
    case 'Replace': return 'Replace it';
    default: return null;
  }
}

/** The words under the health dial when its health is unknown and the point is at or above the watch line. */
export const TOO_SOON_TO_CALL = 'Early estimate - too soon to call';

/**
 * Words under the health dial (A.7). They follow the INTERVAL whenever the label is not Good or Unknown, so 78 % with a
 * displayed 70-85 range no longer reads "Healthy" beside "May be wearing". 'Good': healthFigureWords(printed01, early).
 * 'Unknown': the cautious point words ("(early estimate)") below the watch line, else TOO_SOON_TO_CALL.
 * ⚠️ NEVER "Healthy" UNLESS 'Good': the Corolla's provisional 80 % read "Healthy (early estimate)" in green.
 */
export function healthDialWords(label: HealthLabel, printed01: number | null, early: boolean): string | null {
  switch (label) {
    case 'Good': return healthFigureWords(printed01, early);
    case 'At watch line': return 'May be wearing - keep an eye on it';
    case 'Watch': return 'Wearing - keep an eye on it';
    case 'At replace line': return 'May need replacing - have it tested';
    case 'Watch or replace - undetermined': return 'Uncertain - have it tested';
    case 'Replace': return 'Worn - plan to replace it';
    default:
      return printed01 != null && Number.isFinite(printed01) && printed01 < SOH_WATCH_BELOW
        ? healthFigureWords(printed01, true) : TOO_SOON_TO_CALL;
  }
}

/**
 * ⚠️ THE SAME TWO, FOR A NEW BATTERY GRADED ON ITS RATING (batteryStatus NEW_BATTERY_WHAT_TO_DO). "Wearing" and "Replace
 * it" are a diagnosis that figure does not support on a battery fitted weeks ago, so the pill and the dial say what the
 * status line says. The colour still comes from the interval (healthColor), and "may" where the interval reaches the
 * next zone. null: the label has no words of its own here, and the ordinary ones hold.
 */
export function newBatteryLabelWords(label: HealthLabel): string | null {
  switch (label) {
    case 'At watch line': return 'May be weaker than rated';
    case 'Watch': return 'Weaker than rated';
    case 'At replace line': return 'May be far weaker than rated';
    case 'Watch or replace - undetermined': return 'Uncertain';
    case 'Replace': return 'Far weaker than rated';
    default: return null;
  }
}

/** healthDialWords for a new battery graded on its rating. Good, and a number at or above the watch line: unchanged. */
export function newBatteryDialWords(label: HealthLabel, printed01: number | null, early: boolean): string | null {
  const words = newBatteryLabelWords(label);
  if (words) return `${words} - check its label`;
  return label === 'Unknown' && printed01 != null && Number.isFinite(printed01) && printed01 < SOH_WATCH_BELOW
    ? 'Weaker than rated - check its label (early estimate)' : healthDialWords(label, printed01, early);
}

/**
 * The health number's colour (and its arc and bar): E24's colour by the printed number (healthFigureColor), with the
 * one narrowing of spec A.4.2: while the label is 'Unknown' (provisional, withheld, or no interval) a number that
 * would be green is grey instead. Amber and red by the number stay exactly as E24 has them. The text shade of the
 * result is textOn(t, shade).
 */
export function healthFigureShade(t: Theme, printed01: number | null, label: HealthLabel): string {
  const c = healthFigureColor(t, printed01);
  return label === 'Unknown' && c === t.good ? t.unknown : c;
}

/**
 * The Glance text for chargeClosedHint's no-number outputs (A.9 row 12a); any other hint (an age, a range) is returned
 * unchanged. The domain strings stay batteryStatus's inputs and are not changed.
 */
export function chargeHintWords(hint: string | null): string | null {
  switch (hint) {
    case 'withheld': return 'No number yet';
    case 'no reading yet': return 'No reading yet';
    case 'monitor moved': return 'Monitor moved to another vehicle';
    case 'no battery connected': return 'No battery connected';
    default: return hint;
  }
}

/** The Parked current summary words for the existing pill label (A.8.2 table). The figure and its ± stay in the open card. */
export function parkedWords(pill: 'Normal' | 'Elevated' | 'Too high' | 'Inconclusive' | 'Not judged'): string {
  switch (pill) {
    case 'Normal': return 'Normal while parked';
    case 'Elevated': return 'Higher than usual while parked';
    case 'Too high': return 'Too high: something may be draining the battery';
    case 'Inconclusive': return 'Can\'t tell yet';
    default: return 'Not judged';
  }
}

/* --------------------------------------------------------------- the inputs */

/**
 * Is the health figure these screens print a recent replacement battery's, graded against the rating entered for it?
 * The alert pass's own test (alerts.newBatteryGradedOnRating) on the summary: the headline's basis, or with only a
 * provisional figure the reference it can have been graded on - not a measured baseline, and not its own learned one.
 */
export function newBatteryOnRating(s: Pick<VehicleSummary, 'soh' | 'sohProvisional' | 'battery' | 'batteryReplaced'>, nowS: number): boolean {
  const basis = displaySoh(s.soh) != null ? s.soh!.basis
    : s.sohProvisional == null || s.battery?.baseline_resistance != null || s.sohProvisional.q?.caps.includes('learned-basis') ? null
      : 'rated';
  return newBatteryGradedOnRating({
    basis, installedAt: s.battery?.installed_at, replacedRecently: s.batteryReplaced, nowS,
  }) != null;
}

type SummaryForStatus = Pick<VehicleSummary, 'vehicle' | 'soh' | 'sohProvisional' | 'movedBoard' | 'battery' | 'batteryReplaced'>
  & Parameters<typeof shownChargeFigure>[0] & Parameters<typeof lastUpdatedAt>[0];

/**
 * batteryStatus's input from a vehicle summary, by the derivations of spec A.7's input table: the fleet card and the
 * vehicle hero both call this, so the two can never judge the same car differently.
 *
 * `charge`: the charge figure THIS screen prints. Default: shownChargeFigure(summary, nowS), which is what the fleet
 * card prints. While live, the vehicle screen passes the figure its gauge prints, so the status is never softer than
 * the dial beneath it.
 */
export function statusInputFor(t: Theme, s: SummaryForStatus, o: {
  nowS: number;
  alerts: readonly StatusAlert[];
  alertsCheckedAtS: number | null;
  charge?: QualifiedChargeFigure;
  rinRise?: boolean;
  /**
   * E46 QA-D: this device's live frame from the car's own board (syncHealth.liveReadingS), counted as the newest
   * reading when it is newer. My Vehicles passes it; the vehicle screen lays its frame over `s.lastSample` instead,
   * which comes to the same updatedAtS. Ignored for a board that has moved on.
   */
  liveS?: number | null;
}): BatteryStatusInput {
  const { soh, movedBoard } = s;
  const hq = displaySoh(soh) != null ? soh?.q ?? null : null;
  const hv = gaugeView(hq);
  const label = healthLabel(hq);
  const prov = displaySoh(soh) == null ? s.sohProvisional ?? null : null;
  const charge = o.charge ?? shownChargeFigure(s, o.nowS);
  const cv = gaugeView(charge.q);
  const newBattery = newBatteryOnRating(s, o.nowS);
  const words = (newBattery ? newBatteryLabelWords(label) : null) ?? healthLabelWords(label);
  // why[0]: the health words, the exact label (Explain shows it), the tier word and why the tier is what it is.
  const provText = prov ? plainFigure(prov.q ? gaugeView(prov.q).label : `${Math.round(prov.soh * 100)}%`) : null;
  const healthText = hq ? plainFigure(hv.label) : provText ? `${provText}, early estimate` : 'no figure yet';
  const reason = hq ? tierReasonLine(hv) : null;
  const whyHealthLine = [
    `State of health: ${healthText}`,
    label !== 'Unknown' ? `${words} (${label})` : null,
    hq ? `Tier: ${hv.tierWord}` : null,
    reason,
  ].filter(Boolean).join(' · ');
  const tone = toneOf(t, healthColor(t, hq)) as StatusTone;
  return {
    nowS: o.nowS,
    vehicleId: s.vehicle.id,
    vehicleName: s.vehicle.name,
    movedBoardText: movedBoard ? movedBoardText(movedBoard) : null,
    alerts: o.alerts,
    alertsCheckedAtS: o.alertsCheckedAtS,
    healthLabel: label,
    healthToneIfLabelled: tone,
    healthWordsForR1: words,
    healthAsOfS: soh?.asOfEpochS ?? null,
    provisional: s.sohProvisional != null && displaySoh(soh) == null,
    healthWithheld: hq != null && hv.value01 == null,
    healthWide: hq != null && hq.tier === 'withheld' && hv.value01 != null,
    cranksSeen: soh?.cranksSeen ?? null,
    cranksUsable: soh?.cranksUsable ?? null,
    charge01: shownFraction(plainFigure(cv.label), cv.value01),
    chargeWide: !!wideFigureRange(cv),
    chargeFromRest: charge.kind === 'last-rest',
    chargeAgeHint: chargeClosedHint(cv, charge, !!movedBoard),
    updatedAtS: newerReadingS(lastUpdatedAt(s, o.nowS), movedBoard ? null : o.liveS),
    rinRise: o.rinRise ?? false,
    newBatteryRated: newBattery,
    whyHealthLine,
  };
}
