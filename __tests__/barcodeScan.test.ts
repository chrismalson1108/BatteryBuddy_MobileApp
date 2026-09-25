/**
 * What a scanned battery label actually yields.
 *
 * ⚠️ THE POINT OF THESE CASES IS THE NEGATIVE ONES AS MUCH AS THE POSITIVE. A
 * retail UPC carries no specification data and must keep reporting nothing -
 * the temptation in a battery app is to invent a lookup, and a fabricated CCA
 * does not look like a bad number, it looks like a failing battery, because
 * state of health and end-of-life are both derived from it.
 */
import { interpretBarcode } from '../src/domain/batteryCatalog';

describe('group size recovered from real part numbers', () => {
  const HITS: [string, string, string][] = [
    ['MTP-65',        'code128', '65'],   // Interstate
    ['H6-DLG',        'code39',  '48'],   // Duralast AGM (H6 == group 48)
    ['ES-51R',        'code128', '51R'],  // EverStart
    ['BXT-65-650',    'code128', '65'],   // Motorcraft
    ['35-AGM 640CCA', 'code128', '35'],
    // Regressions: these three returned null before the matcher was split up.
    ['94RAGM',        'code128', '94R'],  // ACDelco — suffix glued to the group
    ['D35',           'code39',  '35'],   // Optima — group is a D-prefix
    ['48AGM',         'code128', '48'],
  ];
  test.each(HITS)('%s -> group %s', (raw, sym, group) => {
    expect(interpretBarcode(raw, sym).groupSize).toBe(group);
  });
});

describe('nothing is invented', () => {
  test('a retail UPC yields no group and no CCA', () => {
    const r = interpretBarcode('048243100651', 'upc_a');
    expect(r.groupSize).toBeNull();
    expect(r.cca).toBeNull();
    expect(r.note).toMatch(/retail product code/i);
  });

  test('a bare 4-digit part number is not split into a group', () => {
    // NAPA's 8465: the last two digits happen to be the group, but nothing in
    // the code says so, and guessing would be indistinguishable from knowing.
    expect(interpretBarcode('8465', 'code39').groupSize).toBeNull();
  });

  test('a trailing number is not read as CCA unless the scheme defines it', () => {
    // LN3-H6-800: 800 is probably the CCA, but no documented scheme says so.
    const r = interpretBarcode('LN3-H6-800', 'code128');
    expect(r.groupSize).toBe('48');
    expect(r.cca).toBeNull();
  });
});

describe('CCA is read only where it is stated or structural', () => {
  test('literal CCA on the label', () => {
    expect(interpretBarcode('35-AGM 640CCA', 'code128').cca).toBe(640);
  });
  test("Motorcraft's BXT-<group>-<CCA> scheme", () => {
    expect(interpretBarcode('BXT-65-650', 'code128').cca).toBe(650);
  });
});
