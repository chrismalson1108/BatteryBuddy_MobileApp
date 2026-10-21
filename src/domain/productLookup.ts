/**
 * Turning a retail product listing into battery specifications.
 *
 * ⚠️ THIS IS THE ANSWER TO A PROBLEM batteryCatalog.ts SAYS IS UNSOLVABLE, AND
 * BOTH STATEMENTS ARE TRUE. There is no database mapping a barcode to a
 * battery's specifications — but there IS one mapping a barcode to the product
 * it was sold as, and for this product category the seller puts the
 * specifications in the title because that is how people shop for a battery:
 *
 *   "EverStart Maxx Lead Acid Automotive Battery, Group 65n"
 *   "Anlibatt Car Start Stop Battery Group Size 65 750CCA AGM ... 12V 70Ah 120RC"
 *
 * So the lookup is real, and its confidence is exactly as good as the listing.
 * That is why every field here is independently optional: a title naming only
 * the group still yields the group, and nothing is fabricated to fill the rest.
 *
 * ⚠️ 12V IS NOT A CAPACITY AND 120RC IS NOT AN AMP-HOUR FIGURE. Both appear in
 * the same run of digits as the Ah rating and both have been mistaken for it by
 * naive parsing. The Ah pattern requires the AH unit, and the nominal system
 * voltage is explicitly excluded.
 */

import { Chemistry } from '../device/contract';

export interface ProductFacts {
  brand: string | null;
  groupSize: string | null;
  cca: number | null;
  ah: number | null;
  reserveMin: number | null;
  chemistry: Chemistry | null;
  /** Which fields actually came from the listing, for honest UI. */
  found: string[];
}

const EMPTY: ProductFacts = {
  brand: null, groupSize: null, cca: null, ah: null,
  reserveMin: null, chemistry: null, found: [],
};

/** Plausibility bounds. A value outside these is a parse error, not a battery. */
const BOUNDS = {
  cca: [100, 1500],
  ah: [20, 300],
  rc: [30, 400],
} as const;

function inRange(n: number, [lo, hi]: readonly [number, number]) {
  return Number.isFinite(n) && n >= lo && n <= hi;
}

/**
 * Parse a retail listing into whatever battery facts it actually states.
 *
 * `text` should be title + description concatenated; the title is the reliable
 * part and the description usually repeats it, so searching both costs nothing
 * and catches listings that put the rating only in the body.
 */
export function parseBatteryFacts(text: string, brand?: string | null): ProductFacts {
  if (!text || !text.trim()) return { ...EMPTY, brand: brand?.trim() || null };
  const s = ` ${text.toUpperCase().replace(/\s+/g, ' ')} `;
  const out: ProductFacts = { ...EMPTY, brand: brand?.trim() || null, found: [] };

  // ⚠️ "GROUP 65N" AND "GROUP SIZE 24F" BOTH END IN A LETTER THAT IS PART OF
  // THE SIZE. Dropping it turns a 65N into a 65 and a 24F into a 24 — different
  // batteries with different terminal layouts, which is how somebody ends up
  // ordering one that does not physically fit.
  const grp = s.match(/\bGROUP(?:\s*SIZE)?\s*[:#-]?\s*(\d{2,3}[A-Z]{0,2}|H[4-9]|L[1-6])\b/);
  if (grp) { out.groupSize = grp[1]; out.found.push('group size'); }

  const cca = s.match(/\b(\d{3,4})\s*CCA\b/) ?? s.match(/\bCCA\s*[:=]?\s*(\d{3,4})\b/)
    ?? s.match(/\b(\d{3,4})\s*COLD\s*CRANKING\b/);
  if (cca && inRange(Number(cca[1]), BOUNDS.cca)) { out.cca = Number(cca[1]); out.found.push('CCA'); }

  // Requires the unit. "12V 70Ah" must yield 70, never 12.
  const ah = s.match(/\b(\d{2,3})\s*AH\b/) ?? s.match(/\b(\d{2,3})\s*AMP[- ]?HOUR/);
  if (ah && inRange(Number(ah[1]), BOUNDS.ah)) { out.ah = Number(ah[1]); out.found.push('Ah'); }

  const rc = s.match(/\b(\d{2,3})\s*RC\b/) ?? s.match(/\bRC\s*[:=]?\s*(\d{2,3})\b/)
    ?? s.match(/\b(\d{2,3})\s*(?:MIN(?:UTE)?S?\s*)?RESERVE/);
  if (rc && inRange(Number(rc[1]), BOUNDS.rc)) { out.reserveMin = Number(rc[1]); out.found.push('reserve capacity'); }

  // ⚠️ ORDER MATTERS: "EFB" and "ENHANCED FLOODED" both contain FLOODED, and
  // "AGM" appears inside no other term but is often paired with "MAINTENANCE
  // FREE", which is not itself a chemistry. Most specific first.
  if (/\bEFB\b|ENHANCED\s*FLOODED/.test(s)) { out.chemistry = Chemistry.EFB; out.found.push('chemistry'); }
  else if (/\bAGM\b|ABSORBED\s*GLASS/.test(s)) { out.chemistry = Chemistry.AGM; out.found.push('chemistry'); }
  else if (/\bGEL\b/.test(s)) { out.chemistry = Chemistry.Gel; out.found.push('chemistry'); }
  else if (/\bFLOODED\b|\bWET\s*CELL\b|\bLEAD[- ]ACID\b/.test(s)) { out.chemistry = Chemistry.Flooded; out.found.push('chemistry'); }

  return out;
}

/**
 * Where a CCA taken from a listing came from, for batteries.rated_cca_source
 * (plan B4.3, SOH-9): always 'barcode-title' - a seller's title, not the
 * label - and null when the listing gave no CCA. The shared catalog's rows
 * are cached listings, so they are the same evidence.
 */
export const LISTING_CCA_SOURCE = 'barcode-title' as const;
export function listingCcaSource(f: Pick<ProductFacts, 'cca'>): typeof LISTING_CCA_SOURCE | null {
  return f.cca != null && Number.isFinite(f.cca) && f.cca > 0 ? LISTING_CCA_SOURCE : null;
}

/** True when the listing yielded anything worth showing the user. */
export function hasFacts(f: ProductFacts): boolean {
  return f.found.length > 0;
}

/** One plain sentence naming what the lookup actually established. */
export function factsSummary(f: ProductFacts): string {
  if (!f.found.length) {
    return 'Found the product, but its listing does not state the specifications. Enter them from the label.';
  }
  const list = f.found.length === 1
    ? f.found[0]
    : `${f.found.slice(0, -1).join(', ')} and ${f.found[f.found.length - 1]}`;
  return `Found ${f.brand ? `${f.brand} ` : ''}— filled in ${list} from the product listing. Confirm against the label.`;
}
