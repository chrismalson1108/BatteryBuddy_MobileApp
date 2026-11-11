/**
 * OPEN_WORK E38, ship-gate review 119-1: A FORCED ZERO IS NOT A ZERO.
 *
 * device_calibration.zero_forced (Config byte 28 bit 4, firmware 0.34+) says the stored zero was forced past the
 * amplifier-offset band, with no usable board temperature, or by the Developer Mode bench override. The app's own
 * Diagnostics row calls it a zero that "may hold real current" (tone bad), but chargeCalFromSnapshots and boardZeroState
 * counted it as zeroed, and with #119 that narrowed band reached every phone.
 *
 * The rule (socCharge.snapshotZeroed, documented in domain/zeroState.ts rule 6): a snapshot reports a zero only when it
 * says zeroed AND not forced; a run whose newest snapshot is a forced zero is unzeroed; a forced snapshot ends a run, so a
 * real zero after one is zeroed from ITS first read; NULL zero_forced is "not reported", never "forced".
 *
 * Real rows, read-only from production on 2026-11-11 (fixtures/cfaeForcedZero_1c8f5733cfae_2026-11-11.json): Luke's v2.2
 * board 1c8f5733cfae, every Config snapshot it has ever recorded - a forced zero at 16 C since 2026-11-08 13:00 CST that
 * reads about +125 mA parked - and the logs of four drives. The Corolla's board 1c8f5733ce4a (real, unforced zero at
 * 27 C, fixtures/corollaZero_*) must stay zeroed. Where a case needs a series the real board never made (a real zero after
 * a forced one at the SAME temperature), it is built from the board's own rows and says so.
 *
 * The consumers that decide "zeroed" without going through zeroState (the export's per-row band, the README) are here;
 * the screens are __tests__/zeroedFromSnapshots.screens.test.tsx, and earlier-board history and Diagnostics'
 * disconnected fallback are __tests__/zeroStateConsumers.test.tsx.
 */
import { rowToCrank, type CrankRow } from '../src/db';
import { buildExport, type ExportInput } from '../src/domain/exportBuilder';
import { DEFAULT_SELECTION, type ExportSelection } from '../src/domain/exportSelection';
import { calForWindow, chargeCalFromSnapshots, snapshotZeroed, snapshotZeroForced } from '../src/domain/socCharge';
import { tripBands, tripCalAt, type TripBands } from '../src/domain/tripBands';
import { deriveTrips, type LogPoint } from '../src/domain/trips';
import { boardChargeCal, boardZeroState } from '../src/domain/zeroState';
import { offsetCalFrom } from '../src/lib/tripParkData';

const CFAE = require('./fixtures/cfaeForcedZero_1c8f5733cfae_2026-11-11.json') as {
  header: { device: string };
  calibration: Record<string, any>[];
  drives: { startedAt: number; endedAt: number; samples: [number, number, number, number | null, number | null][]; cranks: Record<string, any>[] }[];
};
const COROLLA = require('./fixtures/corollaZero_1c8f5733ce4a_2026-11-10.json') as {
  header: { device: string };
  samples: [number, number, number, number | null, number | null][];
  cranks: Record<string, any>[];
  calibration: Record<string, any>[];
};

/** A snapshot as a phone stores it (SQLite 0/1; the cloud's booleans become 1/0, a NULL stays NULL). */
const stored = (c: Record<string, any>, device: string) => {
  const b = (v: unknown) => (v == null ? null : v ? 1 : 0);
  return { ...c, device_id: device, volts_calibrated: b(c.volts_calibrated), zeroed: b(c.zeroed), crc_proven: b(c.crc_proven),
    crc_enforced: b(c.crc_enforced), shunt_verified: b(c.shunt_verified), zero_forced: b(c.zero_forced), self_current_set: b(c.self_current_set) };
};
const DEV = CFAE.header.device;
const SNAPS = CFAE.calibration.map((c) => stored(c, DEV)) as any[];
const COR_DEV = COROLLA.header.device;
const COR_SNAPS = COROLLA.calibration.map((c) => stored(c, COR_DEV)) as any[];

/** cfae's forced zero at 16 C: the first read of the run that is still the board's zero (2026-11-08 13:00 CST). */
const FORCED_16C_S = 1794164412;
/** cfae's one real zero, 2026-11-05 15:15 CST: first and last read of the unforced run (30 C), then forced again at 16:14. */
const REAL_ZERO_FIRST_S = 1793913311;
const REAL_ZERO_LAST_S = 1793914152;
const FORCED_AGAIN_S = 1793916894;
/** The same snapshots with the forced bit cleared: the zero as the app read it before this review. NOT a board state - a counterfactual. */
const asBefore = (snaps: any[]) => snaps.map((c) => ({ ...c, zero_forced: 0 }));

describe('the fixture is what the rule is about (not vacuous)', () => {
  test('cfae: forced zero at 16 C from 11-08 13:00 CST to the newest read, one unforced run at 30 C before it', () => {
    const newest = SNAPS[SNAPS.length - 1];
    expect(newest).toMatchObject({ zeroed: 1, zero_forced: 1, zero_temp_c: 16 });
    const since = SNAPS.filter((c) => c.read_at >= FORCED_16C_S);
    expect(since.length).toBeGreaterThan(20);
    expect(since.every((c) => c.zeroed === 1 && c.zero_forced === 1 && c.zero_temp_c === 16 && c.calibrated_at === 1794163005)).toBe(true);
    const real = SNAPS.filter((c) => c.zeroed === 1 && c.zero_forced === 0);
    expect(real.map((c) => c.read_at)).toEqual([REAL_ZERO_FIRST_S, 1793913328, REAL_ZERO_LAST_S]);
    expect(real.every((c) => c.zero_temp_c === 30)).toBe(true);
    // zeroed and forced on the other zeroed rows: a forced zero is also one the board reports as "zeroed".
    expect(SNAPS.filter((c) => c.zeroed === 1).length).toBeGreaterThan(real.length + since.length);
  });

  test('the Corolla\'s zero is real: every zeroed snapshot carries zero_forced = 0', () => {
    const zeroed = COR_SNAPS.filter((c) => c.zeroed === 1);
    expect(zeroed.length).toBeGreaterThan(2);
    expect(zeroed.every((c) => c.zero_forced === 0)).toBe(true);
  });
});

describe('snapshotZeroed: the one predicate', () => {
  test('zeroed and not forced is a zero; forced (1 or true) is not; NULL / absent / 0 / false is "not forced"', () => {
    expect(snapshotZeroed({ zeroed: 1, zero_forced: 0 })).toBe(true);
    expect(snapshotZeroed({ zeroed: true, zero_forced: false })).toBe(true);
    expect(snapshotZeroed({ zeroed: 1, zero_forced: null })).toBe(true);
    expect(snapshotZeroed({ zeroed: 1 })).toBe(true);
    expect(snapshotZeroed({ zeroed: 1, zero_forced: 1 })).toBe(false);
    expect(snapshotZeroed({ zeroed: true, zero_forced: true })).toBe(false);
    for (const zeroed of [0, false, null, undefined]) {
      expect(snapshotZeroed({ zeroed, zero_forced: 0 })).toBe(false);
      expect(snapshotZeroed({ zeroed, zero_forced: 1 })).toBe(false);
    }
    expect(snapshotZeroed(null)).toBe(false);
    expect(snapshotZeroed(undefined)).toBe(false);
  });

  test('snapshotZeroForced is the refused case: zeroed and forced, nothing else', () => {
    expect(snapshotZeroForced({ zeroed: 1, zero_forced: 1 })).toBe(true);
    expect(snapshotZeroForced({ zeroed: true, zero_forced: true })).toBe(true);
    expect(snapshotZeroForced({ zeroed: 1, zero_forced: 0 })).toBe(false);
    expect(snapshotZeroForced({ zeroed: 1, zero_forced: null })).toBe(false);
    expect(snapshotZeroForced({ zeroed: 0, zero_forced: 1 })).toBe(false);
    expect(snapshotZeroForced(null)).toBe(false);
  });
});

describe('the board whose newest snapshot is a forced zero is unzeroed, on every phone', () => {
  test('boardZeroState: unzeroed, basis forced, whatever this phone\'s flag says - NULL, 0 and 1', () => {
    for (const local of [null, undefined, 0, 1, false, true]) {
      expect(boardZeroState(SNAPS, local)).toEqual({ zeroed: false, zeroedAtS: null, basis: 'forced' });
    }
    expect(boardZeroState([...SNAPS].reverse(), 1)).toEqual({ zeroed: false, zeroedAtS: null, basis: 'forced' });
    // Cleared bits are the pre-review reading: zeroed, from the first read of the 16 C run.
    expect(boardZeroState(asBefore(SNAPS), null)).toEqual({ zeroed: true, zeroedAtS: FORCED_16C_S, basis: 'snapshots' });
  });

  test('chargeCalFromSnapshots and boardChargeCal (the charge figures, fleetCharge): not zeroed, no zero time', () => {
    for (const c of [chargeCalFromSnapshots(SNAPS, DEV), boardChargeCal(SNAPS, 1, DEV), boardChargeCal(SNAPS, null, DEV)]) {
      expect(c.zeroed).toBe(false);
      expect(c.zeroedAtS).toBeNull();
    }
    // The rest of the calibration is untouched: the shunt, and the volts calibration's own run.
    expect(chargeCalFromSnapshots(SNAPS, DEV).shuntMicroOhm).toBe(100);
  });

  test('offsetCalFrom (the drive screen, the Trips tab, earlier-board history): unzeroed for every window', () => {
    for (const local of [null, 0, 1]) {
      const { cal } = offsetCalFrom(SNAPS, DEV, local);
      expect(cal.zeroed).toBe(false);
      expect(cal.zeroedAtS).toBeNull();
      expect(tripCalAt(cal, FORCED_16C_S + 3600).zeroed).toBe(false);
      expect(calForWindow(cal, FORCED_16C_S + 3600).zeroed).toBe(false);
    }
    // The same rows read the pre-review way narrow the drive after the forced zero, and not the one before it.
    const before = offsetCalFrom(asBefore(SNAPS), DEV, null).cal;
    expect(tripCalAt(before, FORCED_16C_S + 3600).zeroed).toBe(true);
    expect(tripCalAt(before, FORCED_16C_S - 3600).zeroed).toBe(false);
  });

  describe('the real drives after 2026-11-08 13:00 CST: banded unzeroed, where the forced zero used to narrow them', () => {
    const drives = CFAE.drives.map((d) => {
      const log: LogPoint[] = d.samples.map(([epoch_s, volts, amps, temp_c, soc]) => ({ epoch_s, volts, amps, temp_c, soc } as LogPoint));
      const cranks = d.cranks.map((c) => rowToCrank({ ...c, device_id: DEV, battery_id: null } as CrankRow));
      const trip = deriveTrips(DEV, log, cranks, { shuntMicroOhm: 100 }).find((t) => Math.abs(t.startedAt - d.startedAt) <= 120)!;
      const rows = log.filter((p) => p.epoch_s >= trip.startedAt && p.epoch_s <= trip.endedAt);
      const band = (snaps: any[], local: number | null): TripBands =>
        tripBands(trip, rows, offsetCalFrom(snaps, DEV, local).cal, { tempValidAt: (_e, t) => t != null });
      return { startedAt: d.startedAt, trip, band };
    });
    const at = (s: number) => drives.find((d) => d.startedAt === s)!;

    test('the drives were derived (1794164320 is before the forced zero, the other three after it)', () => {
      expect(drives).toHaveLength(4);
      for (const d of drives) expect(d.trip).toBeDefined();
      expect(at(1794164320).trip.startedAt).toBeLessThan(FORCED_16C_S);
      for (const s of [1794167427, 1794241703, 1794335150]) expect(at(s).trip.startedAt).toBeGreaterThan(FORCED_16C_S);
    });

    test('after the forced zero: unzeroed on every phone, the unzeroed cap on the net, and the wider offset', () => {
      for (const s of [1794167427, 1794241703, 1794335150]) {
        const d = at(s);
        const asBanded = d.band(asBefore(SNAPS), null);
        // The counterfactual (what #119 shipped): zeroed at 16 C, a narrower offset.
        expect(asBanded.calApplied.zeroed).toBe(true);
        expect(asBanded.calApplied.zeroTempC).toBe(16);
        expect(asBanded.net.caps).not.toContain('unzeroed-current');
        for (const local of [null, 0, 1]) {
          const b = d.band(SNAPS, local);
          expect(b.calApplied.zeroed).toBe(false);
          expect(b.net.caps).toContain('unzeroed-current');
          expect(b.offsetAh).toBeGreaterThan(asBanded.offsetAh);
        }
      }
    });

    // The cases below judge a row's temperature as measured whenever one is logged. The app also judges stuck and frozen
    // temperatures (lib/tempHealth), which only widens the band further, so the changes here are the ones the app has too
    // (and its Trips tab flips one more verdict, the 11-09 10:28 drive, whose temperatures it judges invalid).
    test('one loses its direction: "in" with the forced zero credited, "unknown" without', () => {
      const d = at(1794167427);
      expect(d.band(asBefore(SNAPS), null).netVerdict).toBe('in');
      for (const local of [null, 0, 1]) expect(d.band(SNAPS, local).netVerdict).toBe('unknown');
    });

    test('two lose their published range: "Rough" with a band when the forced zero is credited, withheld without', () => {
      for (const s of [1794241703, 1794335150]) {
        const credited = at(s).band(asBefore(SNAPS), null).net;
        expect(credited.tier).toBe('rough');
        expect(credited.lo).not.toBeNull();
        for (const local of [null, 0, 1]) {
          const refused = at(s).band(SNAPS, local).net;
          expect(refused.tier).toBe('withheld');
          expect(refused.lo == null && refused.hi == null).toBe(true);
        }
      }
    });

    test('a drive before the forced zero was unzeroed already and stays so', () => {
      for (const snaps of [SNAPS, asBefore(SNAPS)]) expect(at(1794164320).band(snaps, null).calApplied.zeroed).toBe(false);
    });
  });
});

describe('a forced zero followed by a real one: zeroed only from the real zero', () => {
  const R1 = SNAPS.find((c) => c.read_at === REAL_ZERO_FIRST_S);
  /**
   * Built from the board's own rows (a series it never made): two forced reads at the SAME 30 C, after the real zero's
   * calibrated_at (1793908811, so the run's start is the read, not the stamp), then the real zero's three.
   */
  const series = () => {
    const forced = [R1.read_at - 1800, R1.read_at - 900].map((read_at) => ({ ...R1, read_at, zero_forced: 1 }));
    const real = SNAPS.filter((c) => c.read_at >= REAL_ZERO_FIRST_S && c.read_at <= REAL_ZERO_LAST_S);
    return { forced, real, all: [SNAPS[0], ...forced, ...real] };
  };

  test('the real zero is zeroed from ITS first read, not from the forced reads before it at the same temperature', () => {
    const { forced, real, all } = series();
    expect(real).toHaveLength(3);
    expect(forced.every((c) => c.zeroed === 1 && c.zero_forced === 1 && c.zero_temp_c === R1.zero_temp_c)).toBe(true);
    const c = chargeCalFromSnapshots(all, DEV);
    expect(c.zeroed).toBe(true);
    expect(c.zeroedAtS).toBe(REAL_ZERO_FIRST_S);
    expect(c.zeroTempC).toBe(30);
    expect(boardZeroState(all, null)).toEqual({ zeroed: true, zeroedAtS: REAL_ZERO_FIRST_S, basis: 'snapshots' });
    expect(boardZeroState(all, 1).zeroedAtS).toBe(REAL_ZERO_FIRST_S);
    expect(boardChargeCal(all, null, DEV).zeroedAtS).toBe(REAL_ZERO_FIRST_S);
    expect(offsetCalFrom(all, DEV, null).cal.zeroedAtS).toBe(REAL_ZERO_FIRST_S);
    // With the bit cleared (before the review) the run reached back through the forced reads.
    expect(chargeCalFromSnapshots(asBefore(all), DEV).zeroedAtS).toBe(forced[0].read_at);
  });

  test('a window that began under the forced zero is unzeroed; one that began after the real zero is zeroed', () => {
    const { forced, all } = series();
    const { cal } = offsetCalFrom(all, DEV, null);
    expect(tripCalAt(cal, forced[1].read_at + 60).zeroed).toBe(false);
    expect(tripCalAt(cal, REAL_ZERO_FIRST_S - 60).zeroed).toBe(false);
    expect(tripCalAt(cal, REAL_ZERO_FIRST_S).zeroed).toBe(true);
    expect(tripCalAt(cal, REAL_ZERO_LAST_S + 3600).zeroed).toBe(true);
  });

  test('the real series as it happened: forced, then the one real zero (zeroed from its first read), then forced again (unzeroed)', () => {
    const upToReal = SNAPS.filter((c) => c.read_at <= REAL_ZERO_LAST_S);
    expect(boardZeroState(upToReal, null)).toEqual({ zeroed: true, zeroedAtS: REAL_ZERO_FIRST_S, basis: 'snapshots' });
    expect(chargeCalFromSnapshots(upToReal, DEV)).toMatchObject({ zeroed: true, zeroedAtS: REAL_ZERO_FIRST_S, zeroTempC: 30 });
    const afterForcedAgain = SNAPS.filter((c) => c.read_at <= FORCED_AGAIN_S);
    expect(afterForcedAgain[afterForcedAgain.length - 1]).toMatchObject({ zeroed: 1, zero_forced: 1 });
    expect(boardZeroState(afterForcedAgain, null)).toEqual({ zeroed: false, zeroedAtS: null, basis: 'forced' });
  });

  test('a real zero followed by a forced one is unzeroed, and a forced zero followed by an unzeroed read stays unzeroed', () => {
    const { real } = series();
    const forcedAfter = { ...real[real.length - 1], read_at: REAL_ZERO_LAST_S + 600, zero_forced: 1, zero_temp_c: 12 };
    expect(boardZeroState([...real, forcedAfter], null).zeroed).toBe(false);
    const cleared = { ...forcedAfter, read_at: forcedAfter.read_at + 600, zeroed: 0, zero_forced: 0, zero_temp_c: null };
    expect(boardZeroState([...real, forcedAfter, cleared], null)).toEqual({ zeroed: false, zeroedAtS: null, basis: 'snapshots' });
  });

  test('NULL zero_forced (firmware before 0.34) is "not reported": zeroed, as before the bit existed', () => {
    const old = COR_SNAPS.map((c) => ({ ...c, zero_forced: null }));
    expect(boardZeroState(old, null)).toMatchObject({ zeroed: true, basis: 'snapshots' });
    const absent = COR_SNAPS.map(({ zero_forced, ...c }) => c);
    expect(boardZeroState(absent, null)).toMatchObject({ zeroed: true, basis: 'snapshots' });
  });
});

describe('the Corolla (a real, unforced zero) stays zeroed', () => {
  const ZERO_RUN_S = 1794358189;
  test('every consumer of the helper still says zeroed at 27 C from the run\'s first read', () => {
    expect(boardZeroState(COR_SNAPS, null)).toEqual({ zeroed: true, zeroedAtS: ZERO_RUN_S, basis: 'snapshots' });
    expect(boardZeroState(COR_SNAPS, 1)).toEqual({ zeroed: true, zeroedAtS: ZERO_RUN_S, basis: 'snapshots' });
    expect(boardZeroState(COR_SNAPS, 0).zeroed).toBe(true);
    expect(chargeCalFromSnapshots(COR_SNAPS, COR_DEV)).toMatchObject({ zeroed: true, zeroedAtS: ZERO_RUN_S, zeroTempC: 27 });
    const { cal } = offsetCalFrom(COR_SNAPS, COR_DEV, null);
    expect(cal).toMatchObject({ zeroed: true, zeroedAtS: ZERO_RUN_S, zeroTempC: 27 });
    expect(tripCalAt(cal, ZERO_RUN_S + 3600).zeroed).toBe(true);
  });

  test('forcing that same zero would unzero it: the bit, not the board, is what moves it', () => {
    const forced = COR_SNAPS.map((c) => (c.zeroed === 1 ? { ...c, zero_forced: 1 } : c));
    expect(boardZeroState(forced, 1)).toEqual({ zeroed: false, zeroedAtS: null, basis: 'forced' });
  });
});

describe('the export: the per-row offset band and the README follow the rule', () => {
  const all: ExportSelection = { ...DEFAULT_SELECTION, kinds: ['vehicles', 'batteries', 'samples'] };
  const T = 1794420000;
  const build = (dev: string, zeroed: number | null, calibration: any[], sampleAt: number) => {
    const d: ExportInput = {
      generatedAt: new Date('2026-11-11T16:00:00Z'), appVersion: 'test',
      vehicles: [{ id: 'v1', name: 'Test car', make: null, model: null, year: null, vin: null, plate: null, archived_at: null }],
      batteries: [{ id: 'b1', vehicle_id: 'v1', chemistry: 1, rated_cca: 680, rated_ah: 50, group_size: null, brand: null, installed_at: 1762016400, baseline_resistance: null }],
      devices: [{ device_id: dev, vehicle_id: 'v1', firmware: '0.46.0', transport: 'ble', zeroed }],
      cranks: {}, waveforms: {}, ocv: {}, rollups: {}, estimator: {}, alerts: [],
      samples: { [dev]: [0, 10, 20].map((k) => ({ epoch_s: sampleAt + k, volts: 12.6, amps: -0.1, temp_c: 20 + k / 100, soc: null })) },
      calibration: { [dev]: calibration },
    } as unknown as ExportInput;
    return buildExport(all, d);
  };
  const decode = (es: { name: string; data: Uint8Array }[], name: string) => new TextDecoder().decode(es.find((x) => x.name === name)!.data);
  /** The i_offset_unc_ma of the first samples row. */
  const offsetMa = (es: { name: string; data: Uint8Array }[]) => {
    const [head, row] = decode(es, es.find((x) => x.name.startsWith('samples/'))!.name).split('\n').map((l) => l.split(','));
    return Number(row[head.indexOf('i_offset_unc_ma')]);
  };

  test('a row read after a forced zero carries the unzeroed band, wider than the zeroed band the same rows would give', () => {
    const forced = offsetMa(build(DEV, 1, SNAPS, T));
    const credited = offsetMa(build(DEV, 1, asBefore(SNAPS), T));
    const neverZeroed = offsetMa(build(DEV, 1, SNAPS.map((c) => ({ ...c, zeroed: 0, zero_forced: 0 })), T));
    expect(credited).toBeGreaterThan(0);
    expect(forced).toBeGreaterThan(credited);
    expect(forced).toBe(neverZeroed);
  });

  test('a row under the Corolla\'s real zero keeps the zeroed band', () => {
    const real = offsetMa(build(COR_DEV, 1, COR_SNAPS, T));
    const unzeroed = offsetMa(build(COR_DEV, 1, COR_SNAPS.map((c) => ({ ...c, zeroed: 0 })), T));
    expect(real).toBeLessThan(unzeroed);
  });

  test('the README names a forced zero as not credited, above a calibration.csv that shows zeroed = 1', () => {
    const r = decode(build(DEV, 1, SNAPS, T), 'README.txt');
    expect(r).toContain(`CURRENT NOT ZEROED - device ${DEV}:`);
    expect(r).not.toContain(`CURRENT ZEROED - device ${DEV}`);
    // The caveat itself says it as it was (not "never been zeroed"), and the note points at the csv.
    expect(r).toContain('This monitor was zeroed with the force option');
    expect(r).not.toContain('has never been zeroed');
    expect(r).toContain('(zeroed = 1) that the board says was FORCED');
    expect(r).toContain('is not credited and the channel is treated as unzeroed');
    // Even a phone whose own flag says zeroed (it read the forced zero): the board's snapshots decide.
    expect(decode(build(DEV, 0, SNAPS, T), 'README.txt')).toContain('was FORCED');
  });

  test('the README of a real zero says neither', () => {
    const r = decode(build(COR_DEV, null, COR_SNAPS, T), 'README.txt');
    expect(r).toContain(`CURRENT ZEROED - device ${COR_DEV}:`);
    expect(r).not.toContain('FORCED');
  });
});
