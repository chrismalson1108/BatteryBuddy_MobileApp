/**
 * Parsed against REAL listings pulled from the UPC database on 2026-09-25, not
 * invented strings. The two Anlibatt titles are the interesting ones: they put
 * the nominal system voltage, the capacity and the reserve capacity in one run
 * ("12V 70Ah 120RC"), which is exactly where a naive parser reports a 12 Ah
 * car battery.
 */
// barcodeLookup imports the Supabase client, which imports a native module.
// The mapper under test is pure; the client is never touched here.
jest.mock('../src/lib/supabase', () => ({ supabase: () => null }));

import { parseBatteryFacts, hasFacts } from '../src/domain/productLookup';
import { catalogRowToLookup } from '../src/lib/barcodeLookup';
import { Chemistry } from '../src/device/contract';

test('EverStart Maxx — group only, and the N suffix survives', () => {
  const f = parseBatteryFacts(
    'EverStart Maxx Lead Acid Automotive Battery, Group 65n '
    + 'EverStart Maxx Lead Acid Automotive Battery, Group Size 65N',
    'EverStart Maxx',
  );
  expect(f.groupSize).toBe('65N');
  expect(f.chemistry).toBe(Chemistry.Flooded);
  expect(f.brand).toBe('EverStart Maxx');
  expect(f.cca).toBeNull();
});

test('Anlibatt — full spec, and 12V is not mistaken for capacity', () => {
  const f = parseBatteryFacts(
    'Anlibatt Car Start Stop Battery Group Size 65 750CCA AGM Maintenance Free '
    + '12V 70Ah 120RC Rechargeable High Performance Battery',
    'ANLIBATT',
  );
  expect(f.groupSize).toBe('65');
  expect(f.cca).toBe(750);
  expect(f.ah).toBe(70);          // not 12
  expect(f.reserveMin).toBe(120);
  expect(f.chemistry).toBe(Chemistry.AGM);
});

test('a reversed-terminal size keeps its letter', () => {
  expect(parseBatteryFacts('Battery Group Size 24F 700 CCA').groupSize).toBe('24F');
  expect(parseBatteryFacts('Group 51R AGM').groupSize).toBe('51R');
});

test('EFB is not reported as flooded', () => {
  expect(parseBatteryFacts('EFB Start Stop Battery Group 48').chemistry).toBe(Chemistry.EFB);
  expect(parseBatteryFacts('Enhanced Flooded Battery Group 48').chemistry).toBe(Chemistry.EFB);
});

describe('nothing implausible is accepted', () => {
  test('a 12 Ah reading is refused as out of range', () => {
    expect(parseBatteryFacts('12V Battery').ah).toBeNull();
  });
  test('a four-figure Ah is refused', () => {
    expect(parseBatteryFacts('Battery 5000Ah').ah).toBeNull();
  });
  test('a CCA below the plausible floor is refused', () => {
    expect(parseBatteryFacts('Battery 050 CCA').cca).toBeNull();
  });
});

test('a non-battery listing yields nothing rather than guessing', () => {
  const f = parseBatteryFacts(
    'Premier 120042LF Lavatory Sanibel Faucet Double Handle; Chrome', 'Premier',
  );
  expect(hasFacts(f)).toBe(false);
  expect(f.groupSize).toBeNull();
  expect(f.cca).toBeNull();
  expect(f.ah).toBeNull();
});

describe('the shared catalog is validated on the way in (W1-078)', () => {
  // Any authenticated client - and every install signs in anonymously - can
  // insert a battery_catalog row with chemistry = 7. Applied to a battery and
  // saved, that value used to reach OCV_TABLE[7] and crash the fleet render.
  // The mapper refuses it here; chemistry.ts refuses it again at the bottom.
  const row = {
    brand: 'Anlibatt', title: 'AGM 65', group_size: '65', rated_cca: 750, rated_ah: 70,
    reserve_min: 120, chemistry: 7, found_specs: true,
  };
  test('a chemistry outside 0-3 maps to null, the other facts survive', () => {
    const r = catalogRowToLookup(row);
    expect(r.chemistry).toBeNull();
    expect(r.cca).toBe(750);
    expect(r.source).toBe('catalog');
    expect(r.foundSpecs).toBe(true);
  });
  test('a valid chemistry is kept, a missing one is null', () => {
    expect(catalogRowToLookup({ ...row, chemistry: 1 }).chemistry).toBe(Chemistry.AGM);
    expect(catalogRowToLookup({ ...row, chemistry: null }).chemistry).toBeNull();
    expect(catalogRowToLookup({ ...row, chemistry: '1' }).chemistry).toBeNull();
    expect(catalogRowToLookup({ ...row, chemistry: 1.5 }).chemistry).toBeNull();
  });
});
