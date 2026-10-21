/**
 * The export's qualified-figure cells and the per-crank qualifiers (plan B4.5,
 * PRE-15). Pure; used only by exportBuilder.ts, split out so the builder stays
 * readable.
 *
 * ⚠️ EVERY FIGURE COLUMN CARRIES ITS QUALIFIER (plan B4.5, rule 4 of the B4.5
 * brief). A figure column <col> is followed, at the end of the same row, by
 * <col>_tier, <col>_lo, <col>_hi, <col>_terms, <col>_caps and <col>_reason.
 * A withheld figure exports BLANK with its reason in <col>_reason - never 0,
 * never the number the qualifier refused. The band edges are the qualifier's
 * own lo / hi (edges, not half-widths), in the column's unit.
 *
 * ⚠️ THE QUALIFIER ONLY EVER LOWERS A TIER. Nothing here builds a band of its
 * own beyond the catalogue's terms (bands.ts, provenance.ts): a crank's 25 °C
 * resistance is crankRTerms + the cold-curve width, its implied CCA is the
 * derate range plus the same resistance terms, each capped
 * `single-observation` (one crank) and checked against the validated box.
 */
import { Chemistry } from '../device/contract';
import { cdrCurveUncertainty, crankRTerms, impliedCcaRange } from './bands';
import { qualify, type Cap, type DomainContext, type Qualified, type Term } from './qualifier';

/** The companion suffixes, in column order. */
export const FIGURE_SUFFIXES = ['_tier', '_lo', '_hi', '_terms', '_caps', '_reason'] as const;

/** qualify()'s reason for a figure it was handed no number for (qualifier.ts). */
const NO_VALUE_REASON = 'no value';

/** The companion column names of a figure column (the figure column itself is not included). */
export function companionHead(col: string): string[] {
  return FIGURE_SUFFIXES.map((s) => `${col}${s}`);
}

/** Every provenance id behind a figure: its terms, then the constituents a mapped term was built from. */
export function termIds(q: Pick<Qualified, 'terms' | 'constituents'>): string[] {
  return [...new Set([...q.terms.map((t) => t.id), ...(q.constituents ?? []).map((t) => t.id)])];
}

/**
 * The figure cell and its six companions. `q` null means the figure was not
 * computed at all (a refused crank, a reading with no value): tier
 * 'withheld', blank value and band, and `why` as the reason.
 *
 * A withheld `q` whose only reason is qualify()'s generic 'no value' (it was
 * handed no number) takes `why` instead when the caller has one: the method's
 * own refusal says why there was no number (B4.5 review: a refused CDR row
 * read 'no value' where it should say 'not-slowing').
 */
export function figureCells(
  q: Qualified | null, fmt: (x: number) => string, why = '',
): { value: string; companions: string[] } {
  if (!q) return { value: '', companions: ['withheld', '', '', '', '', why] };
  const shown = q.tier !== 'withheld' && q.value != null && Number.isFinite(q.value);
  const edge = (x: number | null) => (shown && x != null && Number.isFinite(x) ? fmt(x) : '');
  return {
    value: shown ? fmt(q.value as number) : '',
    companions: [q.tier, edge(q.lo), edge(q.hi), termIds(q).join(';'), q.caps.join(';'),
      !shown && why && (!q.reason || q.reason === NO_VALUE_REASON) ? why : (q.reason || (shown ? '' : why))],
  };
}

/* ------------------------------------------------------------------ *
 * One crank's derived figures
 * ------------------------------------------------------------------ */

const coldCurveTerm = (u: number, scale: number): Term[] => (u > 0
  ? [{ id: 'cold-curve', label: 'CDR curve width below 21 °C (assumption)', kind: 'bound', lo: u * scale, hi: u * scale, resolved: true }]
  : []);

/**
 * A single crank's 25 °C resistance on the CDR curve, qualified as r_mohm
 * (value in mΩ): back-to-back repeatability and crank-to-crank condition
 * (crankRTerms, with its `unverified-shunt` cap), the cold-curve width below
 * 21 °C (bands.cdrCurveUncertainty), the cap `single-observation` (one crank
 * is one observation) and the validated box (C11: temperature, rating,
 * chemistry, device).
 */
export function qualifyCrankR25(r25Ohm: number, tempC: number, domain: DomainContext): Qualified {
  const mohm = r25Ohm * 1000;
  const r = crankRTerms(mohm);
  const terms: Term[] = [...r.terms, ...coldCurveTerm(cdrCurveUncertainty(tempC), mohm)];
  const caps: Cap[] = [...r.caps, 'single-observation'];
  return qualify('r_mohm', mohm, terms, caps, { domain });
}

/**
 * The same resistance on the Arrhenius curve (beta 1500 K), REJECTED by this
 * battery's data (D14) and exported only as a labelled comparison: the CDR
 * figure's terms, plus the two curves' disagreement as a symmetric bound
 * (provenance 'temp-curve'), and the cap `outside-validated-domain`: Rough
 * at best, whatever the band.
 */
export function qualifyCrankR25Arrhenius(r25ArrOhm: number, r25CdrOhm: number, tempC: number, domain: DomainContext): Qualified {
  const mohm = r25ArrOhm * 1000;
  const gap = Math.abs(r25ArrOhm - r25CdrOhm) * 1000;
  const r = crankRTerms(mohm);
  const terms: Term[] = [
    ...r.terms, ...coldCurveTerm(cdrCurveUncertainty(tempC), mohm),
    { id: 'temp-curve', label: 'Disagreement with the CDR curve (Arrhenius rejected by this battery\'s data, D14)', kind: 'bound', lo: gap, hi: gap, resolved: true },
  ];
  const caps: Cap[] = [...r.caps, 'single-observation', 'outside-validated-domain'];
  return qualify('r_mohm', mohm, terms, caps, { domain });
}

/**
 * The CCA one crank's 25 °C resistance implies, qualified as cca: the point
 * 5.4 V x 0.42 / R25 (ccaFromResistance), the derate range 0.35-0.50
 * (impliedCcaRange, provenance 'derate'), and the resistance's own relative
 * terms carried over (a CCA is inversely proportional to R25, so the same
 * fractions). Caps: `single-observation`, `unverified-shunt`, the box.
 * NOT a rated CCA (30 s at -18 °C).
 */
export function qualifyCrankCca(cca: number, r25Ohm: number, tempC: number, domain: DomainContext): Qualified {
  const rng = impliedCcaRange(r25Ohm);
  const terms: Term[] = [];
  if (rng) {
    terms.push({ id: 'derate', label: 'Rule-of-thumb CCA derate 0.35-0.50', kind: 'bound',
      lo: Math.max(0, cca - rng.lo), hi: Math.max(0, rng.hi - cca), resolved: true });
  }
  const r = crankRTerms(cca);
  terms.push(...r.terms, ...coldCurveTerm(cdrCurveUncertainty(tempC), cca));
  const caps: Cap[] = [...r.caps, 'single-observation'];
  return qualify('cca', cca, terms, caps, { domain });
}

/** The validated-box context of one figure (C11): every field required, null = unknown = outside. */
export function domainOf(x: {
  tempC: number | null | undefined; cca: number | null | undefined; ah: number | null | undefined;
  chem: number | null | undefined; device: string | null | undefined;
}): DomainContext {
  const chem = x.chem != null && [Chemistry.Flooded, Chemistry.AGM, Chemistry.EFB, Chemistry.Gel].includes(x.chem)
    ? x.chem as Chemistry : null;
  const num = (v: number | null | undefined) => (v != null && Number.isFinite(v) ? v : null);
  return { tempC: num(x.tempC), cca: num(x.cca), ah: num(x.ah), chem, device: x.device ?? null };
}
