/**
 * B4.3 (SOH-9): commissioning records WHERE the CCA rating came from.
 *
 * batteries.rated_cca_source (B1.3) is what lets the health band widen for a
 * rating that is not the battery's own (bands.ts sohTerms adds the
 * 'catalog-rating' term for 'catalog-midpoint' and 'barcode-title'). Before
 * B4.3 nothing wrote it, so a catalogue midpoint was graded as if it were the
 * label. The rendered flow (pick a group, save, read the row back) is in
 * screensDiag.smoke.test.tsx; these are the pure rules and the consumer.
 *
 * Universality: every BCI group in the catalogue (350-950 CCA, 30-105 Ah) is
 * swept; there is no real-data pin here (both real batteries were typed in
 * before the column existed, so their source is NULL = not recorded).
 */
import * as DB from '../src/db';
import {
  BCI_GROUPS, CCA_SOURCES, RATING_STANDARD_CHOICES, ccaForSave, ccaSourceText, fillCca, groupDefaults, relabelTyped,
  typedCca, type CcaField,
} from '../src/domain/batteryCatalog';
import { listingCcaSource, parseBatteryFacts, LISTING_CCA_SOURCE } from '../src/domain/productLookup';
import { sohTerms } from '../src/domain/bands';
import { Chemistry } from '../src/device/contract';

jest.mock('expo-sqlite', () => require('../test-utils/expoSqliteShim'));

describe('the four sources and the four standards are the database\'s', () => {
  test('CCA_SOURCES and RATING_STANDARD_CHOICES equal src/db\'s enums (the cloud CHECKs the same sets)', () => {
    expect([...CCA_SOURCES]).toEqual([...DB.RATED_CCA_SOURCES]);
    expect([...RATING_STANDARD_CHOICES]).toEqual([...DB.RATING_STANDARDS]);
  });
});

describe('groupDefaults sets catalog-midpoint (plan B4.3)', () => {
  test.each(BCI_GROUPS.map((g) => [g.group, g] as const))('group %s', (_n, g) => {
    const d = groupDefaults(g);
    expect(d.ratedCcaSource).toBe('catalog-midpoint');
    expect(d.ratedCca).toBeGreaterThanOrEqual(g.ccaMin - 25);
    expect(d.ratedCca).toBeLessThanOrEqual(g.ccaMax + 25);
  });
});

describe('productLookup sets barcode-title', () => {
  test('a listing that states a CCA is a barcode-title rating; one that does not gives none', () => {
    const f = parseBatteryFacts('Anlibatt Car Start Stop Battery Group Size 65 750CCA AGM 12V 70Ah 120RC');
    expect(f.cca).toBe(750);
    expect(listingCcaSource(f)).toBe('barcode-title');
    expect(LISTING_CCA_SOURCE).toBe('barcode-title');
    expect(listingCcaSource(parseBatteryFacts('EverStart Maxx Lead Acid Automotive Battery, Group 65n'))).toBeNull();
    expect(listingCcaSource({ cca: 0 })).toBeNull();
  });
});

describe('the CCA field carries its source', () => {
  const empty: CcaField = { text: '', source: null };
  test('typed: label when said so, user otherwise; empty has no source', () => {
    expect(typedCca('640', true)).toEqual({ text: '640', source: 'label' });
    expect(typedCca('640', false)).toEqual({ text: '640', source: 'user' });
    expect(typedCca('  ', true)).toEqual({ text: '  ', source: null });
  });
  test('a fill only lands in an empty field (the evidence hierarchy)', () => {
    expect(fillCca(empty, 700, 'catalog-midpoint')).toEqual({ text: '700', source: 'catalog-midpoint' });
    const typed = typedCca('640', true);
    expect(fillCca(typed, 700, 'catalog-midpoint')).toBe(typed);
    expect(fillCca(empty, null, 'barcode-title')).toBe(empty);
    expect(fillCca(empty, 0, 'barcode-title')).toBe(empty);
  });
  test('the label switch moves a typed value, never a filled one', () => {
    expect(relabelTyped(typedCca('640', false), true).source).toBe('label');
    expect(relabelTyped({ text: '700', source: 'catalog-midpoint' }, true).source).toBe('catalog-midpoint');
    expect(relabelTyped({ text: '700', source: 'barcode-title' }, false).source).toBe('barcode-title');
  });
  test('editing a group default by hand makes it the person\'s', () => {
    const g = BCI_GROUPS.find((x) => x.group === '65')!;
    let f = fillCca(empty, groupDefaults(g).ratedCca, 'catalog-midpoint');
    expect(f.source).toBe('catalog-midpoint');
    f = typedCca('750', true);
    expect(ccaForSave(f, g)).toEqual({ rated_cca: 750, rated_cca_source: 'label' });
  });
  test('saving: the field, else the group midpoint as catalog-midpoint, else no rating', () => {
    const g = BCI_GROUPS.find((x) => x.group === '24F')!;
    expect(ccaForSave(empty, g)).toEqual({ rated_cca: groupDefaults(g).ratedCca, rated_cca_source: 'catalog-midpoint' });
    expect(ccaForSave(empty, null)).toEqual({ rated_cca: null, rated_cca_source: null });
    expect(ccaForSave({ text: 'abc', source: 'user' }, null)).toEqual({ rated_cca: null, rated_cca_source: null });
    // An unedited stored rating keeps its (unrecorded) source rather than being relabelled.
    expect(ccaForSave({ text: '640', source: null }, null)).toEqual({ rated_cca: 640, rated_cca_source: null });
  });
  test('the form says plainly when the rating is not the battery\'s own', () => {
    const g = BCI_GROUPS.find((x) => x.group === '65')!;
    expect(ccaSourceText('catalog-midpoint', g)).toContain('650–950 CCA');
    expect(ccaSourceText('catalog-midpoint', g)).toContain('wider range');
    expect(ccaSourceText('barcode-title', null)).toContain('product listing');
    expect(ccaSourceText('label', null)).toBe('From the label.');
    expect(ccaSourceText(null, null)).toContain('not recorded');
  });
});

describe('the consumer: a catalogue rating widens health by the group\'s own spread (bands.ts, B3.3)', () => {
  // Universality over every group: the widening is (ccaMax - ccaMin)/(ccaMax + ccaMin) of the value,
  // and a label rating gets none. This is what recording the source buys.
  test.each(BCI_GROUPS.map((g) => [g.group, g] as const))('group %s', (_n, g) => {
    const args = {
      precisionLo: 0.64, precisionHi: 0.67, value: 0.655, basis: 'rated' as const, chem: Chemistry.Flooded,
      crankTemps: [25, 26, 27], ratedCca: groupDefaults(g).ratedCca, ratedAh: groupDefaults(g).ratedAh,
      groupRange: { ccaMin: g.ccaMin, ccaMax: g.ccaMax },
    };
    const cat = sohTerms({ ...args, ratedCcaSource: groupDefaults(g).ratedCcaSource }).terms.find((t) => t.id === 'catalog-rating');
    const lab = sohTerms({ ...args, ratedCcaSource: 'label' }).terms.find((t) => t.id === 'catalog-rating');
    const frac = (g.ccaMax - g.ccaMin) / (g.ccaMax + g.ccaMin);
    expect(cat?.lo).toBeCloseTo(frac * 0.655 * 100, 9);
    expect(lab).toBeUndefined();
  });
});

describe('the database round trip', () => {
  test('createBattery stores the source and the standard; an unknown value is refused at the door', async () => {
    const vid = await DB.createVehicle({ name: 'B43 rating source' });
    const g = BCI_GROUPS.find((x) => x.group === '48')!;
    const r = ccaForSave({ text: '', source: null }, g);
    const bid = await DB.createBattery({ vehicle_id: vid, chemistry: Chemistry.Flooded, ...r, rating_standard: 'EN' });
    const row = (await DB.batteryHistory(vid)).find((b) => b.id === bid)!;
    expect(row.rated_cca_source).toBe('catalog-midpoint');
    expect(row.rated_cca).toBe(groupDefaults(g).ratedCca);
    expect(row.rating_standard).toBe('EN');
    await expect(DB.createBattery({ vehicle_id: vid, rated_cca_source: 'guess' as any })).rejects.toThrow(/rated_cca_source/);
  });
});
