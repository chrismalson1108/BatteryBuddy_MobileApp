/**
 * Battery identification reference data.
 *
 * HONEST FRAMING, because this is where a battery app is most tempted to lie:
 * there is no public database that maps a car-battery barcode to its
 * specifications. Most barcodes on a battery label are a retailer SKU or an
 * internal part number and encode nothing about cold cranking amps at all.
 *
 * So the scan flow is built to degrade gracefully rather than to pretend:
 *   1. capture whatever the barcode says and keep it verbatim,
 *   2. try to recognise a known part-number pattern,
 *   3. otherwise fall back to BCI group size, which the user can read off the
 *      label in one glance, and which narrows CCA to a useful range,
 *   4. always let the user type the real number, which is printed in large
 *      type on every battery sold.
 *
 * The group-size figures below are TYPICAL RANGES across brands, not spec. They
 * exist to prefill a sensible default, never to override what is on the label.
 */

import { Chemistry } from '../device/contract';

export interface GroupSpec {
  group: string;
  /** Other names the same case size goes by (DIN/EN equivalents). */
  aka?: string[];
  ccaMin: number;
  ccaMax: number;
  ahMin: number;
  ahMax: number;
  /** Reserve capacity, minutes. */
  rcMin: number;
  rcMax: number;
  common: string;
}

export const BCI_GROUPS: GroupSpec[] = [
  { group: '24',   ccaMin: 525, ccaMax: 800, ahMin: 70, ahMax: 85, rcMin: 120, rcMax: 150, common: 'Toyota, Honda, Nissan, Acura' },
  { group: '24F',  ccaMin: 525, ccaMax: 800, ahMin: 70, ahMax: 85, rcMin: 120, rcMax: 150, common: 'Toyota, Honda, Lexus (reversed terminals)' },
  { group: '25',   ccaMin: 500, ccaMax: 700, ahMin: 50, ahMax: 65, rcMin: 90,  rcMax: 120, common: 'Nissan, Ford, Subaru' },
  { group: '26',   ccaMin: 450, ccaMax: 600, ahMin: 45, ahMax: 55, rcMin: 75,  rcMax: 95,  common: 'Chrysler, Toyota, Honda' },
  { group: '26R',  ccaMin: 450, ccaMax: 600, ahMin: 45, ahMax: 55, rcMin: 75,  rcMax: 95,  common: 'Subaru, Toyota (reversed terminals)' },
  { group: '27',   ccaMin: 600, ccaMax: 900, ahMin: 85, ahMax: 105, rcMin: 150, rcMax: 190, common: 'Trucks, RVs, marine' },
  { group: '34',   ccaMin: 600, ccaMax: 800, ahMin: 55, ahMax: 70, rcMin: 100, rcMax: 130, common: 'Chrysler, Dodge, GM' },
  { group: '35',   ccaMin: 550, ccaMax: 720, ahMin: 44, ahMax: 55, rcMin: 90,  rcMax: 110, common: 'Toyota, Honda, Nissan, Subaru' },
  { group: '47',   aka: ['H5', 'L2', 'B24'], ccaMin: 600, ccaMax: 680, ahMin: 55, ahMax: 62, rcMin: 90,  rcMax: 110, common: 'GM, VW, European compacts' },
  { group: '48',   aka: ['H6', 'L3'], ccaMin: 680, ccaMax: 800, ahMin: 65, ahMax: 75, rcMin: 110, rcMax: 140, common: 'GM, Ford, BMW, Audi, VW' },
  { group: '49',   aka: ['H8', 'L5'], ccaMin: 800, ccaMax: 950, ahMin: 85, ahMax: 95, rcMin: 150, rcMax: 180, common: 'BMW, Mercedes, Audi, Ford' },
  { group: '51',   ccaMin: 400, ccaMax: 500, ahMin: 35, ahMax: 45, rcMin: 65,  rcMax: 85,  common: 'Honda, Mazda, Nissan (compact)' },
  { group: '51R',  ccaMin: 400, ccaMax: 500, ahMin: 35, ahMax: 45, rcMin: 65,  rcMax: 85,  common: 'Honda, Mazda (reversed terminals)' },
  { group: '65',   ccaMin: 650, ccaMax: 950, ahMin: 65, ahMax: 80, rcMin: 130, rcMax: 160, common: 'Ford, Lincoln, Mercury (F-150, Explorer)' },
  { group: '75',   ccaMin: 525, ccaMax: 700, ahMin: 50, ahMax: 60, rcMin: 90,  rcMax: 115, common: 'GM side-terminal' },
  { group: '78',   ccaMin: 600, ccaMax: 800, ahMin: 55, ahMax: 70, rcMin: 100, rcMax: 130, common: 'GM side-terminal (trucks)' },
  { group: '94R',  aka: ['H7', 'L4'], ccaMin: 750, ccaMax: 850, ahMin: 75, ahMax: 85, rcMin: 140, rcMax: 170, common: 'BMW, Audi, VW, Ford' },
  { group: '96R',  aka: ['H5'], ccaMin: 560, ccaMax: 640, ahMin: 50, ahMax: 60, rcMin: 85,  rcMax: 105, common: 'Ford, Chevy compacts' },
  { group: '121R', ccaMin: 350, ccaMax: 450, ahMin: 30, ahMax: 40, rcMin: 55,  rcMax: 70,  common: 'Small imports' },
];

export function findGroup(q: string): GroupSpec | null {
  const norm = q.trim().toUpperCase().replace(/\s+/g, '');
  return (
    BCI_GROUPS.find((g) => g.group.toUpperCase() === norm) ??
    BCI_GROUPS.find((g) => g.aka?.some((a) => a.toUpperCase() === norm)) ??
    null
  );
}

export function searchGroups(q: string): GroupSpec[] {
  const norm = q.trim().toUpperCase();
  if (!norm) return BCI_GROUPS;
  return BCI_GROUPS.filter(
    (g) =>
      g.group.toUpperCase().includes(norm) ||
      g.aka?.some((a) => a.toUpperCase().includes(norm)) ||
      g.common.toUpperCase().includes(norm)
  );
}

/* ------------------------------------------------------------------ *
 * Where a rating came from (plan B4.3, SOH-9)
 * ------------------------------------------------------------------ */

/**
 * Where batteries.rated_cca came from (B1.3's column, plan 4.4):
 *  - 'label': typed (or read from a code printed on the label) by someone
 *    holding the battery;
 *  - 'user': typed, without saying it came off the label;
 *  - 'catalog-midpoint': this file's group-size midpoint (groupDefaults);
 *  - 'barcode-title': parsed out of a retail listing's title (productLookup).
 * Health widens its band for the last two (bands.ts sohTerms, the
 * 'catalog-rating' term over the group's CCA range). The same four values as
 * src/db RatedCcaSource; a test pins that they agree.
 */
export type CcaSource = 'label' | 'user' | 'catalog-midpoint' | 'barcode-title';
export const CCA_SOURCES: readonly CcaSource[] = ['label', 'user', 'catalog-midpoint', 'barcode-title'];

/** The rating standards a label may state (batteries.rating_standard). */
export type RatingStandard = 'SAE' | 'EN' | 'DIN' | 'JIS';
export const RATING_STANDARD_CHOICES: readonly RatingStandard[] = ['SAE', 'EN', 'DIN', 'JIS'];

/** Midpoint defaults for prefilling a form from a group size; the CCA is a catalogue midpoint, and says so. */
export function groupDefaults(g: GroupSpec) {
  return {
    ratedCca: Math.round((g.ccaMin + g.ccaMax) / 2 / 25) * 25,
    ratedAh: Math.round((g.ahMin + g.ahMax) / 2),
    reserveCapacityMin: Math.round((g.rcMin + g.rcMax) / 2 / 5) * 5,
    ratedCcaSource: 'catalog-midpoint' as const satisfies CcaSource,
  };
}

/** The CCA field on the commissioning form: the text and where it came from (null = not recorded). */
export interface CcaField { text: string; source: CcaSource | null }

/** A value the person typed: 'label' when they say it is off the label, else 'user'; empty has no source. */
export function typedCca(text: string, fromLabel: boolean): CcaField {
  return { text, source: text.trim() ? (fromLabel ? 'label' : 'user') : null };
}

/**
 * Fill the field ONLY when it is empty (the evidence hierarchy: a number
 * somebody typed beats a remembered one, which beats a listing or a
 * catalogue midpoint), recording where the value came from.
 */
export function fillCca(f: CcaField, value: number | null | undefined, source: CcaSource | null): CcaField {
  if (f.text.trim() || value == null || !Number.isFinite(value) || value <= 0) return f;
  return { text: String(value), source };
}

/**
 * A group was picked (by hand or from a barcode): fill the CCA with its
 * midpoint when the field is empty OR holds another group's midpoint.
 *
 * ⚠️ A PREVIOUS GROUP'S DEFAULT IS NOT EVIDENCE (B4.3 review). With fill-once,
 * picking 24F then 94R kept 24F's 675 while the caption and the saved
 * group_size named 94R, and health then widened by 94R's spread around a
 * rating outside 94R's range. A typed, label, remembered (any other source,
 * including unrecorded) or listing value still wins.
 */
export function groupCca(f: CcaField, g: GroupSpec): CcaField {
  const d = groupDefaults(g);
  if (f.source === 'catalog-midpoint') return { text: String(d.ratedCca), source: d.ratedCcaSource };
  return fillCca(f, d.ratedCca, d.ratedCcaSource);
}

/** The "it is off the label" switch changed: a typed value follows it; a filled one keeps its source. */
export function relabelTyped(f: CcaField, fromLabel: boolean): CcaField {
  return f.source === 'label' || f.source === 'user' ? typedCca(f.text, fromLabel) : f;
}

/**
 * What commissioning saves: the field's number and its source; with nothing
 * in the field, the picked group's midpoint as 'catalog-midpoint'; else no
 * rating at all (D16: no rating, no grade). A number that does not parse to a
 * positive value is not a rating.
 */
export function ccaForSave(f: CcaField, group: GroupSpec | null): { rated_cca: number | null; rated_cca_source: CcaSource | null } {
  const n = f.text.trim() ? Number(f.text.trim()) : NaN;
  if (Number.isFinite(n) && n > 0) return { rated_cca: n, rated_cca_source: f.source };
  if (group) {
    const d = groupDefaults(group);
    return { rated_cca: d.ratedCca, rated_cca_source: d.ratedCcaSource };
  }
  return { rated_cca: null, rated_cca_source: null };
}

/** One sentence on the form saying where the rating came from. */
export function ccaSourceText(source: CcaSource | null, group: GroupSpec | null): string {
  switch (source) {
    case 'label': return 'From the label.';
    case 'user': return 'Typed in. If it is the number printed on the battery, say so above.';
    // ⚠️ WITH NO GROUP THERE IS NO SPREAD TO WIDEN BY: bands.ts sohTerms makes
    // the catalogue term unbounded, so health is withheld, not widened.
    case 'catalog-midpoint':
      return group
        ? `The middle of group ${group.group}'s typical ${group.ccaMin}–${group.ccaMax} CCA, not this battery's own rating: health gets a wider range until you type the label figure.`
        : 'A group-size midpoint, not this battery\'s own rating, and no group is picked: health is not shown until you type the label figure.';
    case 'barcode-title':
      return group
        ? `Read from the product listing's title, not the label: health gets a wider range (group ${group.group}'s spread) until you type the label figure.`
        : 'Read from the product listing\'s title, not the label, and no group is picked: health is not shown until you type the label figure or pick the group size.';
    default: return 'Where this rating came from was not recorded.';
  }
}

/* ------------------------------------------------------------------ *
 * Date codes
 * ------------------------------------------------------------------ */

export interface DateCodeGuess {
  month: number;      // 1-12
  year: number;       // full year
  confidence: 'likely' | 'possible';
  explanation: string;
}

/**
 * Decode the shipping/manufacture date code stamped or stuck on most batteries.
 *
 * The dominant North American convention is a letter for the month and a digit
 * for the year — A=January through L=December, with I skipped because it reads
 * as a 1. "C4" is therefore March 2024. Order varies by brand, so both are
 * tried, and the year digit is resolved to the most recent plausible year
 * (a battery on a shelf is not fifteen years old).
 *
 * This is a convention, not a standard. Some brands hot-stamp a different
 * scheme into the case, so the result is always offered as a suggestion the
 * user confirms rather than applied silently.
 */
export function decodeDateCode(raw: string, now = new Date()): DateCodeGuess[] {
  const s = raw.trim().toUpperCase();
  const out: DateCodeGuess[] = [];
  const MONTHS = 'ABCDEFGHJKL'; // note: no I

  const yearFrom = (digit: number): number => {
    const currentYear = now.getFullYear();
    const decade = Math.floor(currentYear / 10) * 10;
    let y = decade + digit;
    // A code cannot be from the future; roll back a decade if it looks ahead.
    if (y > currentYear) y -= 10;
    return y;
  };

  const push = (letter: string, digit: string, confidence: DateCodeGuess['confidence'], how: string) => {
    const mi = MONTHS.indexOf(letter);
    if (mi < 0) return;
    const d = Number(digit);
    if (Number.isNaN(d)) return;
    const year = yearFrom(d);
    const month = mi + 1;
    if (out.some((o) => o.month === month && o.year === year)) return;
    out.push({
      month, year, confidence,
      explanation: `${how}: ${letter} = ${new Date(2000, mi, 1).toLocaleString('en', { month: 'long' })}, ${digit} = ${year}`,
    });
  };

  // Letter-then-digit anywhere in the string, e.g. "C4", "SC4", "12/C4".
  const ld = s.match(/([A-L])\s*[-/]?\s*(\d)(?!\d)/);
  if (ld) push(ld[1], ld[2], 'likely', 'Letter-month then year digit');

  // Digit-then-letter, used by some brands.
  const dl = s.match(/(\d)\s*[-/]?\s*([A-L])(?![A-Z])/);
  if (dl) push(dl[2], dl[1], 'possible', 'Year digit then letter-month');

  // Explicit MM/YY or MM/YYYY.
  const numeric = s.match(/\b(0?[1-9]|1[0-2])[-/](\d{2,4})\b/);
  if (numeric) {
    const m = Number(numeric[1]);
    let y = Number(numeric[2]);
    if (y < 100) y += y > 70 ? 1900 : 2000;
    if (y <= now.getFullYear() && y > 1990) {
      out.unshift({ month: m, year: y, confidence: 'likely', explanation: `Printed date ${m}/${y}` });
    }
  }

  return out;
}

export function dateCodeToEpoch(g: DateCodeGuess): number {
  return Math.floor(new Date(g.year, g.month - 1, 1).getTime() / 1000);
}

/* ------------------------------------------------------------------ *
 * Barcode interpretation
 * ------------------------------------------------------------------ */

export interface BarcodeReading {
  raw: string;
  symbology: string;
  /** What we could actually infer, honestly labelled. */
  partNumber: string | null;
  groupSize: string | null;
  cca: number | null;
  dateCodes: DateCodeGuess[];
  /** Plain-English note shown to the user about what the scan did and did not yield. */
  note: string;
}

/**
 * Find a BCI group inside a manufacturer part number.
 *
 * ⚠️ THE OLD PATTERN WAS A SINGLE REGEX ENDING IN \b, AND THAT BOUNDARY IS WHY
 * IT MISSED WHOLE BRANDS. ACDelco writes the chemistry straight onto the group
 * with no separator - "94RAGM" is a group 94R AGM battery - and \b demands a
 * non-word character after the token, so the match failed and the scan yielded
 * nothing for a code that names its group in the first three characters.
 * Optima was missed for a different reason: its D-series ("D35") prefixes the
 * group rather than suffixing it.
 *
 * Ordered most-certain first. A separator-delimited chunk that IS a group is
 * better evidence than a group-shaped substring found inside a longer run.
 */
function groupFromPartNumber(s: string): GroupSpec | null {
  // 1. Delimited chunks: "MTP-65", "H6-DLG", "ES-51R".
  for (const chunk of s.split(/[^A-Z0-9]+/)) {
    if (!chunk) continue;
    const g = findGroup(chunk);
    if (g) return g;
  }
  // 2. Optima's D-series prefixes the group: D34, D35, D51R.
  const optima = s.match(/\bD(\d{2,3}R?)\b/);
  if (optima) {
    const g = findGroup(optima[1]);
    if (g) return g;
  }
  // 3. A group glued to a chemistry suffix: "94RAGM", "48AGM", "65N".
  //    The suffix is optional so this still covers the plain delimited case.
  const glued = s.match(/\b(\d{2,3}R?|H[4-9]|L[1-6])(?:AGM|AGX|MF|HD|DT|T|N|P|S)?\b/);
  if (glued) {
    const g = findGroup(glued[1]);
    if (g) return g;
  }
  return null;
}

/**
 * Best-effort interpretation of a scanned label.
 *
 * A UPC/EAN on a battery is a retail SKU: 12 or 13 digits that identify the
 * product to a till, with no specification data encoded. We say so rather than
 * inventing a lookup. Code 128 / Code 39 labels sometimes carry a manufacturer
 * part number that embeds the group size, so those are worth pattern-matching.
 */
export function interpretBarcode(raw: string, symbology: string): BarcodeReading {
  const s = raw.trim().toUpperCase();
  const base: BarcodeReading = {
    raw, symbology, partNumber: null, groupSize: null, cca: null,
    dateCodes: decodeDateCode(s),
    note: '',
  };

  const isUpc = /^\d{12,13}$/.test(s) || /^(upc|ean)/i.test(symbology);
  if (isUpc) {
    return {
      ...base,
      note: 'That is a retail product code. It identifies the battery at a till but does not carry its specifications, so the details below need to come off the printed label.',
    };
  }

  const group = groupFromPartNumber(s);

  // Some labels carry the CCA outright.
  const ccaMatch = s.match(/\b(\d{3,4})\s*CCA\b/) ?? s.match(/\bCCA\s*(\d{3,4})\b/);
  // ⚠️ MOTORCRAFT ENCODES THE RATING STRUCTURALLY, SO READING IT IS NOT A GUESS.
  // Their part numbers are BXT-<group>-<CCA> ("BXT-65-650"), a documented
  // scheme. That is the only trailing number in this file taken as a rating: a
  // bare 3-4 digit run elsewhere in a part number is just as likely to be a
  // case code, and a WRONG CCA is worse than none - state of health and
  // end-of-life are both derived from it, so a bad value does not look like a
  // bad value, it looks like a failing battery.
  const motorcraft = s.match(/\bBX[TA]-?(?:\d{2,3}R?|H\d)-?(\d{3,4})\b/);

  const out: BarcodeReading = {
    ...base,
    partNumber: s.length >= 4 && s.length <= 32 ? s : null,
    groupSize: group?.group ?? null,
    cca: ccaMatch ? Number(ccaMatch[1]) : motorcraft ? Number(motorcraft[1]) : null,
  };

  out.note = group
    ? `Read as group ${group.group}. Typical for that size is ${group.ccaMin}–${group.ccaMax} CCA — confirm against the number printed on the label.`
    : 'Scanned successfully, but the code does not encode the battery specifications. Enter them from the label below — the group size and CCA are printed on the top or front.';

  return out;
}
