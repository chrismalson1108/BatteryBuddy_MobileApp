/**
 * OPEN_WORK E38: the zero decision every surface shares (domain/zeroState.ts boardZeroState), pinned rule by rule on
 * the Silverback Corolla's real calibration snapshots (board 1c8f5733ce4a, zeroed at 27 °C on 2026-11-10: board stamp
 * 1794351923, first zeroed read 1794358189), and carried through the drive band (tripParkData.offsetCalFrom ->
 * tripBands), the charge inputs' calibration (boardChargeCal, fleetCharge) and the export README.
 *
 * The screens are __tests__/zeroedFromSnapshots.screens.test.tsx.
 */
import { rowToCrank, type CrankRow } from '../src/db';
import { buildExport, type ExportInput } from '../src/domain/exportBuilder';
import { DEFAULT_SELECTION, type ExportSelection } from '../src/domain/exportSelection';
import { chargeCalFromSnapshots } from '../src/domain/socCharge';
import { tripBands, type TripBands } from '../src/domain/tripBands';
import { deriveTrips, type LogPoint } from '../src/domain/trips';
import { boardChargeCal, boardZeroState } from '../src/domain/zeroState';
import { offsetCalFrom } from '../src/lib/tripParkData';

const FX = require('./fixtures/corollaZero_1c8f5733ce4a_2026-11-10.json') as {
  header: { device: string };
  samples: [number, number, number, number | null, number | null][];
  cranks: Record<string, any>[];
  calibration: Record<string, any>[];
};
const DEV = FX.header.device;
const SNAPS = FX.calibration.map((c) => ({ ...c, device_id: DEV })) as any[];
const ZEROED_ONLY = SNAPS.filter((c) => c.zeroed === 1);
/** The first read of the unbroken zeroed run (calibrated_at 1794351923 is earlier, so the read is the latest bound). */
const ZERO_RUN_S = 1794358189;
/** The crank that started the 19:36 CST drive. */
const START_S = 1794360978;

describe('boardZeroState: the rule', () => {
  test('1, 3: snapshots decide; NULL, undefined and 1 locally all give the same zero, from the run\'s first read', () => {
    const want = { zeroed: true, zeroedAtS: ZERO_RUN_S, basis: 'snapshots' };
    expect(boardZeroState(SNAPS, null)).toEqual(want);
    expect(boardZeroState(SNAPS, undefined)).toEqual(want);
    expect(boardZeroState(SNAPS, 1)).toEqual(want);
    expect(boardZeroState(SNAPS, true)).toEqual(want);
    // The snapshots in any order.
    expect(boardZeroState([...SNAPS].reverse(), null)).toEqual(want);
  });

  test('5: a local 0 that an older unzeroed read accounts for is older than the zero, so the snapshots win', () => {
    // The series holds the 17:37 and 23:05 unzeroed reads before the zero: a phone that read the board then and
    // has not connected since.
    expect(SNAPS.some((c) => c.zeroed === 0 && c.read_at < ZERO_RUN_S)).toBe(true);
    expect(boardZeroState(SNAPS, 0)).toEqual({ zeroed: true, zeroedAtS: ZERO_RUN_S, basis: 'snapshots' });
    expect(boardZeroState(SNAPS, false).zeroed).toBe(true);
  });

  test('5: a local 0 no recorded read accounts for cannot be placed in time: unzeroed (the wider side)', () => {
    expect(boardZeroState(ZEROED_ONLY, 0)).toEqual({ zeroed: false, zeroedAtS: null, basis: 'local-unplaced' });
    // The same snapshots with no local 0 are zeroed: only the unplaced 0 refuses them.
    expect(boardZeroState(ZEROED_ONLY, null).zeroed).toBe(true);
    expect(boardZeroState(ZEROED_ONLY, 1).zeroed).toBe(true);
  });

  test('4: snapshots that end unzeroed (a zero since cleared) are never overridden by a local 1', () => {
    const cleared = [...SNAPS, { ...SNAPS[SNAPS.length - 1], read_at: 1794500000, zeroed: 0, zero_temp_c: null, calibrated_at: 0 }];
    for (const local of [null, 0, 1] as const) {
      expect(boardZeroState(cleared, local)).toEqual({ zeroed: false, zeroedAtS: null, basis: 'snapshots' });
    }
  });

  test('2: no snapshots - this phone\'s own read, a zero with no time unless the caller gives `now`', () => {
    expect(boardZeroState([], null)).toEqual({ zeroed: false, zeroedAtS: null, basis: 'unknown' });
    expect(boardZeroState(null, undefined)).toEqual({ zeroed: false, zeroedAtS: null, basis: 'unknown' });
    expect(boardZeroState([], 0)).toEqual({ zeroed: false, zeroedAtS: null, basis: 'local' });
    expect(boardZeroState([], 1)).toEqual({ zeroed: true, zeroedAtS: null, basis: 'local' });
    expect(boardZeroState([], 1, { nowS: 1794400000 })).toEqual({ zeroed: true, zeroedAtS: 1794400000, basis: 'local' });
  });
});

describe('boardChargeCal: the calibration the charge figures and the bands take', () => {
  test('with snapshots it is chargeCalFromSnapshots, the zero decided by boardZeroState', () => {
    const plain = chargeCalFromSnapshots(SNAPS, DEV);
    expect(boardChargeCal(SNAPS, null, DEV)).toEqual(plain);
    expect(boardChargeCal(SNAPS, 1, DEV)).toEqual(plain);
    expect(boardChargeCal(SNAPS, 0, DEV)).toEqual(plain);
    expect(boardChargeCal(ZEROED_ONLY, 0, DEV)).toEqual({ ...chargeCalFromSnapshots(ZEROED_ONLY, DEV), zeroed: false, zeroedAtS: null });
  });

  test('with none it is what fleetCharge built from devices.zeroed before (zeroed from now at the latest)', () => {
    const nowS = 1794400000;
    for (const z of [1, 0, null] as const) {
      expect(boardChargeCal([], z, DEV, { nowS })).toEqual({ deviceId: DEV, zeroed: z === 1, zeroedAtS: z === 1 ? nowS : null });
    }
  });
});

describe('the 19:36 drive is banded the same whatever this phone\'s flag, under the calibration it was measured under', () => {
  const log: LogPoint[] = FX.samples.map(([epoch_s, volts, amps, temp_c, soc]) => ({ epoch_s, volts, amps, temp_c, soc } as LogPoint));
  const cranks = FX.cranks.map((c) => rowToCrank({ ...c, device_id: DEV, battery_id: null } as CrankRow));
  const drive = deriveTrips(DEV, log, cranks, { shuntMicroOhm: 100 }).find((t) => Math.abs(t.startedAt - START_S) <= 120)!;
  const rows = log.filter((p) => p.epoch_s >= drive.startedAt && p.epoch_s <= drive.endedAt);
  const band = (snaps: any[], local: number | null | undefined): TripBands =>
    tripBands(drive, rows, offsetCalFrom(snaps, DEV, local).cal, { tempValidAt: () => true });

  test('NULL, 1 and an older 0 give one band: zeroed, and the net clears it (gained)', () => {
    expect(drive).toBeDefined();
    const ref = band(SNAPS, 1);
    expect(ref.calApplied.zeroed).toBe(true);
    expect(ref.calApplied.zeroTempC).toBe(27);
    expect(ref.netVerdict).toBe('in');
    expect(ref.net.caps).not.toContain('unzeroed-current');
    for (const local of [null, undefined, 0]) expect(band(SNAPS, local)).toEqual(ref);
  });

  test('a local 0 no read accounts for, or no snapshots at all: unzeroed, no direction', () => {
    for (const b of [band(ZEROED_ONLY, 0), band([], null), band([], 1)]) {
      expect(b.calApplied.zeroed === true).toBe(false);   // false, or undefined: the unknown board with no snapshot
      expect(b.net.caps).toContain('unzeroed-current');
      expect(b.netVerdict).toBe('unknown');
    }
  });

  test('snapshots that say zeroed only after the drive leave the drive unzeroed, on every phone', () => {
    const after = drive.endedAt + 3600;
    const late = SNAPS.map((c, i) => (c.zeroed === 1 ? { ...c, read_at: after + i * 60, calibrated_at: after - 60 } : c));
    for (const local of [null, 0, 1]) {
      const b = band(late, local);
      expect(b.calApplied.zeroed).toBe(false);
      expect(b.netVerdict).toBe('unknown');
    }
  });
});

describe('the export README on a phone that never connected (devices.zeroed NULL)', () => {
  const all: ExportSelection = { ...DEFAULT_SELECTION, kinds: ['vehicles', 'batteries', 'samples'] };
  const readme = (zeroed: number | null, calibration: any[]) => {
    const d: ExportInput = {
      generatedAt: new Date('2026-11-11T16:00:00Z'), appVersion: 'test',
      vehicles: [{ id: 'v1', name: 'Silverback Corolla', make: 'Toyota', model: 'Corolla', year: null, vin: null, plate: null, archived_at: null }],
      batteries: [{ id: 'b1', vehicle_id: 'v1', chemistry: 1, rated_cca: 680, rated_ah: 50, group_size: null, brand: null, installed_at: 1762016400, baseline_resistance: null }],
      devices: [{ device_id: DEV, vehicle_id: 'v1', firmware: '0.46.0', transport: 'ble', zeroed }],
      cranks: {}, waveforms: {}, ocv: {}, samples: {}, rollups: {}, estimator: {}, alerts: [],
      calibration: { [DEV]: calibration },
    } as unknown as ExportInput;
    const e = buildExport(all, d).find((x) => x.name === 'README.txt')!;
    return new TextDecoder().decode(e.data);
  };

  test('the calibration.csv records the zero, so the README does too: no "CURRENT NOT ZEROED (zero state never read)"', () => {
    const r = readme(null, SNAPS);
    expect(r).not.toContain('CURRENT NOT ZEROED');
    expect(r).not.toContain('zero state never read');
    expect(r).toContain(`CURRENT ZEROED - device ${DEV}:`);
    expect(r).toContain('Zeroed at 27 °C');
    // The phone that read the board says the same.
    expect(readme(1, SNAPS)).toBe(r);
  });

  test('an unplaced local 0: not zeroed, and the newest read\'s zero is named as not credited', () => {
    const r = readme(0, ZEROED_ONLY);
    expect(r).toContain(`CURRENT NOT ZEROED - device ${DEV}:`);
    expect(r).not.toContain('zero state never read');
    expect(r).toContain('never been zeroed');
  });

  test('no snapshots and NULL: unzeroed, and the state never read, as before', () => {
    expect(readme(null, [])).toContain(`CURRENT NOT ZEROED - device ${DEV} (zero state never read):`);
  });
});
