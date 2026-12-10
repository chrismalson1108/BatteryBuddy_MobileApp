/**
 * One qualifier for every figure the app publishes (B1.5, PRE-1; plan
 * section 3 row 1, section 4.5, decisions D1/D2, amendments C11/C31).
 *
 * A figure is a value, a range and a tier. The tier is the LOWER of
 *   - the bar tier on the larger half-width of the range, and
 *   - the ceiling of every cap that applies.
 * Withheld beats everything: a non-finite value, a withheld cap, or a range
 * wider than the Rough bar publishes no number, only the reason.
 *
 * ⚠️ THIS MODULE ONLY EVER LOWERS A TIER. qualify() never narrows a band a
 * caller supplied (every term it is given is combined), never raises a tier
 * above a cap, and never returns Confirmed with a cap or an unresolved term
 * present. A wrong number that looks right is the worst thing this project
 * can produce; this is the module that stops it looking right.
 *
 * Combination (D1, JCGM 100:2008 GUM section 5.1): terms in one correlated
 * group sum LINEARLY per side (a bound as-is, a sigma as 2 sigma, i.e. k = 2);
 * the groups (each ungrouped term is its own) combine by root-sum-square.
 * A quantity that fails its real-data or synthetic coverage bar is listed in
 * LINEAR_FALLBACK and falls back to a fully linear sum.
 */
import { Chemistry } from '../device/contract';
import { OCV_TABLE, OCV_TEMPCO_V_PER_C, isChemistry } from './chemistry';
import {
  EOL_RATIO, PROVENANCE, type ProvenanceId, type ValidatedBox,
} from './provenance';

/* ------------------------------------------------------------------ *
 * Types
 * ------------------------------------------------------------------ */

export type Tier = 'confirmed' | 'good' | 'estimated' | 'rough' | 'withheld';
export type Quantity =
  | 'charge_pct' | 'health_pct' | 'rest_volts' | 'eol_months' | 'cca' | 'r_mohm' | 'amps' | 'amp_hours';

/**
 * One uncertainty term. lo and hi are NON-NEGATIVE magnitudes in the units of
 * the quantity it is applied to: lo widens the band downward (the true value
 * may be lower than the figure), hi upward. A one-sided term has 0 on one side.
 * A negative magnitude is a producer bug; combine() takes its absolute value
 * so the side is never silently dropped.
 */
export interface Term {
  id: ProvenanceId;
  label: string;
  kind: 'bound' | 'sigma';
  lo: number;
  hi: number;
  /** Terms in one group are correlated and sum linearly. */
  group?: string;
  /**
   * Added to its side's combined half-width AFTER the root-sum-square, never inside it, so no other term can shrink
   * it. E52: the settling correction moves a figure's value down by the typical settling, and its high side carries
   * the band back up by exactly that. Inside the RSS it came back short, and the top edge fell below the uncorrected
   * one (review 2026-12-05). Ignores `group`.
   */
  addLinearly?: boolean;
  /** False while the term's magnitude is not yet established (it blocks Confirmed). */
  resolved: boolean;
}

export const CAPS = [
  'uncalibrated-volts', 'unresolved-term', 'rest-under-24h',
  'unzeroed-current', 'projection', 'no-skill-vs-baseline', 'rated-basis', 'unverified-shunt', 'rest-under-12h',
  'outside-validated-domain', 'temperature-invalid', 'single-observation', 'board-65-prediction', 'capacity-from-cca',
  'fault-in-window', 'settling-under-65min', 'no-rating', 'unwatched-time', 'few-starts', 'loaded-start',
  'learned-basis',
] as const;
export type Cap = typeof CAPS[number];

/** A set of terms and the caps that came with them. */
export interface Band { terms: Term[]; caps: Cap[] }

export interface Qualified {
  quantity: Quantity;
  /** null when withheld. */
  value: number | null;
  lo: number | null;
  hi: number | null;
  tier: Tier;
  caps: Cap[];
  terms: Term[];
  /**
   * Display only: the terms a single mapped term was built from (the volts
   * terms behind 'ocv-band'), in THEIR own units. Already inside `terms`;
   * never combined again. The sheet lists them and their remedies join
   * `unlocks`.
   */
  constituents?: Term[];
  /** Why it is withheld, or the dominant cap's reason; '' when there is none. */
  reason: string;
  /** "To improve" texts: the dominant terms' remedies (largest first), then every cap's. */
  unlocks: string[];
  /**
   * HEALTH ONLY (OPEN_WORK.md E12, Chris's call 2026-11-04: "Show the health.
   * I don't care."): the point estimate and range this figure already had
   * before `qualify()` withheld it for exceeding the Rough bar. Set on no
   * other quantity and no other withheld reason - a withheld `health_pct`
   * with no value, a withheld-ceiling cap, or a percentage out of range
   * genuinely has no number to carry here. `tier` stays `'withheld'`
   * regardless: this is a display-only escape hatch, not a looser tier.
   *
   * AND charge_pct, ONLY WHEN ITS PRODUCER ASKS (QualifyContext.showWide; OPEN_WORK E40, Chris 2026-11-11: "It
   * should always be showing the latest SOC"): chargeFigure's two resting-voltage tiers (socCharge.ts voltsFigureApplied).
   * The same rule, the same reason only; the counts and every other charge_pct figure never carry it.
   */
  wideRangeFigure?: { value: number; lo: number; hi: number } | null;
}

export interface QualifyContext {
  /** rest_volts: the chemistry whose OCV slope sets the bars (Flooded when absent). */
  chem?: Chemistry;
  /** rest_volts: the reading's temperature, to find the local slope at 25 °C. */
  tempC?: number | null;
  /**
   * Where the figure was computed (C11). When given, every term (and
   * constituent) whose provenance carries a validated box is checked, and the
   * cap `outside-validated-domain` is added if any lies outside it. Every
   * field is required (null = unknown = outside), so a caller cannot skip a
   * dimension by leaving it out.
   */
  domain?: DomainContext;
  /** Display only: see Qualified.constituents (e.g. socFromVoltsBand's). */
  constituents?: readonly Term[];
  /**
   * charge_pct only, display only (OPEN_WORK E40 under E12's rule): a figure withheld because its range is wider
   * than the Rough bar keeps that point and range on `wideRangeFigure`, as health_pct always does. The tier stays
   * 'withheld' and `value` null, so nothing that gates on them (alerts, the fleet order, exports) changes. Only
   * chargeFigure's resting-voltage tiers set it; ignored for every other quantity.
   */
  showWide?: boolean;
}

/* ------------------------------------------------------------------ *
 * Tiers, bars, ceilings (all pinned by the guard ratchet)
 * ------------------------------------------------------------------ */

/** Best first. */
export const TIER_ORDER: readonly Tier[] = ['confirmed', 'good', 'estimated', 'rough', 'withheld'];
const rank = (t: Tier) => TIER_ORDER.indexOf(t);
/** The lower (worse) of two tiers. */
export const lowerTier = (a: Tier, b: Tier): Tier => (rank(a) >= rank(b) ? a : b);

/**
 * Tier bars on the LARGER half-width, inclusive: Confirmed / Good / Estimated
 * / Rough. Above the last bar the figure is withheld.
 *  - points: charge_pct and health_pct, in percentage points; rest_volts in
 *    points of the local OCV slope (mV per point from OCV_TABLE at the value).
 *    3 points is about what the BCI table supports (8 mV per point on flooded
 *    against the 1 mV log LSB and 0.3 mV noise); 6 is twice that.
 *    ⚠️ 15 IS A DESIGN CHOICE (C31), not fitted to any battery: the
 *    sequence doubles from 3 to 6, then steps to 15 (a range 30 points wide
 *    contains at most two of the BCI table's 25-point segment boundaries) and
 *    to the widest band still worth a number (30). Under root-sum-square
 *    733a's rated-basis health half-width was -11.1/+12.6, just under this
 *    bar (Estimated). Since health_pct joined LINEAR_FALLBACK (B4.8, D1) it is
 *    -13.3/+15.8 (64.1 %, 50.8-79.9), so 733a's health is Rough at this bar.
 *  - relative: cca, r_mohm, amps, amp_hours, as a fraction of |value|; 1 % is
 *    the measured crank repeatability.
 *  - eol_months uses ratios instead (EOL_RATIO in provenance.ts).
 */
export const TIER_BARS = {
  points: [3, 6, 15, 30],
  relative: [0.01, 0.03, 0.10, 0.25],
} as const;

/** Per-tier confidence, the single mapping alert gates and seeds read. */
export const TIER_CONFIDENCE: Readonly<Record<Tier, number>> = {
  confirmed: 0.90, good: 0.75, estimated: 0.50, rough: 0.30, withheld: 0,
};

/** The best tier a figure carrying each cap may reach. */
export const CAP_CEILING: Readonly<Record<Cap, Tier>> = {
  'uncalibrated-volts': 'good',
  'unresolved-term': 'good',
  'rest-under-24h': 'good',
  'unzeroed-current': 'estimated',
  'projection': 'estimated',
  'no-skill-vs-baseline': 'estimated',
  'rated-basis': 'estimated',
  'unverified-shunt': 'estimated',
  'rest-under-12h': 'estimated',
  'outside-validated-domain': 'rough',
  'temperature-invalid': 'rough',
  'single-observation': 'rough',
  'board-65-prediction': 'rough',
  'capacity-from-cca': 'rough',
  'fault-in-window': 'withheld',
  'settling-under-65min': 'withheld',
  'no-rating': 'withheld',
  // B5.3: time nobody watched carries exactly temperature-invalid's ceiling (and the same band); only its words differ.
  'unwatched-time': 'rough',
  // B5.3: a health figure from 1-2 starts after 8 h of rest - no rank interval exists under 3 (SOH-8).
  'few-starts': 'rough',
  // E34 (Chris, 2026-11-11): a health figure that includes a loaded start (sohEstimation.loadedStart) - a REST_UNCERTAIN
  // start whose only flaw was a steady load before the starter. The evidence for it covers 5-8 A pre-loads (733a); the
  // Corolla's are 10-19 A. Never Good or Confirmed.
  'loaded-start': 'estimated',
  // E45 (d): health against a reference learned from the battery's own first starts (sohEstimation.learnedReference),
  // which may include restarts and is not a rested commissioning baseline. Never Good or Confirmed.
  'learned-basis': 'estimated',
};

/**
 * CAP_CEILING as a list the guard ratchet can pin with looserIs 'removed':
 * one '<cap>:not-<tier>' element for every tier ABOVE the cap's ceiling. A
 * lowered ceiling adds elements (a tightening); a raised one loses them.
 */
export const CAP_CEILING_CLAIMS: readonly string[] = CAPS.flatMap((c) =>
  TIER_ORDER.slice(0, rank(CAP_CEILING[c])).map((t) => `${c}:not-${t}`));

/**
 * Quantities that failed a coverage bar and are combined fully linearly (D1).
 * Removing a quantity from this list is a loosening (ratchet).
 *
 * health_pct (B4.8, 2026-10-21): failed the synthetic coverage bar of
 * __tests__/backtest/perturbation.test.ts. Over 512 Latin-hypercube batteries
 * (CCA 300-1000, Ah 35-110, flooded/AGM/EFB, -20..30 °C daily minimum, true
 * derate 0.35-0.50, twelve rested starts in ONE capture revision) the RSS band
 * held the truth in 85.9 % of 248 answered in-box figures against the 93 % bar.
 * Summed linearly it holds 98.0 %. (B4.8 review round 2 moved the unrated
 * one-in-12 cases off the out-of-box ones, so 248 answer, not 277: round 1
 * quoted 86.3 % / 98.2 % of 277; the conclusions below did not change.)
 *
 * What the failure rests on (the D1 split B2.3's noise.ts asked for). The
 * generator's rested-start step (R25 reading high after a soak) is drawn
 * 0.8-4.8 %. +4.8 % is the raw step POOLED across the 0.29 capture change;
 * within one revision 733a shows only +0.8 % (rev 3) and +1.5 % (rev 2). With
 * the step drawn 0.8-1.5 % instead, RSS holds 90.3 % - still under the bar
 * (misses from a true derate of 0.36) - and linear 99.2 %. Taking the
 * biases away one at a time (same 512 cases, RSS; pinned): within one
 * revision RSS fails only with BOTH thermal biases present - removing the
 * board-above-battery gap gives 94.2 %, removing the cold-curve variants
 * 93.5 %; with the step up to 4.8 %, either thermal bias alone fails it
 * (88.4 %, 89.1 %); with no step at all it holds 94.4 %. So the failure is
 * conditional on the rested-start step (unmeasured above 1.5 % within one
 * revision) together with the board gap (data review: +2.6 °C median) and the
 * cold-curve variants (an assumption: the CDR's 0-25 °C slope x 0.5 or x 1.5);
 * it is not the 4.8 % step alone. An earlier review figure of 97.8 % at RSS
 * within one revision was not reproduced (89.9 % on that review's own case
 * set, Ah 35-100, measured in B4.8 round 1).
 *
 * SYNTHETIC, MODEL-CONDITIONAL (pinned in perturbation.test.ts D1_SPLIT_PINS).
 * Reversible only by a decision (D1 is Chris's call) or a re-derived band that
 * passes the bar.
 */
export const LINEAR_FALLBACK: readonly Quantity[] = ['health_pct'];

/** What each cap says, and what lifts it. */
export const CAP_TEXT: Readonly<Record<Cap, { reason: string; remedy: string }>> = {
  'uncalibrated-volts': { reason: 'the voltage has not been checked against a meter', remedy: 'Check the voltage against a meter (`cal volts`).' },
  'unresolved-term': { reason: 'the voltage keeps falling after 12 h by an amount not yet measured after a zero', remedy: 'Zero the current channel, then record two parks of 36 h or more.' },
  'rest-under-24h': { reason: 'read less than 24 h after the engine stopped', remedy: 'Leave the vehicle parked for 24 h.' },
  'unzeroed-current': { reason: 'the current channel has not been zeroed (a zero made with the force option does not count), or its zero temperature was not recorded', remedy: 'Zero the current channel with the vehicle cable off the busbar (`zero`).' },
  'projection': { reason: 'a projection, not a measurement', remedy: 'Wait for the measured 12-hour reading.' },
  'no-skill-vs-baseline': { reason: 'the charge counter has not beaten a no-counting baseline on real data', remedy: 'Post-zero validation against 20 or more 12-hour readings.' },
  'rated-basis': { reason: 'measured against a rule-of-thumb new-battery resistance', remedy: 'Record a baseline resistance on a new battery.' },
  'unverified-shunt': { reason: 'the shunt value has not been checked against a reference', remedy: 'Check the shunt against a reference clamp meter (`cal shunt --ref`).' },
  'rest-under-12h': { reason: 'read less than 12 h after the engine stopped', remedy: 'Wait until 12 h after the engine stopped.' },
  'outside-validated-domain': { reason: 'outside the range this method was checked on', remedy: 'Data from this battery, vehicle or temperature range.' },
  'temperature-invalid': { reason: 'the temperature was not measured', remedy: 'Fix or replace the temperature sensor.' },
  'single-observation': { reason: 'only one observation', remedy: 'More readings.' },
  'board-65-prediction': { reason: 'the board\'s 65-minute extrapolation', remedy: 'Wait for the 12-hour reading.' },
  'capacity-from-cca': { reason: 'capacity taken as CCA/10', remedy: 'Enter the battery\'s rated Ah.' },
  'fault-in-window': { reason: 'a recorded fault falls inside the window', remedy: 'Wait for a fault-free window.' },
  'settling-under-65min': { reason: 'less than 65 min since the engine stopped', remedy: 'Wait 65 minutes after the engine stops.' },
  'no-rating': { reason: 'no battery rating', remedy: 'Set the battery\'s CCA and Ah rating.' },
  'unwatched-time': {
    reason: 'part of the count is time the phone did not watch',
    remedy: 'Keep the phone near the monitor with the app open while parked; the next 12-hour rest re-anchors the count.',
  },
  'few-starts': {
    reason: 'fewer than 3 starts after 8 h of rest, so the spread between starts is not measured yet',
    remedy: 'More starts after 8 h of rest: 3 give a range.',
  },
  'loaded-start': {
    reason: 'includes a start made with a load already flowing, measured from the change in current',
    remedy: 'Starts with nothing switched on before the key is turned.',
  },
  'learned-basis': {
    reason: "measured against this battery's own first starts after it was fitted (its first 60 days, taken as new), not a baseline after 8 h of rest",
    remedy: 'Five starts after 8 h of rest at 21 °C or warmer within 60 days of fitting record a baseline.',
  },
};

/** The tier's own word, as every pill and caption prints it (one table: QualifiedFigure and vehicleView use this). */
export const TIER_LABEL: Readonly<Record<Tier, string>> = {
  confirmed: 'Confirmed', good: 'Good', estimated: 'Estimated', rough: 'Rough', withheld: 'Withheld',
};

/** One sentence per tier; '<reason>' is filled in by tierText(). */
export const TIER_TEXT: Readonly<Record<Tier, string>> = {
  confirmed: 'Measured directly at its reference condition with every input calibrated.',
  good: 'Measured directly; an uncalibrated input is included in the range.',
  estimated: 'Calculated by a model or away from its reference condition; the range is what validation supports.',
  rough: 'An indication only; the true value may lie outside the range on this battery.',
  withheld: 'No number: <reason>.',
};

/**
 * The tier sentence for a qualified figure. A health figure shown anyway
 * despite a withheld tier (`wideRangeFigure`, E12) says so instead of
 * "No number: ...", since a number is in fact on screen beside this sentence.
 * A charge figure shown the same way (E40) keeps its reason. It said "Shown only with its range: <reason>" until E59
 * (Chris, 2026-12-09: "I said get rid of these") took the range from beside the number; the number is shown on its own
 * now, so the sentence says what it is: worse than Rough (its reason says why).
 */
export function tierText(q: Pick<Qualified, 'tier' | 'reason'> & { quantity?: Quantity; wideRangeFigure?: Qualified['wideRangeFigure'] }): string {
  if (q.tier === 'withheld' && q.wideRangeFigure && q.quantity === 'charge_pct') {
    return `Worse than Rough: ${q.reason || 'the range is wider than the Rough bar'}.`;
  }
  if (q.tier === 'withheld' && q.wideRangeFigure) {
    return 'An estimate: what a new battery reads has not been measured. Treat it as Rough or worse.';
  }
  return TIER_TEXT[q.tier].replace('<reason>', q.reason || 'no value');
}

/* ------------------------------------------------------------------ *
 * Combination
 * ------------------------------------------------------------------ */

/**
 * One side's contribution: a sigma counts as 2 sigma. A non-finite magnitude
 * is Infinity (the figure is withheld), and a negative one counts by its
 * absolute value: a signed term from a buggy producer still widens its side,
 * it is never clamped to 0 and dropped.
 */
const contribution = (t: Term, side: 'lo' | 'hi') => {
  const v = Number.isFinite(t[side]) ? Math.abs(t[side]) : Infinity;
  return t.kind === 'sigma' ? 2 * v : v;
};

/**
 * Combine terms into half-widths {lo, hi}. Inside a group each side sums
 * linearly (bound as-is, sigma as 2 sigma); groups combine by RSS. With
 * linear = true everything sums linearly (the D1 fallback). A term marked
 * addLinearly is added to the RSS, never inside it (E52). A non-finite
 * term magnitude gives an infinite half-width, never a silently dropped one.
 */
export function combine(terms: readonly Term[], linear = false): { lo: number; hi: number } {
  const groups = new Map<string, { lo: number; hi: number }>();
  const added = { lo: 0, hi: 0 };
  terms.forEach((t, i) => {
    if (t.addLinearly === true) {
      added.lo += contribution(t, 'lo');
      added.hi += contribution(t, 'hi');
      return;
    }
    const k = t.group != null ? `g:${t.group}` : `t:${i}`;
    const g = groups.get(k) ?? { lo: 0, hi: 0 };
    g.lo += contribution(t, 'lo');
    g.hi += contribution(t, 'hi');
    groups.set(k, g);
  });
  const vs = [...groups.values()];
  if (linear) return { lo: vs.reduce((s, g) => s + g.lo, 0) + added.lo, hi: vs.reduce((s, g) => s + g.hi, 0) + added.hi };
  return {
    lo: Math.sqrt(vs.reduce((s, g) => s + g.lo * g.lo, 0)) + added.lo,
    hi: Math.sqrt(vs.reduce((s, g) => s + g.hi * g.hi, 0)) + added.hi,
  };
}

/* ------------------------------------------------------------------ *
 * Bars
 * ------------------------------------------------------------------ */

const EPS = 1e-9;

/**
 * Volts per SoC point of the OCV table segment at `volts` (normalised to
 * 25 °C with the point tempco), for the rest_volts bars. Outside the table the
 * nearest segment's slope.
 */
export function ocvSlopeVPerPoint(volts: number, chem: Chemistry = Chemistry.Flooded, tempC?: number | null): number {
  const t = OCV_TABLE[isChemistry(chem) ? chem : Chemistry.Flooded];
  const v = tempC != null && Number.isFinite(tempC) ? volts - OCV_TEMPCO_V_PER_C * (tempC - 25) : volts;
  const ptsPerSeg = 100 / (t.length - 1);
  let i = 0;
  while (i < t.length - 2 && v > t[i + 1]) i++;
  return (t[i + 1] - t[i]) / ptsPerSeg;
}

function barTier(quantity: Quantity, value: number, u: number, ctx: QualifyContext | undefined): Tier {
  let scaled: number;
  let bars: readonly number[];
  switch (quantity) {
    case 'charge_pct': case 'health_pct':
      scaled = u; bars = TIER_BARS.points; break;
    case 'rest_volts':
      scaled = u / ocvSlopeVPerPoint(value, ctx?.chem, ctx?.tempC); bars = TIER_BARS.points; break;
    default:
      scaled = value === 0 ? (u === 0 ? 0 : Infinity) : u / Math.abs(value); bars = TIER_BARS.relative; break;
  }
  if (!Number.isFinite(scaled)) return 'withheld';
  for (let i = 0; i < bars.length; i++) {
    if (scaled <= bars[i] * (1 + EPS) + EPS) return TIER_ORDER[i];
  }
  return 'withheld';
}

function eolTier(lo: number, hi: number): Tier {
  if (!(lo > 0) || !Number.isFinite(hi)) return 'withheld';
  const r = hi / lo;
  if (r <= EOL_RATIO.estimated + EPS) return 'estimated';
  if (r <= EOL_RATIO.rough + EPS) return 'rough';
  return 'withheld';
}

/* ------------------------------------------------------------------ *
 * qualify
 * ------------------------------------------------------------------ */

const PCT: ReadonlySet<Quantity> = new Set(['charge_pct', 'health_pct']);
/** Quantities that cannot be negative; amps and amp_hours are signed and are not clamped. */
const NON_NEGATIVE: ReadonlySet<Quantity> = new Set(['rest_volts', 'eol_months', 'cca', 'r_mohm']);

const uniq = <T>(xs: readonly T[]) => [...new Set(xs)];

/** Remedies of the terms that have one, largest term first. */
const remediesBySize = (terms: readonly Term[]) => [...terms]
  .map((t) => ({ t, size: Math.max(contribution(t, 'lo'), contribution(t, 'hi')) }))
  .filter((x) => x.size > 0 && PROVENANCE[x.t.id]?.remedy)
  .sort((a, b) => b.size - a.size)
  .map((x) => PROVENANCE[x.t.id].remedy as string);

/**
 * The terms' remedies (largest first), then the constituents' (largest first,
 * in their own units, so ranked among themselves), then every cap's.
 */
function unlocksFor(terms: readonly Term[], caps: readonly Cap[], constituents: readonly Term[] = []): string[] {
  return uniq([...remediesBySize(terms), ...remediesBySize(constituents), ...caps.map((c) => CAP_TEXT[c].remedy)]);
}

/**
 * Qualify a figure. `terms` are in the quantity's own units; `caps` are the
 * conditions that bound its tier. See the module header for the rules.
 */
export function qualify(
  quantity: Quantity, value: number | null | undefined, terms: readonly Term[], caps: readonly Cap[] = [],
  ctx?: QualifyContext,
): Qualified {
  const ts = [...terms];
  const cons = ctx?.constituents ? [...ctx.constituents] : undefined;
  const cs = uniq([...caps, ...(ctx?.domain ? domainCaps([...ts, ...(cons ?? [])], ctx.domain) : [])]);
  const unlocks = unlocksFor(ts, cs, cons);
  const withheldCap = cs.find((c) => CAP_CEILING[c] === 'withheld');
  const extra = cons ? { constituents: cons } : {};
  const withheld = (reason: string, wideRangeFigure?: { value: number; lo: number; hi: number }): Qualified => ({
    quantity, value: null, lo: null, hi: null, tier: 'withheld', caps: cs, terms: ts, ...extra, reason, unlocks,
    ...(wideRangeFigure ? { wideRangeFigure } : {}),
  });

  if (value == null || !Number.isFinite(value)) return withheld('no value');
  if (withheldCap) return withheld(CAP_TEXT[withheldCap].reason);
  // A percentage outside 0-100 is a producer bug, not a figure: refuse it rather than clamp it into range.
  if (PCT.has(quantity) && (value < 0 || value > 100)) return withheld('value out of range');

  const u = combine(ts, LINEAR_FALLBACK.includes(quantity));
  let lo = value - u.lo;
  let hi = value + u.hi;
  // Both edges into [0, 100]: lo and hi each bounded on BOTH sides.
  if (PCT.has(quantity)) { lo = Math.min(100, Math.max(0, lo)); hi = Math.min(100, Math.max(0, hi)); }
  if (NON_NEGATIVE.has(quantity)) lo = Math.max(0, lo);

  let tier: Tier;
  if (quantity === 'eol_months') {
    tier = eolTier(lo, hi);
    if (tier === 'withheld') return withheld(!Number.isFinite(hi) ? 'the range is open-ended' : `the range is wider than ${EOL_RATIO.rough} to 1`);
  } else {
    tier = barTier(quantity, value, Math.max(u.lo, u.hi), ctx);
    if (tier === 'withheld') {
      // E12: health_pct keeps the number it already computed, for display only. E40: so does a charge_pct whose
      // producer asks (chargeFigure's resting-voltage tiers). No other quantity does.
      const keep = quantity === 'health_pct' || (quantity === 'charge_pct' && ctx?.showWide === true);
      return withheld('the range is wider than the Rough bar', keep ? { value, lo, hi } : undefined);
    }
  }
  for (const c of cs) tier = lowerTier(tier, CAP_CEILING[c]);
  if (tier === 'confirmed' && (cs.length > 0 || ts.some((t) => !t.resolved))) tier = 'good';
  if (tier === 'withheld') return withheld('withheld by a cap');

  // The dominant (lowest-ceiling) cap names the reason.
  const dominant = [...cs].sort((a, b) => rank(CAP_CEILING[b]) - rank(CAP_CEILING[a]))[0];
  return {
    quantity, value, lo, hi, tier, caps: cs, terms: ts, ...extra,
    reason: dominant ? CAP_TEXT[dominant].reason : '', unlocks,
  };
}

/* ------------------------------------------------------------------ *
 * Validated domain (C11)
 * ------------------------------------------------------------------ */

/**
 * Where a figure was computed. ⚠️ EVERY FIELD IS REQUIRED (B1.5 review): a
 * context that left a dimension out used to skip it, so a figure for any
 * vehicle passed C11 by omission. null means unknown, and unknown counts as
 * outside every box that constrains that field.
 */
export interface DomainContext {
  tempC: number | null;
  cca: number | null;
  ah: number | null;
  chem: Chemistry | null;
  device: string | null;
}

const outsideRange = (x: number | null | undefined, r: { lo: number; hi: number } | undefined) =>
  r != null && (x == null || !Number.isFinite(x) || x < r.lo || x > r.hi);

/**
 * Is ctx outside a validated box? Only the fields the BOX constrains are
 * read. Such a field that is absent, null or non-finite in ctx counts as
 * outside (fail closed): an internal caller may pass a partial context only
 * against a box restricted to the fields it supplies.
 */
export function outsideBox(box: ValidatedBox | undefined, ctx: Partial<DomainContext>): boolean {
  if (!box) return false;
  if (outsideRange(ctx.tempC, box.tempC) || outsideRange(ctx.cca, box.cca) || outsideRange(ctx.ah, box.ah)) return true;
  if (box.chem && (ctx.chem == null || !box.chem.includes(ctx.chem))) return true;
  if (box.devices && (ctx.device == null || !box.devices.includes(ctx.device))) return true;
  return false;
}

/**
 * The cap `outside-validated-domain` when ctx lies outside the validated box
 * of a data-fit entry (temperature; CCA, Ah and chemistry; device). A field
 * that is null (or, from an untyped caller, missing) is unknown and counts as
 * outside: an unknown rating or temperature cannot be claimed inside a box.
 */
export function outsideValidated(id: ProvenanceId, ctx: DomainContext): Cap[] {
  return outsideBox(PROVENANCE[id].validated, ctx) ? ['outside-validated-domain'] : [];
}

/** outsideValidated over every term's provenance entry: one cap if any data-fit term is outside its box. */
export function domainCaps(terms: readonly Term[], ctx: DomainContext): Cap[] {
  return terms.some((t) => outsideValidated(t.id, ctx).length > 0) ? ['outside-validated-domain'] : [];
}

/* ------------------------------------------------------------------ *
 * Display
 * ------------------------------------------------------------------ */

const approx = (t: Tier) => (t === 'estimated' || t === 'rough' ? '≈' : '');

function fmtNumber(q: Pick<Qualified, 'quantity' | 'tier' | 'value' | 'lo' | 'hi'>, x: number): string {
  const u = q.value != null && q.lo != null && q.hi != null ? Math.max(q.value - q.lo, q.hi - q.value) : Infinity;
  switch (q.quantity) {
    case 'charge_pct': case 'health_pct':
      return `${q.tier === 'rough' ? Math.round(x / 5) * 5 : Math.round(x)}%`;
    case 'rest_volts':
      return `${x.toFixed(u * 1000 < 5 - 1e-9 ? 3 : 2)} V`;
    case 'cca': return `${Math.round(x / 5) * 5} CCA`;
    case 'r_mohm': return `${x.toFixed(2)} mΩ`;
    case 'amps': return `${x.toFixed(2)} A`;
    case 'amp_hours': return `${x.toFixed(1)} Ah`;
    case 'eol_months': return `${Math.round(x)} months`;
  }
}

/**
 * The figure as text. Confirmed/Good/Estimated whole percent, Rough to the
 * nearest 5 %, '≈' on Estimated and Rough; volts with 3 decimals only when
 * the half-width is under 5 mV; CCA to the nearest 5; end of life always a
 * range floor(lo)-ceil(hi) and never a single point; withheld '—' and why.
 */
export function displayText(q: Qualified): string {
  if (q.tier === 'withheld' || q.value == null) return q.reason ? `— (${q.reason})` : '—';
  if (q.quantity === 'eol_months') {
    const a = Math.floor(q.lo ?? q.value);
    const b = Math.max(Math.ceil(q.hi ?? q.value), a + 1);
    return `${approx(q.tier)}${a}–${b} months`;
  }
  return `${approx(q.tier)}${fmtNumber(q, q.value)}`;
}

/**
 * The display step of a range edge: the same grid the point value is shown
 * on (5 points for Rough percentages, 1 otherwise; 5 CCA; the shown decimals
 * for volts, mΩ, A and Ah), as {step, decimals}.
 */
function rangeGrid(q: Pick<Qualified, 'quantity' | 'tier' | 'value' | 'lo' | 'hi'>): { step: number; decimals: number; unit: string } {
  const u = q.value != null && q.lo != null && q.hi != null ? Math.max(q.value - q.lo, q.hi - q.value) : Infinity;
  switch (q.quantity) {
    case 'charge_pct': case 'health_pct': return { step: q.tier === 'rough' ? 5 : 1, decimals: 0, unit: '%' };
    case 'rest_volts': return u * 1000 < 5 - 1e-9 ? { step: 0.001, decimals: 3, unit: ' V' } : { step: 0.01, decimals: 2, unit: ' V' };
    case 'cca': return { step: 5, decimals: 0, unit: ' CCA' };
    case 'r_mohm': return { step: 0.01, decimals: 2, unit: ' mΩ' };
    case 'amps': return { step: 0.01, decimals: 2, unit: ' A' };
    case 'amp_hours': return { step: 0.1, decimals: 1, unit: ' Ah' };
    case 'eol_months': return { step: 1, decimals: 0, unit: ' months' };
  }
}

/**
 * Round a range edge OUTWARD on its display grid (lo down, hi up), so the
 * shown range always contains the computed one. The 1e-9 grid tolerance only
 * absorbs floating-point noise (12.62 / 0.01 = 1261.9999999999998).
 */
function outward(x: number, step: number, decimals: number, dir: 'down' | 'up'): string {
  const n = x / step;
  const r = Math.abs(n - Math.round(n)) < 1e-9 ? Math.round(n) : dir === 'down' ? Math.floor(n) : Math.ceil(n);
  const v = r * step;
  return (Object.is(v, -0) ? 0 : v).toFixed(decimals);
}

/**
 * The range as text ("62–79%"), or null when withheld. ⚠️ THE EDGES ROUND
 * OUTWARD (lo down, hi up) on the display grid, never to the nearest: the
 * shown range must never be narrower than the band qualify() computed. The
 * point value keeps its nearest rounding (displayText).
 */
export function displayRange(q: Qualified): string | null {
  if (q.tier === 'withheld' || q.value == null || q.lo == null || q.hi == null) return null;
  if (q.quantity === 'eol_months') return displayText(q).replace(/^≈/, '');
  const g = rangeGrid(q);
  return `${outward(q.lo, g.step, g.decimals, 'down')}–${outward(q.hi, g.step, g.decimals, 'up')}${g.unit}`;
}

/**
 * HEALTH ONLY (E12, Chris's call 2026-11-04): the number and range to show
 * for a withheld health_pct whose `wideRangeFigure` survived qualify() - the
 * range exceeded the Rough bar, not a cap and not a missing value. Same
 * rounding and '≈' as Rough (fmtNumber/rangeGrid read `tier: 'rough'`
 * regardless of the figure's real, worse tier, which is display-only here -
 * the real tier stays 'withheld' on the Qualified itself). null when there is
 * nothing to show: every other quantity, and every other withheld reason.
 * E40: a charge_pct that carries wideRangeFigure (only chargeFigure's resting-voltage tiers ask qualify() for it)
 * is shown the same way, on charge's own grid.
 */
export function wideRangeDisplay(q: Pick<Qualified, 'quantity' | 'tier' | 'wideRangeFigure'>): { text: string; range: string } | null {
  if ((q.quantity !== 'health_pct' && q.quantity !== 'charge_pct') || q.tier !== 'withheld' || !q.wideRangeFigure) return null;
  const { value, lo, hi } = q.wideRangeFigure;
  if (![value, lo, hi].every(Number.isFinite)) return null;
  const rough = { quantity: q.quantity, tier: 'rough' as const, value, lo, hi };
  const g = rangeGrid(rough);
  return {
    text: `≈${fmtNumber(rough, value)}`,
    range: `${outward(lo, g.step, g.decimals, 'down')}–${outward(hi, g.step, g.decimals, 'up')}${g.unit}`,
  };
}

/**
 * The range's edges AS SHOWN (displayRange's outward rounding), as numbers, or
 * null when there is no range. A label judged beside a displayed range uses
 * these (B4.1 review round 3: theme.healthLabel), so the label never claims the
 * range stays clear of a line the shown range touches. The edges are the wider
 * interval (lo down, hi up), so a label from them is never more definite than
 * one from the computed band.
 */
export function displayEdges(q: Pick<Qualified, 'quantity' | 'tier' | 'value' | 'lo' | 'hi'>): { lo: number; hi: number } | null {
  if (q.tier === 'withheld' || q.value == null || q.lo == null || q.hi == null) return null;
  if (!Number.isFinite(q.lo) || !Number.isFinite(q.hi)) return null;
  const lo = Math.min(q.lo, q.hi), hi = Math.max(q.lo, q.hi);
  if (q.quantity === 'eol_months') return { lo, hi };
  const g = rangeGrid(q);
  return { lo: Number(outward(lo, g.step, g.decimals, 'down')), hi: Number(outward(hi, g.step, g.decimals, 'up')) };
}
