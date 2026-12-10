/**
 * What the vehicle screen and the fleet card SAY about each qualified figure
 * (plan B4.1: PRE-3/PRE-4 surfaces, OCV-1 card, OCV-6/SOC-6 re-anchor marks,
 * SOH-3 Phase A, SOH-6 caption, SOH-8 card, SOH-11 card, TEM-5 cards).
 *
 * Pure sentences and selections, so every claim the two screens make can be
 * tested without a renderer (the B4.3 diagnosticsView pattern). Nothing here
 * computes a new number: each figure comes from the module that qualifies it
 * (socCharge, sohEstimation, wearTrend, parasitic, ocvQuality), and each
 * function only decides what may be shown of it and in which words.
 *
 * ⚠️ NO FIGURE WITHOUT ITS TIER, AND NO LABEL ON A SIDE OF A LINE ITS
 * INTERVAL SPANS. A withheld figure is '—' with its reason; a range is part of
 * the number; and the health label comes from the full interval (theme.ts).
 */
import type { CcaSource } from './batteryCatalog';
import { crankLabel } from './crankKey';
import { CFlag, RawFlag, TFlag, type CrankEvent } from '../device/contract';
import { coveringAnnotations, DQ_POLICY, isDqKind, type DqAnnotation } from './dataQuality';
import { crankRTerms, impliedCcaRange, SOH_VALIDATED_TEMP_C } from './bands';
import { REST, SETTLED_REST_S } from './chemistry';
import { OCV_GOOD_FROM_S, OCV_ROUGH_FROM_S } from './ocvQuality';
import {
  displayRange, displayText, lowerTier, qualify, TIER_LABEL, tierText, TIER_ORDER, wideRangeDisplay, type Qualified, type Tier,
} from './qualifier';
import { SOH_BOX } from './provenance';
import { accuracyRawFields, rawStateMeaning } from './rawState';
import { firmwareAtLeast } from './resetReason';
import { voltsCalibratedAt, withheldCharge, type BoardCountInput, type ChargeCal } from './socCharge';
import type { Rest } from './restReadings';
import { dqWindowWords, type SocAnchor } from './history';
import type { QualifiedChargeFigure } from './socEstimation';
import {
  CCA_DERATE, CCA_DERATE_PLAUSIBLE, type MeasurementRefusal, type SohBand, type SohResult, type SohSubset,
} from './sohEstimation';
import { WEAR_MIN_SPAN_DAYS, type WearTrend } from './wearTrend';
import { eolMethods } from './methodsSoh';
import { isUncheckedSegment } from './firmwareTimeline';
import { fmtMilliamps } from './parasitic';

const finite = (x: number | null | undefined): x is number => x != null && Number.isFinite(x);

/** The tier's own word, as every pill prints it: qualifier.ts's TIER_LABEL (one table, B4.1 review). */
const TIER_WORD = TIER_LABEL;

/** "N min" under 90 minutes, else whole hours ROUNDED UP (an age bound is never shortened). */
export function ageAtMostText(s: number): string {
  return s < 90 * 60 ? `${Math.max(1, Math.ceil(s / 60))} min` : `${Math.ceil(s / 3600)} h`;
}

/* ------------------------------------------------------------------ *
 * Charge (PRE-3 surface)
 * ------------------------------------------------------------------ */

/**
 * The board count's anchor, named: "counted since a 12-hour rested reading at
 * most 31 h ago". The age is RawState's upper bound at the read (atS) plus the
 * time since that read, so it is an upper bound now too, and says "at most".
 */
export function boardAnchorText(b: Pick<BoardCountInput, 'anchorKind' | 'anchorAgeMaxS' | 'atS'>, nowS: number): string {
  const kind = b.anchorKind === 'rested12h' ? 'a 12-hour rested reading'
    : b.anchorKind === 'rested65orRestored' ? 'the monitor\'s 65-minute reading or an anchor restored after a restart'
      : 'an anchor the monitor did not name';
  if (!finite(b.anchorAgeMaxS) || !finite(b.atS)) return `counted since ${kind}; its age was not reported`;
  const age = b.anchorAgeMaxS + Math.max(0, nowS - b.atS);
  return `counted since ${kind} at most ${ageAtMostText(age)} ago`;
}

/**
 * A figure as My Vehicles and the vehicle screen print it, without the approximate sign (Chris, 2026-11-05: "it's obviously
 * rough, just say 95 %"). ⚠️ THE TEXT ONLY: displayText and the qualifier are untouched, so the 5-point grid of a Rough
 * figure and its tier and range in Details stand. OPEN_WORK E15.
 */
export function plainFigure(text: string): string {
  return text.replace(/^≈/, '');
}

/** What a vehicle says when its board has gone on to another one (DB.movedBoardForVehicle): nothing is lost, and why no live figure. */
export function movedBoardText(m: { movedToName: string | null; lastCrankS: number }): string {
  const when = new Date(m.lastCrankS * 1000).toLocaleDateString([], { month: 'short', day: 'numeric' });
  return `${m.movedToName ? `This monitor is on ${m.movedToName} now` : 'This monitor is no longer on this vehicle'}. Everything it recorded here is kept and shown, through its last start here on ${when}.`;
}

/**
 * The one short line under a charge gauge with no number (E13).
 * ⚠️ "no reading yet" ONLY WHEN THAT IS TRUE. A withheld figure has readings it will not stand behind, and a board
 * reading ~0 V has no battery on it; both used to print a warning here, and neither is "nothing yet". The reason is in
 * Details; the word is what stays on the closed view.
 */
export function chargeEmptyHint(label: string | null | undefined): string {
  if (label === 'not measured') return 'no reading yet';
  if (label === 'no battery connected') return label;
  return 'withheld';
}

/**
 * The range of a figure shown past the Rough bar (Withheld, with a number), or null. ⚠️ E12's CONDITION: such a figure
 * is shown, its tier stays Withheld. Its range is NOT printed beside the number on the closed view - health's since
 * E21, charge's since E59 (Chris, 2026-12-09: "I said get rid of these") - but in "How sure is this?" and Details.
 */
export function wideFigureRange(g: Pick<GaugeView, 'tier' | 'value01' | 'range'> | null | undefined): string | null {
  return g && g.tier === 'withheld' && g.value01 != null && g.range ? g.range : null;
}

/**
 * The line under the State of charge figure on the closed view, ONE rule for My Vehicles and the vehicle gauge (E35:
 * the two screens show the same thing):
 *  - no number: "monitor moved" for a board that has moved on, else chargeEmptyHint;
 *  - ⚠️ E40 (Chris, 2026-11-11: "It should always be showing the latest SOC"): a number past the Rough bar is shown
 *    with its label, which carries its age ("estimate, reads high · 5h after engine off", "last rest, 23 h ago · has
 *    been driven since"). E59 (Chris, 2026-12-09, of "40–100% · last rest, 2 days ago" on both screens: "I said get
 *    rid of these"): its range is no longer beside it - the health figure's rule since E21. The range and the Withheld
 *    tier stay one tap away: "How sure is this?" on the vehicle screen, Details on the My Vehicles card;
 *  - a rest: its age ("last rest, 21 h ago · has been driven since"), whatever its tier;
 *  - anything else: nothing.
 */
export function chargeClosedHint(
  cv: Pick<GaugeView, 'tier' | 'value01' | 'range'>, charge: Pick<QualifiedChargeFigure, 'kind' | 'label'>, movedBoard: boolean,
): string | null {
  if (cv.value01 == null) return movedBoard ? 'monitor moved' : chargeEmptyHint(charge.label);
  if (wideFigureRange(cv)) return charge.label || null;
  return charge.kind === 'last-rest' ? charge.label : null;
}

export interface GaugeView {
  /** The text in the gauge: displayText (approximate sign by tier), or '—' when withheld. */
  label: string;
  /** 0..1 for the arc, null when withheld. */
  value01: number | null;
  /** The band [lo, hi] as 0..1 fractions, null when withheld. */
  band: [number, number] | null;
  /** "62–79%", null when withheld. */
  range: string | null;
  tier: Tier;
  tierWord: string;
  /** TIER_TEXT for the tier, with the reason filled in for a withheld one. */
  tierSentence: string;
  reason: string;
  /** "To improve" texts, listed only when the figure is withheld (plan B4.1). */
  unlocks: string[];
}

/** How many "to improve" texts a gauge lists: the qualifier orders them largest term first, then the caps. */
export const GAUGE_UNLOCKS_MAX = 3;

/** The first GAUGE_UNLOCKS_MAX distinct unlock texts (a term's remedy and a cap's can say the same thing). */
export function topUnlocks(unlocks: readonly string[]): string[] {
  const seen = new Set<string>();
  const out: string[] = [];
  for (const u of unlocks) {
    const k = u.trim().toLowerCase().replace(/[`.]/g, '');
    if (seen.has(k)) continue;
    seen.add(k);
    out.push(u);
    if (out.length >= GAUGE_UNLOCKS_MAX) break;
  }
  return out;
}

/**
 * The gauge view of any percentage Qualified (charge_pct or health_pct).
 *
 * E12 (Chris, 2026-11-04): a health_pct withheld only for a range wider than
 * the Rough bar still shows its number and band here, from `wideRangeFigure`.
 * E40 (2026-11-11): so does a charge_pct from chargeFigure's resting-voltage
 * tiers, the only charge producers that ask qualify() for it. Every other
 * figure and every other withheld reason is unaffected. The tier/tierWord stay
 * 'withheld'.
 */
export function gaugeView(q: Qualified | null | undefined): GaugeView {
  const wide = q ? wideRangeDisplay(q) : null;
  if (wide && q) {
    const { value, lo, hi } = q.wideRangeFigure!;
    return {
      label: wide.text, value01: value / 100, band: [lo / 100, hi / 100], range: wide.range, tier: 'withheld',
      tierWord: TIER_WORD.withheld, tierSentence: tierText(q), reason: q.reason, unlocks: topUnlocks(q.unlocks ?? []),
    };
  }
  if (!q || q.tier === 'withheld' || q.value == null) {
    const reason = q?.reason || 'nothing measured yet';
    return {
      label: '—', value01: null, band: null, range: null, tier: 'withheld', tierWord: TIER_WORD.withheld,
      tierSentence: tierText({ tier: 'withheld', reason }), reason, unlocks: topUnlocks(q?.unlocks ?? []),
    };
  }
  const band: [number, number] | null = finite(q.lo) && finite(q.hi) ? [q.lo / 100, q.hi / 100] : null;
  return {
    label: displayText(q), value01: q.value / 100, band, range: displayRange(q), tier: q.tier,
    tierWord: TIER_WORD[q.tier], tierSentence: tierText(q), reason: q.reason, unlocks: [],
  };
}

/** The data-quality kinds that ARE a temperature-sensor fault (the others that exclude temperature are windows). */
export const TEMP_SENSOR_FAULT_KINDS: readonly string[] = ['TEMP_FROZEN', 'TEMP_INVALID', 'TEMP_STUCK_REPORTED', 'TEMP_ABSENT'];

/** What the unmeasured-temperature remedy says when the cause is a data-quality window, not the sensor (B5.4). */
export const TEMP_WINDOW_REMEDY = 'Wait for readings outside the marked data-quality window: the sensor itself is not reported faulty, so this clears once newer readings are synced.';

/**
 * The gauge's "To improve" texts with the unmeasured-temperature remedy matched to its cause (B5.4, the
 * Simulator check): "Fix or replace the temperature sensor." was shown on the Falcon, whose temperature is
 * refused because it lies in an interleaved-streams window, not because the sensor failed. When the screen knows
 * the cause is a window (a live annotation excluding temperature covers the reading, none of them a sensor-fault
 * kind, and neither the board nor the log reports the sensor stuck), that remedy is replaced by
 * TEMP_WINDOW_REMEDY. Otherwise (a sensor fault, or the cause unknown) the list is unchanged. Text only.
 */
export function unlocksForTempCause(unlocks: readonly string[], cause: 'sensor' | 'window' | 'unknown', sensorRemedy: string): string[] {
  if (cause !== 'window') return [...unlocks];
  return topUnlocks(unlocks.map((u) => (u === sensorRemedy ? TEMP_WINDOW_REMEDY : u)));
}

/** The cause of an unmeasured temperature at `atS`, from what the screen holds (B5.4). */
export function tempInvalidCause(a: {
  stuck: boolean; annotations: readonly DqAnnotation[]; deviceId: string | null | undefined; atS: number | null | undefined;
}): 'sensor' | 'window' | 'unknown' {
  if (a.stuck) return 'sensor';
  if (!a.deviceId || !finite(a.atS)) return 'unknown';
  const hits = coveringAnnotations(a.annotations, a.deviceId, a.atS, a.atS, 'temperature');
  if (!hits.length) return 'unknown';
  return hits.some((h) => TEMP_SENSOR_FAULT_KINDS.includes(h.kind)) ? 'sensor' : 'window';
}

/**
 * The charge gauge's caption and detail. The board's count names its anchor
 * kind and age; every other source keeps chargeFigure's own detail.
 */
export function chargeDetail(charge: Pick<QualifiedChargeFigure, 'source' | 'detail'>, board: BoardCountInput | null | undefined, nowS: number): string {
  if (charge.source === 'board' && board) {
    const a = boardAnchorText(board, nowS);
    return `${a[0].toUpperCase()}${a.slice(1)}. ${charge.detail}`;
  }
  return charge.detail;
}

/**
 * The words beside a provisional health figure that has no Qualified, so its
 * missing tier is SAID rather than left out (B4.1: no figure is shown without
 * its tier). Null when there is no such figure. No tier is computed here.
 * Since B5.3 every source provisionalSoh returns carries a Qualified (the
 * 'rested-few' one gained it, cap few-starts), so this is only a guard for a
 * hand-built provisional figure without one.
 */
export const UNTIERED_PROVISIONAL_TEXT = 'no tier: its uncertainty is not sized yet';
export function untieredProvisionalLine(prov: { q?: Qualified | null } | null | undefined): string | null {
  return prov && !prov.q ? UNTIERED_PROVISIONAL_TEXT : null;
}

/**
 * Why a shown (not withheld) figure has the tier it has: "Rough: single
 * observation." (plan B4.1: the gauge shows TIER_TEXT AND q.reason). null when
 * there is no reason (nothing capped it), when the figure is withheld (its
 * reason is already in the tier sentence), or when the detail beside it
 * already says it (the board and phone counts put "Capped: <reason>" there).
 */
export function tierReasonLine(v: Pick<GaugeView, 'tier' | 'tierWord' | 'reason'>, alreadyShown: readonly (string | null | undefined)[] = []): string | null {
  const r = (v.reason ?? '').trim();
  if (v.tier === 'withheld' || !r) return null;
  if (alreadyShown.some((x) => x != null && x.includes(r))) return null;
  return `${v.tierWord}: ${r}.`;
}

/**
 * The charge label under the fleet card's figure, or null when it would only restate what the card already
 * says (B5.4, the Simulator check: "Withheld · the temperature was not measured" and then "not computed
 * (temperature not measured)"). A withheld figure's "not computed (<reason>)" label is the same reason as the
 * Withheld line above it (chargeFigure builds both from one qualifier); a label equal to the tier word is the
 * tier again. Every other label stays.
 */
export function chargeLabelLine(label: string, v: Pick<GaugeView, 'tier' | 'tierWord'>, withheldLineShown: boolean): string | null {
  if (label === v.tierWord) return null;
  if (withheldLineShown && v.tier === 'withheld' && /^not computed \(/.test(label)) return null;
  return label;
}

/** Why the phone's own count has no value (B5.4, D1/D3): what anchors it, and what is missing. */
export function phoneCountNotStartedReason(restTempValid: boolean | null): string {
  return 'the phone\'s own count has no anchor yet: it starts only from a reading rested 12 h at a measured temperature, or after 12 h of quiet this phone watched'
    + (restTempValid === false ? '; the newest rested reading here was taken at a temperature that was not measured' : '');
}

/**
 * The board's logged count, refused as the headline, in words (B5.4, D1/D3). With no board read in hand
 * (`boardIn` null: no estimator read stored, or one that could not be decoded) the firmware is blamed only when
 * it is KNOWN to be older than 0.34.0 (review round 1: a 0.34.0+ board could be told its firmware was too old);
 * otherwise it says no anchor information has been read yet. `firmware` is the device's, when boardIn has none.
 */
export function boardCountNotShownReason(
  boardIn: { firmware?: string | null } | null | undefined, refused: string | null | undefined, firmware?: string | null,
): string {
  if (refused) return `the monitor's logged count has no band here (${refused})`;
  if (!boardIn) {
    const m = rawStateMeaning(firmware ?? null);
    return m.known && !m.anchorByte
      ? 'this monitor\'s firmware does not report how its logged count was anchored, so the count cannot be banded (firmware 0.34.0 or newer reports it)'
      : 'no anchor information has been read from this monitor yet, so its logged count cannot be banded';
  }
  return 'the monitor\'s logged count is not the headline figure on this screen, so it has no band here';
}

/**
 * The methods panel's coulomb inputs (socMethods coulombPct, coulombSource, coulombQualified, phoneCount), with
 * the TRUE reason whenever a count has no value (B5.4, D1/D3). The two shown counts are exactly the screen's
 * (B3.2's gates: the board's live frame only from this vehicle's board, else its logged count only when
 * chargeFigure made it the headline; the phone's SOC-7 count only once anchored and gap-checked). What changes
 * is the words when neither has a value: the row used to fall back to "Not anchored yet - the battery has not
 * rested long enough" even with a dozen rested readings and the board's logged count in hand. Now: the board's
 * logged count's row says why it is not shown (charge.boardRefused, or a firmware that does not report its
 * anchor), with the phone's count beneath it saying why IT has no value; with no board count at all, the row
 * says why the phone's count has none. A live board count with no phone count stays the monitor's row alone,
 * as before. Never a number that was withheld before.
 */
export function coulombRows(a: {
  boardPanelSoc: number | null;
  phoneCountRow: { pct: number | null; qualified: Qualified } | null;
  charge: { source?: 'board' | 'phone' | string; q: Qualified | null; boardRefused?: string };
  boardIn: { soc: number | null; firmware?: string | null } | null | undefined;
  /** The board logged a count of its own (the newest log row's soc). */
  boardLogged: boolean;
  /** The B1.6 verdict on the newest rested reading's temperature (null: no rested reading). */
  restTempValid: boolean | null;
  /** The device's firmware, for the reason when no board read is in hand (boardCountNotShownReason). */
  firmware?: string | null;
}): {
  coulombPct: number | null; coulombSource: 'device' | 'app' | null; coulombQualified: Qualified | null;
  phoneCount: { pct: number | null; qualified: Qualified } | null;
} {
  const phoneWhy = withheldCharge(phoneCountNotStartedReason(a.restTempValid));
  if (a.boardPanelSoc != null) {
    return {
      coulombPct: a.boardPanelSoc * 100, coulombSource: 'device',
      coulombQualified: a.charge.source === 'board' && a.charge.q ? a.charge.q
        : withheldCharge(a.charge.boardRefused ?? 'the monitor\'s count has no band on this screen'),
      phoneCount: a.phoneCountRow,
    };
  }
  if (a.phoneCountRow) {
    return { coulombPct: a.phoneCountRow.pct, coulombSource: 'app', coulombQualified: a.phoneCountRow.qualified, phoneCount: null };
  }
  if (a.boardLogged || a.boardIn?.soc != null) {
    return {
      coulombPct: null, coulombSource: 'device',
      coulombQualified: withheldCharge(boardCountNotShownReason(a.boardIn, a.charge.boardRefused, a.firmware)),
      phoneCount: { pct: null, qualified: phoneWhy },
    };
  }
  // No count of either kind: the row stays "Coulomb counting" (no source: there is no count to name - the
  // legacy fields are never shown as the phone's, B3.2 review), with the phone count's real reason.
  return { coulombPct: null, coulombSource: null, coulombQualified: phoneWhy, phoneCount: null };
}

/* ------------------------------------------------------------------ *
 * Health (PRE-4 surface, SOH-6, SOH-8)
 * ------------------------------------------------------------------ */

/**
 * How a rating is named beside a figure built on it (E54 review 2): a size-group midpoint or a listing's title is not
 * the battery's own rating, and is not called one (batteryCatalog.ccaSourceText).
 */
export function ratingWords(ratedCca: number | null | undefined, source: CcaSource | null | undefined): { short: string; long: string } | null {
  if (!finite(ratedCca) || !(ratedCca > 0)) return null;
  const n = Math.round(ratedCca);
  if (source === 'catalog-midpoint') return { short: `size-group typical ${n} CCA`, long: `${n} CCA, its size group's typical rating` };
  if (source === 'barcode-title') return { short: `listed ${n} CCA`, long: `${n} CCA, the rating in its product listing` };
  // A source NOT RECORDED (every battery set up before schema v22) is called the rating, as the Battery and monitor card
  // ("Rated cold cranking amps") and the health band (bands.sohTerms widens only for the two sources above) treat it.
  return { short: `rated ${n} CCA`, long: `its ${n} CCA rating` };
}

/**
 * E54 (Luke, 2026-12-08: "include R0 normalized for R0 new ... for the %"): the health figure's own derivation, in
 * one line - the measured resistance, what it is against a new battery's, and the formula that turns that into the %:
 *   "Resistance 4.72 mΩ at 25 °C = 1.30 × new (3.63 mΩ, rule of thumb for its 625 CCA rating): 2 − 1.30 = 0.70, so health ≈70%"
 * Health is clamp(2 − R25 / R_ref) (sohReference.sohFromRatio), so the line is the arithmetic the figure was made by,
 * not a second estimate. ⚠️ THE % IS THE DIAL'S OWN TEXT, PASSED IN (E54 review 1): the dial rounds a Rough figure to
 * the nearest 5 (qualifier.displayText), so a % worked out here read "72 %" beside a dial at "70%". The arithmetic is
 * on the two decimals shown, so it always adds up as printed. Null with no headline ratio. ⚠️ The caller shows it
 * only beside a tiered figure: a withheld one (E12's wide figure included) gets no line, so no 1 %-precise point
 * appears beside a Withheld pill.
 */
export function healthDerivationText(
  soh: Pick<SohResult, 'resistance' | 'reference' | 'basis'> | null | undefined,
  shown: string, rating?: { ratedCca?: number | null; source?: CcaSource | null },
): string | null {
  if (!soh || !finite(soh.resistance) || !finite(soh.reference) || !(soh.resistance > 0) || !(soh.reference > 0)) return null;
  if (soh.basis === 'insufficient-data' || !shown || shown === '—') return null;
  const rShown = Math.round((soh.resistance / soh.reference) * 100) / 100;
  const r = rShown.toFixed(2);
  const words = ratingWords(rating?.ratedCca, rating?.source);
  const from = soh.basis === 'baseline' ? 'its first rested starts'
    : soh.basis === 'learned' ? 'its first starts'
      : words ? `rule of thumb for ${words.long}` : 'rule of thumb for its rating';
  const sum = rShown < 1 ? `under 1, so health ${shown} (capped)`
    : rShown >= 2 ? `2 or more, so health ${shown}`
      : `2 − ${r} = ${(2 - rShown).toFixed(2)}, so health ${shown}`;
  return `Resistance ${(soh.resistance * 1000).toFixed(2)} mΩ at 25 °C = ${r} × new (${(soh.reference * 1000).toFixed(2)} mΩ, ${from}): ${sum}`;
}

/**
 * E54 (Luke: "Shouldn't this just be CA? Why is the range so large?"). It stays CCA: the figure is (12.6 − 7.2 V) ×
 * d / R25, the cold-cranking test's own end voltage, so it is the label's quantity and is compared with the label's
 * rating; CA (at 0 °C) would read about a fifth higher and match nothing on the battery. The width is the rule of
 * thumb d (0.35-0.50, bands.impliedCcaRange) AND the measurement's own scatter (headlineCcaRange, B5.4: the R25 rank
 * interval and crankRTerms) - E54 review 2: on 733a the derate alone is x1.43 of a x1.96 range.
 */
export const CCA_RANGE_WHY = 'Wide because resistance becomes CCA through a rule of thumb (0.35-0.50) that varies by battery design, plus the scatter between starts.';

/** "cranks like 355–505 CCA": impliedCcaRange over the derate 0.35-0.50, rounded OUTWARD to 5 CCA. */
export function ccaRangeText(r25Ohm: number | null | undefined): string | null {
  if (!finite(r25Ohm)) return null;
  const r = impliedCcaRange(r25Ohm);
  if (!r) return null;
  const lo = Math.floor(r.lo / 5) * 5;
  const hi = Math.ceil(r.hi / 5) * 5;
  return `cranks like ${lo}–${hi} CCA`;
}

/** The fleet card's short form: "355–505 CCA". */
export function ccaRangeShort(r25Ohm: number | null | undefined): string | null {
  const t = ccaRangeText(r25Ohm);
  return t ? t.replace(/^cranks like /, '') : null;
}

/**
 * ⚠️ B5.4 (the Appendix C.2 item 4 hand-off): THE HEADLINE'S CCA RANGE CARRIES THE SAME TERMS AS THE CRANK
 * SCREEN'S. ccaRangeText(r25) spans only the derate 0.35-0.50 at the median R25, so the vehicle and fleet
 * "cranks like A–B CCA" was narrower than the health range beside it and than the crank screen's range for the
 * same quantity (history.crankCcaShown: R's own range and the cold-curve width as well). This one starts from
 * the headline subset's rank interval on R25 (r25Lo-r25Hi: bands.medianInterval, which already carries each
 * start's cold-curve width), widens it by R's own band (bands.crankRTerms: repeatability and condition, as the
 * crank screen's rQ), and takes the derate's spread at both edges. Rounded outward to 5 CCA. Null when the
 * headline has no median or no rank interval (no range rather than the narrower one).
 */
export function headlineCcaRange(soh: SohResult | null | undefined): { lo: number; hi: number } | null {
  const sub = headlineSubset(soh);
  if (!sub || !finite(sub.r25) || !(sub.r25 > 0) || !finite(sub.r25Lo) || !finite(sub.r25Hi) || !(sub.r25Lo > 0)) return null;
  const m = sub.r25 * 1000;
  const b = crankRTerms(m);
  const rq = qualify('r_mohm', m, b.terms, b.caps);
  if (!finite(rq.lo) || !finite(rq.hi) || !(rq.lo > 0)) return null;
  const rLo = Math.min(sub.r25Lo, sub.r25) * (rq.lo / m);
  const rHi = Math.max(sub.r25Hi, sub.r25) * (rq.hi / m);
  const atHi = impliedCcaRange(rHi);
  const atLo = impliedCcaRange(rLo);
  if (!atHi || !atLo) return null;
  return { lo: Math.floor(atHi.lo / 5) * 5, hi: Math.ceil(atLo.hi / 5) * 5 };
}

/** "cranks like 300–540 CCA" from headlineCcaRange, or null. */
export function headlineCcaRangeText(soh: SohResult | null | undefined): string | null {
  const r = headlineCcaRange(soh);
  return r ? `cranks like ${r.lo}–${r.hi} CCA` : null;
}

/** The fleet card's short form: "300–540 CCA". */
export function headlineCcaRangeShort(soh: SohResult | null | undefined): string | null {
  const r = headlineCcaRange(soh);
  return r ? `${r.lo}–${r.hi} CCA` : null;
}

/** The labelled set the headline median is over (null when there is no headline). */
export function headlineSubset(soh: SohResult | null | undefined): SohSubset | null {
  if (!soh) return null;
  if (soh.headlineSet === 'rested') return soh.subsets.rested;
  if (soh.headlineSet === 'all-grade') return soh.subsets.all;
  return null;
}

const pts = (x: number) => (Math.abs(x) >= 10 ? `${Math.round(x)}` : `${Math.round(x * 10) / 10}`);

/**
 * The caption under a health figure measured on the RATED basis (W2-139): the
 * reference is a textbook constant, named from sohReference's own CCA_DERATE
 * and CCA_DERATE_PLAUSIBLE (one constant per quantity, B4.1 review round 2).
 * The "range above includes it" sentence only when a range IS shown above: a
 * withheld figure shows none.
 */
export function ratedBasisCaption(ratedCca: number | null | undefined, rangeShown: boolean): string {
  const cca = finite(ratedCca) ? `${Math.round(ratedCca)}` : '—';
  const spread = `${CCA_DERATE_PLAUSIBLE.lo.toFixed(2)}-${CCA_DERATE_PLAUSIBLE.hi.toFixed(2)}`;
  return `Measured against what a NEW battery of the rated ${cca} CCA should read, using a rule-of-thumb derate `
    + `(${CCA_DERATE.toFixed(2)}) never calibrated on this hardware — not against this battery's own baseline. `
    + (rangeShown ? `The range above includes that constant's plausible ${spread}. ` : `That constant's plausible spread is ${spread}. `)
    + 'Treat it as indicative; a baseline from a known-new battery removes that term.';
}

/**
 * One line per term of the health figure, in plain words and points, for the
 * "Why N %" card: "CCA rule-of-thumb constant 0.35-0.50: −11/+13 points".
 * Every term the qualifier combined is listed; none is dropped.
 */
export function healthTermLines(q: Qualified | null | undefined, headline: SohSubset | null): string[] {
  if (!q) return [];
  const noun = headline?.set === 'rested' ? 'overnight starts' : 'starts';
  return q.terms.map((term) => {
    const k = term.kind === 'sigma' ? 2 : 1;
    const lo = Math.abs(term.lo) * k;
    const hi = Math.abs(term.hi) * k;
    const size = !Number.isFinite(lo) || !Number.isFinite(hi) ? 'unbounded'
      : Math.abs(lo - hi) < 1e-9 ? `±${pts(lo)} points` : `−${pts(lo)}/+${pts(hi)} points`;
    const label = term.id === 'soh-precision'
      ? `spread of the newest ${headline?.n ?? ''} ${noun}`.replace(/\s+/g, ' ')
      : term.id === 'derate' ? `CCA rule-of-thumb constant ${CCA_DERATE_PLAUSIBLE.lo.toFixed(2)}-${CCA_DERATE_PLAUSIBLE.hi.toFixed(2)}`
        : term.id === 'temp-curve' ? 'temperature curve'
          : term.id === 'catalog-rating' ? 'rating taken from the size group, not the label'
            : term.label;
    return `${label}: ${size}`;
  });
}

/**
 * SOH-6 / C11: what the temperature correction has been checked on, for the
 * headline cranks' temperatures. The box is SOH_BOX (21-67 °C, one battery);
 * a start outside it is said, never hidden.
 */
export function healthTempCaption(temps: readonly (number | null | undefined)[], deviceId: string | null | undefined): string | null {
  const ts = temps.filter(finite);
  if (!ts.length) return null;
  const box = SOH_VALIDATED_TEMP_C;
  const whose = deviceId != null && (SOH_BOX.devices ?? []).includes(deviceId)
    ? 'this battery\'s starts' : 'the starts of the one battery it has been tested on (not this one)';
  const cold = ts.filter((t) => t < box.lo).length;
  const hot = ts.filter((t) => t > box.hi).length;
  if (!cold && !hot) return `Temperature correction checked against ${whose} at ${box.lo}-${box.hi} °C`;
  const parts: string[] = [];
  if (cold) parts.push(`${cold} of these starts ${cold === 1 ? 'was' : 'were'} colder than ${box.lo} °C, outside the range the correction has been checked in; the range shown is widened for that`);
  if (hot) parts.push(`${hot} of these starts ${hot === 1 ? 'was' : 'were'} hotter than ${box.hi} °C, outside the range the correction has been checked in, so the figure is capped at Rough`);
  return parts.join('. ');
}

/**
 * The mark beside one "Why N %" factor (B5.4, D5): its impact on the score when it has one, "check" in the
 * watch colour when its own text reports a failure or an unchecked assumption (state 'warn'), "context" in a
 * neutral colour for information only, and "ok" only for a factor that reports nothing wrong.
 */
export function factorMark(f: { impact: number; state?: 'warn' | 'context' }): { text: string; tone: 'watch' | 'good' | 'neutral' } {
  if (f.impact < -0.001) return { text: `${Math.round(f.impact * 100)}%`, tone: 'watch' };
  if (f.state === 'warn') return { text: 'check', tone: 'watch' };
  if (f.state === 'context') return { text: 'context', tone: 'neutral' };
  return { text: 'ok', tone: 'good' };
}

/** After this long without a new headline start, the card says why (plan B4.1). */
export const HEALTH_STALE_AFTER_S = 14 * 86400;

/** A refusal reason in a few words, for "mostly <reason>". */
export const REFUSAL_SHORT: Readonly<Record<MeasurementRefusal['reason'], string>> = {
  'chemistry-unknown': 'battery chemistry unknown',
  'dq-temperature': 'temperature not a measurement',
  'temp-frozen': 'temperature sensor stuck',
  'partly-recorded': 'partly recorded by the monitor',
  'no-start': 'the engine did not start',
  'rest-uncertain': 'rest before the start uncertain',
  'current-clipped': 'current past the sensor\'s range',
  'dq-rail': 'current sensor at its rail',
  'dq-setup': 'measurement setup changed',
  'dq-boot': 'just after a fault restart',
  'rest-too-low': 'battery too flat to read',
  'no-temperature': 'no temperature recorded',
  'too-cold': 'too cold to grade',
  'temp-implausible': 'implausible temperature',
  'below-soc-gate': 'battery under 70 % charge',
  'loaded-no-anchor': 'loaded start with no rested reading for its charge',
};

/**
 * Why there is no health figure at all, in one short plain line under the health dial (PR #118 review, 118-2):
 * "2 starts, neither graded yet: loaded start with no rested reading for its charge." Built from REFUSAL_SHORT, as
 * staleHealthLine is ("mostly <reason>" when one reason is more than half of them).
 *
 * `refusals`: the gate's verdict on each start the health figure saw (its headline window, its anchors, its marks).
 * Null - say nothing more than "no health figure yet" - unless EVERY one of them was refused and there are exactly
 * `cranksSeen` of them (SohResult.cranksSeen): a screen that judged a different set of starts from the health figure's
 * must not explain the figure with them.
 *
 * ⚠️ IT SAYS WHY, NEVER WHAT WILL HAPPEN NEXT. The Corolla's next rested reading (11-11 09:06, 12.552 V, 13.4 h, about
 * 33 °C) converts to about 70.0-70.4 % on the AGM curve (the review's figure); sohSocGate gives 70.6 % for a start at
 * 33 °C or cooler and 69.8 % / 69.1 % for one at 40 / 45 °C. That is the 70 % gate itself, so no line may promise that
 * the next start will grade.
 */
export function noHealthFigureLine(refusals: readonly (MeasurementRefusal | null)[], cranksSeen: number): string | null {
  const n = refusals.length;
  if (!n || n !== cranksSeen || refusals.some((r) => r == null)) return null;
  const counts = new Map<MeasurementRefusal['reason'], number>();
  for (const r of refusals) counts.set(r!.reason, (counts.get(r!.reason) ?? 0) + 1);
  const ranked = [...counts.entries()].sort((a, b) => b[1] - a[1]);
  const words = ranked.length === 1 ? REFUSAL_SHORT[ranked[0][0]]
    : ranked[0][1] * 2 > n ? `mostly ${REFUSAL_SHORT[ranked[0][0]]}`
      : `${ranked.slice(0, 2).map(([r]) => REFUSAL_SHORT[r]).join('; ')}${ranked.length > 2 ? '; and other reasons' : ''}`;
  const graded = n === 1 ? 'not graded yet' : n === 2 ? 'neither graded yet' : 'none graded yet';
  return `${n} start${n === 1 ? '' : 's'}, ${graded}: ${words}.`;
}

function dateText(epochS: number): string {
  return new Date(epochS * 1000).toLocaleDateString([], { month: 'short', day: 'numeric' });
}

/** "As of <date>" for the headline's newest start, or null without one. */
export function healthAsOfText(asOfS: number | null | undefined): string | null {
  return finite(asOfS) ? `As of the start on ${dateText(asOfS)}` : null;
}

/**
 * When the headline's newest start is more than HEALTH_STALE_AFTER_S old:
 * "No measurement-grade start since <date>: <count> refused, mostly <top
 * reason>". `newer` is every crank after the headline's newest, with its
 * refusal (null = admitted). A newer ADMITTED start that is not in the
 * headline (not after 8 h of rest, its rest not determined, or another
 * capture segment) is said as such, so the sentence never claims there was
 * none. `partial`: the caller holds only part of the newer cranks (the
 * screen's newest 40 do not reach back to the headline), so every count is a
 * lower bound and says "at least" (B4.1 review).
 */
export function staleHealthLine(
  asOfS: number | null | undefined, newer: readonly { refusal: MeasurementRefusal | null }[], nowS: number,
  opts: { partial?: boolean } = {},
): string | null {
  if (!finite(asOfS) || nowS - asOfS <= HEALTH_STALE_AFTER_S) return null;
  const atLeast = opts.partial ? 'at least ' : '';
  const refused = newer.filter((c) => c.refusal != null).map((c) => c.refusal!.reason);
  const admitted = newer.length - refused.length;
  const counts = new Map<MeasurementRefusal['reason'], number>();
  for (const r of refused) counts.set(r, (counts.get(r) ?? 0) + 1);
  const top = [...counts.entries()].sort((a, b) => b[1] - a[1])[0]?.[0] ?? null;
  const refusedText = refused.length ? `${atLeast}${refused.length} refused, mostly ${REFUSAL_SHORT[top!]}` : '';
  if (admitted === 0) {
    return refused.length
      ? `No measurement-grade start since ${dateText(asOfS)}${opts.partial ? ' among the newest starts held here' : ''}: ${refusedText}.`
      : `No measurement-grade start since ${dateText(asOfS)}${opts.partial ? ' among the newest starts held here' : ''}.`;
  }
  // ⚠️ NOT "NO START AFTER 8 H OF REST": an admitted start whose rest class is
  // 'unknown' may have followed 8 h of rest; it is left out because that was
  // not established (B3.3 r4 follow-up, wording).
  return `No start known to follow 8 h of rest since ${dateText(asOfS)}: ${atLeast}${admitted} newer measurement-grade start${admitted === 1 ? ' was' : 's were'} not used (not after 8 h of rest, rest not determined, or a different firmware capture)${refusedText ? `; ${refusedText}` : ''}.`;
}

/**
 * Is a crank's temperature not a measurement for the temperature panel: stuck
 * (frozenTemp.ts) or covered by a temperature-purpose annotation (TEMP_INVALID,
 * BOOT_BURST, ...), the same rule sohMethods voids its normalised rows by
 * (methodsSoh.ts). B4.1 review.
 */
export function crankTempVoid(c: { tempFrozen?: boolean | null; dqKinds?: readonly string[] | null } | null | undefined): boolean {
  if (!c) return false;
  return !!c.tempFrozen || (c.dqKinds ?? []).some((k) => isDqKind(k) && DQ_POLICY[k].purposes.includes('temperature'));
}

/* ------------------------------------------------------------------ *
 * Projected life (SOH-11)
 * ------------------------------------------------------------------ */

export interface WearCard {
  heading: string; caption: string; tier: Tier | null;
  /** The heading is the at-the-threshold warning, which a closed row has to go on saying. */
  atLine?: boolean;
}

/**
 * The projected-life card from the wear trend (wearTrend.ts). The months go
 * through eolMethods' own qualifier (eol_months: always a range, withheld when
 * open or wider than its ratio bar), so the card and the methods row cannot
 * disagree. A lower edge at or under 0, or the trend's own "at the condemn
 * resistance now" on a threshold/replace band, says so instead of a date.
 */
export function wearCard(w: WearTrend | null | undefined, band: SohBand | null | undefined): WearCard | null {
  if (!w) return null;
  const atLine = (w.monthsLo != null && w.monthsLo <= 0)
    || (w.atThresholdNow && (band === 'threshold' || band === 'replace'));
  if (w.status === 'published' && atLine) {
    return {
      heading: 'May already be at the replacement threshold - no date can be given yet',
      atLine: true,
      caption: 'The measured wear trend puts this battery at or near the resistance at which a starter battery is normally condemned.'
        + (isUncheckedSegment(w.segment) ? ' Firmware 0.43.0 changed how starts are captured and nothing has checked these starts against earlier ones.' : ''),
      // E10: this claim takes no months through eolMethods, so the capture segment's cap is applied here.
      tier: isUncheckedSegment(w.segment) ? 'rough' : null,
    };
  }
  if (w.status === 'published') {
    const q = eolMethods({ wear: w })[0].qualified;
    if (q && q.tier !== 'withheld' && w.monthsLo != null && w.monthsHi != null && w.monthsMid != null) {
      const a = Math.floor(w.monthsLo);
      const b = Math.max(Math.ceil(w.monthsHi), a + 1);
      return {
        heading: `Between ${a} and ${b} months (central ${Math.round(w.monthsMid)})`,
        caption: 'A projection of the measured trend, not a failure date: the slope of this battery\'s overnight-start resistance, extrapolated to where health reads at the replace line.',
        tier: q.tier,
      };
    }
    return { heading: 'No service-life projection yet', caption: `The trend's range is too wide to give months: ${q?.reason || 'withheld'}.`, tier: 'withheld' };
  }
  const left = Math.max(0, Math.ceil(WEAR_MIN_SPAN_DAYS - (finite(w.spanDays) ? w.spanDays : 0)));
  return {
    heading: 'No service-life projection yet',
    caption: `${w.reason}${left > 0 ? ` ${left} more day${left === 1 ? '' : 's'} before ${WEAR_MIN_SPAN_DAYS} days of data.` : ''}`,
    tier: null,
  };
}

/* ------------------------------------------------------------------ *
 * SOH-3 Phase A: the board's internal-resistance jump check
 * ------------------------------------------------------------------ */

export type RinJumpState = 'rise' | 'none-reported' | 'not-evaluated';

/** From this version est::sohGate stops refusing SAMPLES_LOST (firmware PR #48, OPEN_WORK E13). */
const GATE_ADMITS_LOST_FIRMWARE = '0.44.0';

/**
 * What the rin_jump card says. 'rise': the board latched RIN_JUMP. "No sharp
 * rise reported" ONLY when the live frame carries TFlag.SOH_VALID (the board's
 * own health gate has admitted a start since it restarted); otherwise "Not
 * evaluated", naming the SAMPLES_LOST run when every start since one carries
 * it. Older firmware (before 0.31.0) and a vehicle with no crank: no card.
 */
export function rinJumpCard(a: {
  firmware: string | null | undefined;
  rawFlags: number | null | undefined;
  /** The live telemetry flags when this vehicle's board is connected, else null (not known here). */
  liveFlags: number | null;
  /** Newest first: every crank on this battery the screen holds (the history list, not the newest 40). */
  cranks: readonly Pick<CrankEvent, 'seq' | 'flags'>[];
  /**
   * The caller holds only the newest part of this battery's cranks (the history list has not loaded, so
   * only the newest CRANK_LIST_N). A SAMPLES_LOST run that reaches the end of a partial list may go back
   * further, so the oldest crank held is never named as where it began (B4.1 review round 4: on 733a the
   * newest 40 named #56, the run begins at #14).
   */
  partial?: boolean;
}): { state: RinJumpState; text: string } | null {
  if (!a.cranks.length) return null;
  if (a.rawFlags != null && a.rawFlags !== 0 && (a.rawFlags & RawFlag.RIN_JUMP) !== 0) {
    return { state: 'rise', text: '' };
  }
  if (!rawStateMeaning(a.firmware).rinJump) return null;
  if (a.liveFlags != null && (a.liveFlags & TFlag.SOH_VALID) !== 0) {
    return { state: 'none-reported', text: 'No sharp rise reported: the board\'s own health gate admitted a start since it restarted, and the start did not read more than 20% above this battery\'s baseline.' };
  }
  if (a.liveFlags == null) {
    return { state: 'not-evaluated', text: 'A clear result is read only while the monitor is connected.' };
  }
  // ⚠️ THE FLAG IS THE REASON ONLY UP TO 0.43. From 0.44.0 the board's gate admits a SAMPLES_LOST start (E13), so on a
  // board just updated, with no start since, naming the run would blame the flag for a check that has simply not run yet.
  if (firmwareAtLeast(a.firmware, GATE_ADMITS_LOST_FIRMWARE) === true) {
    return { state: 'not-evaluated', text: 'Not evaluated yet: the board checks at its next start.' };
  }
  let run = 0;
  while (run < a.cranks.length && (a.cranks[run].flags & CFlag.SAMPLES_LOST) !== 0) run++;
  const lost = run === 0 ? ''
    : a.partial && run === a.cranks.length
      ? ` (every one of the newest ${run} start${run === 1 ? '' : 's'} held here carries SAMPLES_LOST)`
      : ` (every start since ${crankLabel(a.cranks[run - 1])} carries SAMPLES_LOST)`;
  return { state: 'not-evaluated', text: `Not evaluated: the board's own health gate has not admitted a start since it restarted${lost}.` };
}

/* ------------------------------------------------------------------ *
 * OCV-6 / SOC-6: when the board's count was re-anchored
 * ------------------------------------------------------------------ */

/** Phone clock against board clock when the anchor byte's window is checked (CLOCK_SHIFTED was +261 s on 733a). */
export const REANCHOR_CLOCK_SLACK_S = 600;

export interface ReanchorRead {
  read_at: number;
  last_ocv_epoch: number | null;
  anchor_byte?: number | null;
  flags?: number | null;
  firmware?: string | null;
}

/**
 * The epochs at which the board's count was re-anchored, for the history
 * chart's drift band (history.socHistory reanchorsS): the band grows from the
 * last re-anchor, so a re-anchor claimed that did not happen NARROWS it.
 *  - A published reading whose read carried OCV_UNANCHORED is never one.
 *  - A reading read only by firmware without the anchor byte (before 0.34.0)
 *    is one, as today: that firmware re-anchors on every published reading
 *    (main.cpp setSoc on an OCV-method change). Once the board has reported
 *    0.34.0+, a reading before that first report counts this way only when a
 *    read shows firmware KNOWN to predate the byte held it or ran after it.
 *  - A reading read by 0.34.0+ firmware is one only when the decoded anchor
 *    byte says the count is anchored on it: OCV_UNANCHORED reported clear, or
 *    (the bit unknown) the anchor's age bound reaches back to this reading and
 *    no other published reading, so the anchor can only be this one. An
 *    anchor whose time cannot be placed is left out: the band then grows
 *    from the earlier re-anchor, which is wider, never narrower.
 *  - A reading published after the board first reported 0.34.0+ firmware
 *    and never read with the anchor byte is left out too (the same wider
 *    direction): that firmware re-anchors only when the byte says so.
 *
 * ⚠️ A CLEAR OCV_UNANCHORED IS TRUSTED ONLY BECAUSE NO REBOOT CAN CARRY THE
 * READING WITHOUT THE BIT (B4.1 review round 2). Firmware 0.34.0 holds the bit
 * in RAM only, so it reads clear after a reboot - but 0.34.0 does not restore
 * lastOcv* either (Live.h lastOcvEpoch starts at 0 on boot), so a read after a
 * reboot carries last_ocv_epoch 0 and matches no reading here. B5.2 restores
 * lastOcv* and, by plan C9, sets the bit on that restore, so a restored
 * reading reads UNANCHORED and is left out (wider). A firmware that restored
 * lastOcv* without the bit would break this; the pin is in vehicleView.test.ts.
 */
export function reanchorEpochs(readings: readonly { epoch_s: number }[], reads: readonly ReanchorRead[]): number[] {
  const epochs = [...new Set(readings.map((r) => r.epoch_s).filter((e) => finite(e) && e > 0))].sort((a, b) => a - b);
  // When this board first reported firmware that sends the anchor byte (0.34.0+). A reading published after
  // that was made by firmware that re-anchors only when the byte says so, so with no read confirming it, it
  // is left out (the wider band; B4.1 review). Before it, today's rule: every reading re-anchored.
  const byteEraFromS = reads.reduce<number | null>((m, r) => (finite(r.read_at) && rawStateMeaning(r.firmware).anchorByte
    ? (m == null ? r.read_at : Math.min(m, r.read_at)) : m), null);
  // ⚠️ THE ERA BEGAN BEFORE THE PHONE SAW IT (B4.1 review round 2). 0.34.0 may have published a reading,
  // then rebooted (the bit is RAM-only, lastOcv* is not restored), before the first 0.34 read. So before
  // the era only a reading known to be older firmware's counts by today's rule: one read by a firmware
  // KNOWN to predate the byte, or published no later than the last such read. A reading between that read
  // and the first 0.34 one may be either firmware's, and is left out (the wider band).
  const isOld = (r: ReanchorRead) => rawStateMeaning(r.firmware).known && !rawStateMeaning(r.firmware).anchorByte;
  const oldUntilS = byteEraFromS == null ? null : reads.reduce<number | null>((m, r) => (finite(r.read_at)
    && r.read_at < byteEraFromS && isOld(r) ? (m == null ? r.read_at : Math.max(m, r.read_at)) : m), null);
  const out: number[] = [];
  for (const e of epochs) {
    const rs = reads.filter((r) => r.last_ocv_epoch === e);
    if (rs.some((r) => finite(r.flags) && (r.flags & RawFlag.OCV_UNANCHORED) !== 0)) continue;
    const byteReads = rs.filter((r) => finite(r.anchor_byte) && rawStateMeaning(r.firmware).anchorByte);
    if (!byteReads.length) {
      if (byteEraFromS == null || rs.some(isOld) || (oldUntilS != null && e <= oldUntilS)) out.push(e);
      continue;
    }
    const confirmed = byteReads.some((r) => {
      const f = accuracyRawFields(r.anchor_byte as number, finite(r.flags) ? r.flags : 0, r.firmware);
      if (!f.anchored) return false;
      if (finite(r.flags) && f.ocvUnanchored === false) return true;
      if (!finite(f.anchorAgeMaxS)) return false;
      const from = r.read_at - f.anchorAgeMaxS - REANCHOR_CLOCK_SLACK_S;
      if (!(e >= from && e <= r.read_at + REANCHOR_CLOCK_SLACK_S)) return false;
      return !epochs.some((x) => x !== e && x >= from && x < e);
    });
    if (confirmed) out.push(e);
  }
  return out;
}

/**
 * The count's re-anchors as the vehicle screen hands them to history.socHistory
 * (`countAnchors`; the B4.2 hand-off, integration round): history.socAnchorsFrom's
 * anchors, which carry the reading each one was anchored on (so the band can
 * start from that reading), held to B4.1's stricter rules as well.
 *
 * An anchor is kept as a BANDING anchor only when both agree. Otherwise it is
 * kept as a BREAK (volts, temperature and verdict cleared, so socHistory
 * bands nothing from it until the next re-anchor):
 *  - its reading is one reanchorEpochs does not count (an ambiguous reading
 *    across the 0.34.0 era boundary, or one published after the board first
 *    reported 0.34.0+ and never confirmed by an anchor byte);
 *  - any part of the rest behind it (the anchor back to anchor - parkedS) lies
 *    under a live annotation that excludes resting voltage ('ocv': boot burst,
 *    interleaved streams, unreliable clock, bench) - the B4.8 hand-off, taken
 *    in the band-breaking direction.
 *
 * A break is never dropped: dropping it would band the hours after it from the
 * EARLIER anchor across a re-anchor that may have happened, which is not wider
 * in general (a 65-minute anchor's band can be wider than a 12-hour one's).
 * It is labelled `source: 'byte'` with no reading because that is exactly the
 * form socHistory reads as "not a re-anchor this phone knows of" (so it does
 * not shorten the caption's longest unanchored stretch either).
 *
 * Only ever removes a band, never adds or narrows one.
 */
export function historyCountAnchors(
  anchors: readonly SocAnchor[], confirmedEpochs: readonly number[],
  o: {
    annotations?: readonly DqAnnotation[]; deviceId?: string | null;
    /**
     * B5.4 (Appendix C.2 item 3): the log's rest clock at an epoch (restClockFromLog), so the 'ocv' check spans the
     * LONGER of the board's rested_s and the log's rest - as the resting card and the export do
     * (restOcvExclusion). Absent or null at an epoch: the board's rested_s alone.
     */
    restClockS?: ((epochS: number) => number | null) | null;
  } = {},
): SocAnchor[] {
  const confirmed = new Set(confirmedEpochs);
  const anns = o.annotations ?? [];
  return anchors.map((a) => {
    if (!finite(a.volts)) return a;
    // ⚠️ THE LONGER SPAN (B5.4, a tightening): with the board's rested_s alone, a window that covered the rest
    // but not its last 65 minutes (733a's 2026-09-29T11:33:08Z reading) left the anchor banding here while the
    // card and the export withheld it.
    let clock: number | null = null;
    try { clock = o.restClockS ? o.restClockS(a.epochS) : null; } catch { clock = null; }
    const back = Math.max(finite(a.parkedS) && a.parkedS > 0 ? a.parkedS : 0, finite(clock) && clock > 0 ? clock : 0);
    const ocvExcluded = !!o.deviceId && anns.length > 0
      && coveringAnnotations(anns, o.deviceId, a.epochS - back, a.epochS, 'ocv').length > 0;
    if (confirmed.has(a.epochS) && !ocvExcluded) return a;
    return { ...a, volts: null, tempC: null, tempValid: null, source: 'byte' as const };
  });
}

/**
 * The log's rest clock at an epoch (B5.4): seconds since the newest row at or above `chargingV` (the engine
 * running) before it, or - with no such row in the log before it - since the log's first row (the rest screen's
 * "the log on this phone began"). null for an epoch before the log starts. Rows in any order.
 */
export function restClockFromLog(rows: readonly { epoch_s: number; volts: number }[], chargingV: number): (epochS: number) => number | null {
  const all = rows.filter((r) => finite(r.epoch_s)).map((r) => r.epoch_s).sort((x, y) => x - y);
  const engine = rows.filter((r) => finite(r.epoch_s) && finite(r.volts) && r.volts >= chargingV).map((r) => r.epoch_s).sort((x, y) => x - y);
  const first = all.length ? all[0] : null;
  return (epochS: number) => {
    if (!finite(epochS) || first == null || epochS < first) return null;
    // The newest engine row strictly before epochS (binary search).
    let lo = 0, hi = engine.length - 1, at = -1;
    while (lo <= hi) {
      const mid = (lo + hi) >> 1;
      if (engine[mid] < epochS) { at = mid; lo = mid + 1; } else hi = mid - 1;
    }
    return epochS - (at >= 0 ? engine[at] : first);
  };
}

/** The resting card's log window: a day (B5.4, D4). */
export const REST_LOG_WINDOW_S = 86400;
/**
 * How far back the resting card looks for the drive before a rest longer than its window (loadRestInputs).
 *
 * ⚠️ E46: 14 DAYS ON PURPOSE, NO LONGER "THE RAW RETENTION" (which is SAMPLE_RETENTION_S, 30 days, since E46). Tied to
 * the retention, a drive 20 days back across a silent log made the card count a 480-hour rest with the stop "seen",
 * where it says the stop was not seen (screens.smoke B4.1 pins that), and rowsBackToLastDrive does not split a rest at
 * a log gap. So the card's reach is unchanged here. Known consequence, for Chris to decide: for a rest of
 * 15-30 days the rests list, which reads the whole log, can build a longer rest than the card.
 */
export const REST_LOG_LOOKBACK_S = 14 * 86400;

/**
 * ⚠️ B5.4 (D4): THE RESTING CARD'S DAY ENDS AT THE NEWEST STORED SAMPLE, NOT AT THE WALL CLOCK. The window was
 * now - 24 h, so with the last sample 23 h old (a phone that has not synced since) it held the last hour of the
 * log: the card showed 12.607 V "1.1 h" and "this phone holds no quiet logged readings" while the rest detail and
 * the rests list - which read the whole log - showed 12.596 V at 17 h for the same rest. The day now ends at the
 * newest stored sample (never after now), so all three screens build that rest from the same rows.
 */
export function restLogWindowFromS(newestSampleS: number | null | undefined, nowS: number): number {
  const end = finite(newestSampleS) && newestSampleS < nowS ? newestSampleS : nowS;
  return end - REST_LOG_WINDOW_S;
}

/**
 * The rows to put before the resting card's window when no row in it is a drive (B5.4, D4): currentRest walks
 * back to the newest charging row to find where the rest began, so a rest longer than the window would start
 * at the window's edge. From `older` (the log before the window, ascending), the newest charging row and every
 * row after it; none when `window` already has a charging row or `older` has none (the rest then begins where
 * the log on this phone begins, as the rest screens say).
 */
export function rowsBackToLastDrive<R extends { epoch_s: number; volts: number }>(
  older: readonly R[], window: readonly R[], chargingV: number,
): R[] {
  if (window.some((r) => finite(r.volts) && r.volts >= chargingV)) return [];
  let i = older.length - 1;
  while (i >= 0 && !(finite(older[i].volts) && older[i].volts >= chargingV)) i--;
  return i >= 0 ? older.slice(i) : [];
}

/* ------------------------------------------------------------------ *
 * The voltage calibration, judged at each reading's own time
 * ------------------------------------------------------------------ */

/**
 * The earliest moment any voltage behind a rest's readings can have been
 * measured: the rest's start, its first logged row, each 65-minute reading's
 * own start (the board's t = 0, epoch_s - rested_s), each direct reading's
 * time less its quiet count, and the Best's time less its rest. A calibration
 * that took effect after this did not calibrate every input of the rest, so
 * it is not credited (B4.1 review round 2; the same rule as B3.2 round 2 and
 * B4.3 round 3: today's calibration does not calibrate an older reading).
 * Null when any of those times is not finite, which credits nothing.
 */
export function restInputsFromS(r: Pick<Rest, 'startS' | 'rows' | 'readings65' | 'direct' | 'best'>): number | null {
  const ts: number[] = [r.startS];
  if (r.rows.length) ts.push(r.rows[0].epoch_s);
  for (const x of r.readings65) ts.push(x.startS);
  for (const d of r.direct) ts.push(d.atS - (finite(d.quietS) ? Math.max(0, d.quietS) : 0));
  if (r.best) ts.push(r.best.atS - (finite(r.best.restedS) ? Math.max(0, r.best.restedS) : 0));
  return ts.every(finite) ? Math.min(...ts) : null;
}

/** Is this rest's voltage calibrated: the calibration took effect before every input of it (voltsCalibratedAt). */
export function restVoltsCalibrated(
  cal: ChargeCal | null | undefined, r: Parameters<typeof restInputsFromS>[0] | null | undefined,
): boolean {
  return !!r && voltsCalibratedAt(cal, restInputsFromS(r));
}

/**
 * The rests as the screen shows them: each rest qualified as calibrated only
 * when the calibration predates every input of THAT rest. `uncal` and `cal`
 * are the same buildRests call with voltsCalibrated false and true (the rest
 * structure does not depend on it); a rest whose pair does not line up keeps
 * the uncalibrated build, the wider side.
 */
export function restsCalibratedPerRest<R extends Rest>(uncal: R[], cal: R[] | null, credit: ChargeCal | null | undefined): R[] {
  if (!cal || cal.length !== uncal.length) return uncal;
  return uncal.map((r, i) => (cal[i].id === r.id && restVoltsCalibrated(credit, r) ? cal[i] : r));
}

/* ------------------------------------------------------------------ *
 * OCV-1: the resting-voltage card
 * ------------------------------------------------------------------ */

/**
 * The OCV-1 phases, on the qualifier's own bounds (one constant per quantity,
 * B4.1 review): settling below OCV_ROUGH_FROM_S (65 min, the end of the CDR's
 * third window - readingCaps' 'settling-under-65min'), BU-903's 4-hour minimum
 * (chemistry SETTLED_REST_S), and 12 h (OCV_GOOD_FROM_S, readingCaps'
 * 'rest-under-12h'). A change to any of them moves the card with the caps.
 */
const REST_SETTLING_S = OCV_ROUGH_FROM_S;
const FOUR_H_S = SETTLED_REST_S;
const TWELVE_H_S = OCV_GOOD_FROM_S;

export type RestPhase = 'settling' | 'early' | 'mid' | 'settled' | 'unknown';

export interface RestCardView {
  phase: RestPhase;
  /** What the headline is, for the line under the numbers. */
  headline: string;
  /** "12.70 V, 4.2 h after engine stop (Estimated)". */
  voltsLine: string;
  /** The percentage view: '—' with the reason when withheld or not allowed in this phase. */
  pct: { text: string; range: string | null; tier: Tier; reason: string };
}

const hoursText = (s: number) => `${(s / 3600).toFixed(1)} h`;

/**
 * What the resting-voltage card shows for one reading, by the time since the
 * engine stopped at that reading (plan B4.1 table, OCV-1):
 *  - 0-65 min: "Terminal now (10-min average) - settling", no percentage;
 *  - 65 min-4 h: the board's 65-minute reading if accepted, else the 10-minute
 *    average; Rough at best; a percentage only if not withheld;
 *  - 4-12 h: the newest direct reading, its volts tier and "N h after engine
 *    stop"; the percentage withheld while over the Rough bar;
 *  - 12 h or more: the volts, and the percentage only through
 *    socFromVoltsBand (socQ).
 * The 6-hour projection never headlines (it is not an input here).
 */
export function restCard(a: {
  kind: 'direct' | 'prediction' | 'settling';
  volts: number;
  /** Seconds since the engine stopped at the reading (the rest clock), or null. */
  clockS: number | null;
  /** The rest is still being recorded (the reading is "now"). */
  ongoing: boolean;
  /** The engine stop was seen in the log (false: times count from the first logged row). */
  stopObserved: boolean;
  /**
   * Where the clock was counted from: the log's rows ('log', the stop or - when not seen - the first logged
   * row) or the board's own rest count ('board', a lower bound). Default 'log'.
   */
  clockFrom?: 'log' | 'board';
  voltsQ: Qualified | null | undefined;
  socQ: Qualified | null | undefined;
}): RestCardView {
  const c = a.clockS;
  const phase: RestPhase = c == null
    ? (a.kind === 'settling' ? 'settling' : a.kind === 'prediction' ? 'early' : 'unknown')
    : c < REST_SETTLING_S ? 'settling' : c < FOUR_H_S ? 'early' : c < TWELVE_H_S ? 'mid' : 'settled';
  const since = c == null ? 'time since the engine stopped not known'
    : `${hoursText(c)} after ${a.clockFrom === 'board' ? 'the board\'s own rest count began (at least)' : a.stopObserved ? 'engine stop' : 'the log on this phone began'}`;
  // 65 min-4 h is "Rough at best" for the whole row (plan B4.1 table), the volts as well as the percentage:
  // voltsQ is the terminal-voltage-as-read qualifier (gain and EMA-lag terms, no settling term), so its own
  // tier would rate an unsettled reading better than the row allows. lowerTier only ever lowers.
  // A board reading (65-minute prediction or 12-hour direct) whose clock here is under 65 min cannot be placed
  // on its rest (the board's clock behind the log, or a hole in the log opened the rest): Rough at best too.
  const misplaced = phase === 'settling' && a.kind !== 'settling';
  const voltsTier = a.voltsQ && a.voltsQ.tier !== 'withheld'
    ? (phase === 'early' || misplaced ? lowerTier(a.voltsQ.tier, 'rough') : a.voltsQ.tier) : null;
  const vTier = voltsTier ? ` (${TIER_WORD[voltsTier]})` : '';
  const voltsLine = `${a.volts.toFixed(2)} V, ${since}${vTier}`;
  const none = (reason: string): RestCardView['pct'] => ({ text: '—', range: null, tier: 'withheld', reason });
  if (phase === 'settling') {
    // B4.1 review round 4: headlined by what the reading IS. A board 65-minute (or 12-hour) reading whose clock
    // here is under 65 min is not a terminal 10-minute average (7402 has board 65-minute readings 1.4 and 19 min
    // after the logged rest start); it is named, and its percentage withheld because the rest behind it cannot
    // be placed.
    if (misplaced) {
      const what = a.kind === 'prediction' ? 'The board\'s 65-minute reading' : 'The board\'s resting reading';
      return {
        phase,
        headline: `${what} - the clock here shows under 65 min of rest`,
        voltsLine,
        pct: none('the rest behind it cannot be placed (under 65 min on the clock here)'),
      };
    }
    return {
      phase,
      headline: a.ongoing ? 'Terminal now (10-min average) - settling' : 'Terminal (10-min average) - settling',
      voltsLine,
      pct: none('still settling: a battery reads high for hours after a drive'),
    };
  }
  const s = a.socQ;
  let pct: RestCardView['pct'] | null = !s || s.tier === 'withheld' || s.value == null ? none(s?.reason || 'not computed') : null;
  if (!pct && s) {
    // 65 min-4 h: Rough at best, whatever the band says (only ever lowered).
    const q: Qualified = phase === 'early' && TIER_ORDER.indexOf(s.tier) < TIER_ORDER.indexOf('rough')
      ? { ...s, tier: lowerTier(s.tier, 'rough'), reason: s.reason || 'under 4 h after the engine stopped' } : s;
    pct = { text: displayText(q), range: displayRange(q), tier: q.tier, reason: q.reason };
  }
  const headline = phase === 'early'
    ? (a.kind === 'prediction' ? 'The board\'s 65-minute reading (Rough at best)' : 'The 10-minute average (Rough at best)')
    : phase === 'mid' ? 'The newest reading off the rested battery'
      : phase === 'settled' ? 'Rested 12 h or more' : 'A reading off the battery';
  return { phase, headline, voltsLine, pct: pct! };
}

/**
 * Why the resting card's percentage is withheld by a data-quality window, or null (B4.5's hand-off: the export
 * withholds implied_soc_pct under any live annotation excluding 'ocv' over the REST behind the reading, and
 * the screens must do the same). The span is the longer of the board's rested_s and the rest clock here,
 * ending at the reading, so a window that covered the rest but not the instant still withholds it. Only
 * ever withholds; an unknown device or no annotations withhold nothing here (the qualifier still applies).
 */
export function restOcvExclusion(
  anns: readonly DqAnnotation[], deviceId: string | null | undefined, atS: number,
  restedS: number | null | undefined, clockS: number | null | undefined,
): string | null {
  if (!deviceId || !finite(atS)) return null;
  const back = Math.max(finite(restedS) ? restedS : 0, finite(clockS) ? clockS : 0);
  const hits = coveringAnnotations(anns, deviceId, atS - back, atS, 'ocv');
  if (!hits.length) return null;
  // B5.4: in plain words (history.dqWindowWords), never the raw kind names.
  const kinds = [...new Set(hits.map((h) => h.kind))].filter(isDqKind);
  // Review round 2 (note): never an empty "()". coveringAnnotations drops kinds this build does not know today
  // (dataQuality.live), so this is defensive: if one ever arrives, it is named as unrecognised, not left blank.
  return `inside a data-quality window that excludes resting voltage (${kinds.length ? dqWindowWords(kinds) : 'an unrecognised window'})`;
}

/**
 * ⚠️ B5.5 (NEW-1, the Simulator check, attempt 3): ONE EXCLUSION RULE FOR EVERY CONSUMER OF A REST'S CHARGE. The
 * Falcon's vehicle screen withheld its 23-day-old rest on the resting card ("inside a data-quality window that
 * excludes resting voltage (clock unreliable, ...)") while the charge gauge and the SoC methods panel printed
 * "≈35 % Rough" from that same reading: only the card applied restOcvExclusion. This is the card's rule (the
 * 'ocv' purpose over the rest behind the reading) plus the 'charge' purpose over the same span, for any figure
 * that turns the rest into a state of charge (chargeFigure's last-rest tier, the SoC panel's rested row, the home
 * card, the rest screens). A window excluding 'ocv' is named first, in the card's own words, so the surfaces say
 * the same thing. Only ever withholds; an unknown device or no annotations withhold nothing here.
 */
export function restChargeExclusion(
  anns: readonly DqAnnotation[], deviceId: string | null | undefined, atS: number,
  restedS: number | null | undefined, clockS: number | null | undefined,
): string | null {
  const ocv = restOcvExclusion(anns, deviceId, atS, restedS, clockS);
  if (ocv) return ocv;
  if (!deviceId || !finite(atS)) return null;
  const back = Math.max(finite(restedS) ? restedS : 0, finite(clockS) ? clockS : 0);
  const hits = coveringAnnotations(anns, deviceId, atS - back, atS, 'charge');
  if (!hits.length) return null;
  const kinds = [...new Set(hits.map((h) => h.kind))].filter(isDqKind);
  return `inside a data-quality window that excludes state of charge (${kinds.length ? dqWindowWords(kinds) : 'an unrecognised window'})`;
}

/**
 * ⚠️ B5.5 (review round 6): A COUNT SEEDED FROM AN EXCLUDED REST IS A NUMBER FROM THAT REST. The phone's count
 * seeds from a reading rested 12 h ('seed12h': anchorEpochS, anchorParkedS = the rest behind it), and the gauge
 * shows it at tier 2 - so a count anchored on a rest restChargeExclusion withholds would put that rest's charge
 * back on the gauge. The same rule, on the count's own anchor; null for any other count (a 'rested12h' anchor is
 * the phone's own watched quiet, whose excluded samples the count already skips). Only ever withholds.
 */
export function countSeedExclusion(
  anns: readonly DqAnnotation[], deviceId: string | null | undefined,
  count: { anchored: boolean; anchorKind: string | null; anchorEpochS: number | null; anchorParkedS: number | null } | null | undefined,
): string | null {
  if (!count || !count.anchored || count.anchorKind !== 'seed12h' || count.anchorEpochS == null) return null;
  return restChargeExclusion(anns, deviceId, count.anchorEpochS, count.anchorParkedS, null);
}

/* ------------------------------------------------------------------ *
 * TEM-5: the live card, and where a closed park lies
 *
 * ⚠️ E52 (OPEN_WORK.md, Chris 2026-12-05): THE PARKED-DRAW CARD IS GONE (parkedCard, parkedAhNote, ParkedCardView):
 * the parked current cannot be measured - the current channel's zero offset is as large as a parked car's draw.
 * closedParkSpan below has no caller since then; it is kept, pure and tested (uiFixesB54), for the day a board has a
 * cable-off zero and an offset-vs-temperature calibration and parasitic.ts parkedDraw is shown again.
 * ------------------------------------------------------------------ */

/** A board RawState read's park fields (db EstimatorStateRow). */
export interface ParkRead {
  read_at: number;
  park_open: number | null;
  park_seconds: number | null;
  park_as: number | null;
}

/** Board and phone clocks, and the read cadence, are allowed this much slack when a closed park is placed. */
export const CLOSED_PARK_SLACK_S = 120;

/**
 * ⚠️ B5.4 (D7): WHERE A CLOSED PARK LIES, WHEN THE READS PROVE IT. The parked-draw card judged a closed park as
 * unplaced ("when this park happened is not known") while it printed "Parked 17.5 h": the open-park span came
 * from the newest read alone, and a closed read does not say when its park ended. It can be placed from the
 * newest earlier read that saw the SAME park open: that read dates the park's start (read_at - park_seconds, on
 * the log's clock as the open park's is), and the closed read gives its length. Only when every check holds -
 * the open read is the newest one with an open park before the closed read; no closed read between them
 * reports a different park; the park only grew (seconds and |amp-seconds|); it ends between the open read and
 * the closed read; the log reaches the whole span (review round 1); and no logged row inside it shows the engine
 * running. Failing that, the log places it
 * (closedParkFromLog). Otherwise null, and parkedDraw keeps the unplaced (refusing) side.
 */
export function closedParkSpan(
  est: ParkRead | null | undefined, reads: readonly ParkRead[],
  log?: readonly { epoch_s: number; volts?: number | null }[] | null, chargingV?: number,
): { fromS: number; toS: number } | null {
  if (!est || est.park_open !== 0 || !finite(est.park_seconds) || !(est.park_seconds > 0) || !finite(est.read_at)) return null;
  return closedParkFromReads(est, reads, log, chargingV) ?? closedParkFromLog(est, log, chargingV);
}

function closedParkFromReads(
  est: ParkRead, reads: readonly ParkRead[],
  log?: readonly { epoch_s: number; volts?: number | null }[] | null, chargingV?: number,
): { fromS: number; toS: number } | null {
  if (!finite(est.park_seconds)) return null;
  const earlier = reads.filter((r) => finite(r.read_at) && r.read_at < est.read_at).sort((a, b) => b.read_at - a.read_at);
  const oi = earlier.findIndex((r) => r.park_open === 1 && finite(r.park_seconds) && r.park_seconds > 0);
  if (oi < 0) return null;
  const o = earlier[oi];
  // Every closed read between the open read and this one must report this park (its length), not another.
  if (earlier.slice(0, oi).some((r) => r.park_open !== 0 || !finite(r.park_seconds)
    || Math.abs(r.park_seconds - (est.park_seconds as number)) > CLOSED_PARK_SLACK_S)) return null;
  if ((o.park_seconds as number) > est.park_seconds + CLOSED_PARK_SLACK_S) return null;
  if (finite(o.park_as) && finite(est.park_as) && Math.abs(est.park_as) + 1 < Math.abs(o.park_as)) return null;
  const fromS = o.read_at - (o.park_seconds as number);
  const toS = fromS + est.park_seconds;
  if (toS < o.read_at - CLOSED_PARK_SLACK_S || toS > est.read_at + CLOSED_PARK_SLACK_S) return null;
  // ⚠️ THE LOG MUST REACH THE WHOLE SPAN (B5.4 review round 1). "No engine row inside it" passed vacuously when
  // the loaded log began after the park did (2 of 733a's read-placed parks), so a span the log never saw was
  // accepted. As closedParkFromLog requires: the log present and reaching from the park's start to its end
  // (within CLOSED_PARK_LOG_TOLERANCE_S or 2 %); otherwise null, the refusing side.
  if (!log || chargingV == null) return null;
  let first = Infinity, last = -Infinity;
  for (const r of log) if (finite(r.epoch_s)) { if (r.epoch_s < first) first = r.epoch_s; if (r.epoch_s > last) last = r.epoch_s; }
  const tol = Math.max(CLOSED_PARK_LOG_TOLERANCE_S, 0.02 * est.park_seconds);
  if (!(first <= fromS + tol) || !(last >= toS - tol)) return null;
  if (log.some((r) => finite(r.epoch_s) && finite(r.volts) && r.volts >= chargingV
    && r.epoch_s > fromS + CLOSED_PARK_SLACK_S && r.epoch_s < toS - CLOSED_PARK_SLACK_S)) return null;
  return { fromS, toS };
}

/** How far the log's quiet stretch may differ from the board's park length and still be the same park. */
export const CLOSED_PARK_LOG_TOLERANCE_S = 600;

/**
 * A closed park placed by the log (B5.4, D7), when no read saw it open: a read with the park closed is taken
 * while the engine runs or just after (a new park would be open otherwise), so the park ended at the start of
 * the newest engine run in the log before the read. The span is [that start - park_seconds, that start], and it
 * holds only when the log shows the quiet stretch: no engine row inside it, the log reaching back to its start,
 * and - when the drive before it is in the log - that drive ending within CLOSED_PARK_LOG_TOLERANCE_S (or 2 %)
 * of where the board's length puts the park's start; and the run reaching the read (review round 2: no quiet
 * row logged between the run's end and the read, the run ending within CLOSED_PARK_LOG_TOLERANCE_S of it).
 * Otherwise null.
 */
function closedParkFromLog(
  est: ParkRead, log: readonly { epoch_s: number; volts?: number | null }[] | null | undefined, chargingV: number | undefined,
): { fromS: number; toS: number } | null {
  if (!log || chargingV == null || !finite(est.park_seconds) || !finite(est.read_at)) return null;
  const L = est.park_seconds;
  const rows = log.filter((r) => finite(r.epoch_s)).slice().sort((a, b) => a.epoch_s - b.epoch_s);
  const engine = rows.filter((r) => finite(r.volts) && (r.volts as number) >= chargingV && r.epoch_s <= est.read_at + CLOSED_PARK_SLACK_S);
  if (!engine.length) return null;
  // ⚠️ THE NEWEST RUN IN THE LOG MUST BE THE RUN THE READ WAS TAKEN IN (B5.4 review round 2). The firmware closes
  // the park when the engine starts and opens a new one as soon as it stops (main.cpp: endPark on Cranking /
  // Charging, startPark on Resting / ParkedActive), so a closed read is taken during a run. A read synced before
  // the current drive's first charging row was logged would otherwise take the PREVIOUS drive as the run and
  // place the park on the quiet stretch before it whenever the two lengths match - and parkedDraw would check
  // the wrong span against GROUND_TEST and the frozen-temperature rows. Refused (null) when
  //  - the log holds a row after the run's last engine row, more than CLOSED_PARK_SLACK_S after it and not after
  //    the read: a logged quiet stretch after the run, so a park was open again before the read; or
  //  - the run ended more than CLOSED_PARK_LOG_TOLERANCE_S before the read: the log does not reach the run the
  //    read was taken in.
  // On 733a's 314 closed reads the run's end is at most 240 s before the read and no row lies between, so no
  // placement changes (in-sample regression pin, uiFixesB54.test.ts).
  const lastEngine = engine[engine.length - 1].epoch_s;
  if (est.read_at - lastEngine > CLOSED_PARK_LOG_TOLERANCE_S) return null;
  if (rows.some((r) => r.epoch_s > lastEngine + CLOSED_PARK_SLACK_S && r.epoch_s <= est.read_at)) return null;
  // The start of the newest engine run before the read: walk back while engine rows are contiguous.
  let k = engine.length - 1;
  while (k > 0 && engine[k].epoch_s - engine[k - 1].epoch_s <= CLOSED_PARK_SLACK_S) k--;
  const end = engine[k].epoch_s;
  const fromS = end - L;
  const tol = Math.max(CLOSED_PARK_LOG_TOLERANCE_S, 0.02 * L);
  if (!rows.length || rows[0].epoch_s > fromS + tol) return null;
  if (engine.some((r) => r.epoch_s > fromS + tol && r.epoch_s < end)) return null;
  const prev = k > 0 ? engine[k - 1] : null;
  if (prev && Math.abs((end - prev.epoch_s) - L) > tol) return null;
  return { fromS, toS: end };
}

/**
 * The live card's current line: "instant reading, 97 mA (not a verdict)",
 * with the offset band at the gated board temperature. Never a colour, never
 * "drawing with everything off": an instant reading is not a parked-draw
 * verdict, and since E52 no parked draw is shown at all.
 */
export function liveCurrentText(amps: number | null, bandA: number | null): string | null {
  if (amps == null || !Number.isFinite(amps)) return null;
  const band = bandA != null && Number.isFinite(bandA) ? ` ± ${fmtMilliamps(bandA)}` : '';
  const dir = amps > 0 ? 'into the battery' : 'out of the battery';
  return `instant reading, ${fmtMilliamps(Math.abs(amps))}${band} ${dir} (not a verdict)`;
}

/**
 * Whether a live reading is the parked (idle) draw, which the live and WiFi cards do not show (E52, Chris 2026-12-05:
 * "The idle current draw should also be removed since we cannot measure that effectively"). Both of these must hold:
 * - the board says the engine is off (TFlag.AT_REST);
 * - the reading is under REST.currentThresholdA, the app's one definition of "no meaningful load" (rest detection and
 *   the charge figure's voltage tier use it too).
 *
 * ⚠️ AT_REST ALONE IS NOT ENOUGH. Since firmware W2-080 the flag means "engine off" (CarState Resting or ParkedActive),
 * not "engine off and drawing nothing" (BleWire.h), so a light left on is AT_REST too. That is a load, not the idle
 * draw, and is still shown with its ±, which says how far off it can be (at an unknown board temperature the band can
 * be wider than the load). A null reading is not a parked draw: the card says "no reading".
 */
export function isParkedQuietCurrent(flags: number, amps: number | null): boolean {
  if (amps == null || !Number.isFinite(amps)) return false;
  return (flags & TFlag.AT_REST) !== 0 && Math.abs(amps) < REST.currentThresholdA;
}

/** What the live and WiFi cards say in place of a parked draw (isParkedQuietCurrent). */
export function parkedCurrentText(): string {
  return 'Not shown while parked: the current sensor\'s zero offset is as large as a parked car\'s draw, so that draw '
    + `cannot be measured. A load of ${REST.currentThresholdA} A or more, such as a light left on, is shown with its ±.`;
}

/* ------------------------------------------------------------------ *
 * The OCV methods hint (B3.1 hand-off)
 * ------------------------------------------------------------------ */

/** Where the OCV methods' 12 hours are counted from: the engine stop when seen, else the log's first row (the rest screen's wording). */
export function ocvHorizonText(stopObserved: boolean): string {
  return stopObserved
    ? 'the engine stopped'
    : 'the log on this phone began (the engine stop was not seen, so every time here is counted from the first logged reading)';
}
