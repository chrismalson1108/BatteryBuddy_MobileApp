/**
 * OPEN_WORK E38, ship-gate review 119-1, the three gaps left after "a forced zero is not a zero" (zeroForced.test.ts):
 *
 *  1. LIVE CONFIG: while connected Diagnostics reads the Config's own `zeroed`, and zeroCoversWindow reads `cfg.zeroed`; a
 *     forced zero (`cfg.zeroForced`) must not be credited there (socCharge.configZeroed / configZeroForced).
 *  2. ALERTS POINT RULE: AlertContext.zeroed is devices.zeroed, 1 after a forced zero; it must not let parasitic_drain accuse a
 *     car from one reading (zeroState.pointRuleZeroed). The store wiring is __tests__/zeroForcedAlerts.test.ts.
 *  3. WORDING: a forced zero is not "never been zeroed". Every builder of the unzeroed caveat says it as it was - zeroed with the
 *     force option, the zero is not trusted - and keeps the unzeroed band: currentCaveat, the parked-draw detail, the charge
 *     history caption, and the generic cap text, with `zeroForced` carried by the calibration (chargeCalFromSnapshots ->
 *     boardChargeCal -> offsetCalFrom -> tripCalAt) for the windows that began under the forced zero only.
 *
 * Real rows: Luke's v2.2 board 1c8f5733cfae (a forced zero at 16 C since 2026-11-08 13:00 CST, fixtures/cfaeForcedZero_*) and the
 * Corolla's 1c8f5733ce4a (a real zero at 27 C). The screens that print these sentences are zeroForcedScreens.test.tsx.
 */
import { rowToCrank, type CrankRow } from '../src/db';
import { currentOffsetBandA, FORCED_ZERO_HEAD, type OffsetCal } from '../src/domain/bands';
import { currentCaveat, forcedZeroSentence, offsetSentence, zeroDriftCaveat } from '../src/domain/currentCaveat';
import { BOARD_CLOCK_MARGIN_S, zeroCoversWindow } from '../src/domain/diagnosticsView';
import { socHistory, socHistoryCaption, type SocAnchor, type SocHour } from '../src/domain/history';
import { MIN_QUIESCENT_S, parkedDraw, pointRuleSeverity, type ParkedDrawInput } from '../src/domain/parasitic';
import { CAP_TEXT } from '../src/domain/qualifier';
import {
  calForWindow, chargeCalFromSnapshots, configZeroForced, configZeroed, type ChargeCal,
} from '../src/domain/socCharge';
import { tripBands, tripCalAt } from '../src/domain/tripBands';
import { deriveTrips, type LogPoint } from '../src/domain/trips';
import { boardChargeCal, pointRuleZeroed } from '../src/domain/zeroState';
import { Chemistry, type DeviceConfig } from '../src/device/contract';
import { offsetCalFrom } from '../src/lib/tripParkData';

const CFAE = require('./fixtures/cfaeForcedZero_1c8f5733cfae_2026-11-11.json') as {
  header: { device: string };
  calibration: Record<string, any>[];
  drives: { startedAt: number; endedAt: number; samples: [number, number, number, number | null, number | null][]; cranks: Record<string, any>[] }[];
};
const COROLLA = require('./fixtures/corollaZero_1c8f5733ce4a_2026-11-10.json') as { header: { device: string }; calibration: Record<string, any>[] };
const stored = (c: Record<string, any>, device: string) => {
  const b = (v: unknown) => (v == null ? null : v ? 1 : 0);
  return { ...c, device_id: device, volts_calibrated: b(c.volts_calibrated), zeroed: b(c.zeroed), crc_proven: b(c.crc_proven),
    crc_enforced: b(c.crc_enforced), shunt_verified: b(c.shunt_verified), zero_forced: b(c.zero_forced), self_current_set: b(c.self_current_set) };
};
const DEV = CFAE.header.device;
const SNAPS = CFAE.calibration.map((c) => stored(c, DEV)) as any[];
const COR_SNAPS = COROLLA.calibration.map((c) => stored(c, COROLLA.header.device)) as any[];
/** cfae's forced zero at 16 C: the first read of the run that is still the board's zero (2026-11-08 13:00 CST). */
const FORCED_16C_S = 1794164412;
const NEVER = 'never been zeroed';
const FORCED_SENTENCE = 'zeroed with the force option';

/** The calibration the app holds for a board whose newest zero is forced: cfae's, as boardChargeCal builds it. */
const forcedCal = (): ChargeCal => boardChargeCal(SNAPS, null, DEV);

/* ------------------------------------------------------------------ 1. the live Config */

describe('1. the live Config: a forced zero is not a zero while connected either', () => {
  const cfg = (over: Partial<DeviceConfig> = {}) => ({ zeroed: true, zeroForced: false, ...over }) as Pick<DeviceConfig, 'zeroed' | 'zeroForced'>;

  test('configZeroed / configZeroForced: zeroed and not forced; NULL / absent zeroForced is "not reported", never "forced"', () => {
    expect(configZeroed(cfg())).toBe(true);
    expect(configZeroed(cfg({ zeroForced: null }))).toBe(true);
    expect(configZeroed({ zeroed: true })).toBe(true);
    expect(configZeroed(cfg({ zeroForced: true }))).toBe(false);
    expect(configZeroed(cfg({ zeroed: false, zeroForced: false }))).toBe(false);
    expect(configZeroed(cfg({ zeroed: false, zeroForced: true }))).toBe(false);
    expect(configZeroed(null)).toBe(false);
    expect(configZeroed(undefined)).toBe(false);
    expect(configZeroForced(cfg({ zeroForced: true }))).toBe(true);
    expect(configZeroForced(cfg())).toBe(false);
    expect(configZeroForced(cfg({ zeroForced: null }))).toBe(false);
    expect(configZeroForced(cfg({ zeroed: false, zeroForced: true }))).toBe(false);
    expect(configZeroForced(null)).toBe(false);
  });

  describe('zeroCoversWindow: a forced zero covers no window', () => {
    const B = 1_800_000_000;
    // A 0.34 board stamp (itc reported) at the window's start less the clock margin: the control that covers it.
    const live = (over: Partial<DeviceConfig>) => ({ zeroed: true, zeroForced: false, calibratedAt: B - BOARD_CLOCK_MARGIN_S, itcCountsPerC: 0, ...over }) as
      Pick<DeviceConfig, 'zeroed' | 'zeroForced' | 'calibratedAt' | 'itcCountsPerC'>;

    test('control: a real zero stamped before the window covers it', () => {
      expect(zeroCoversWindow({ zeroedNow: true, summaryCal: null, cfg: live({}), fromS: B })).toBe(true);
      expect(zeroCoversWindow({ zeroedNow: true, summaryCal: null, cfg: live({ zeroForced: null }), fromS: B })).toBe(true);
    });

    test('the same stamp on a FORCED zero covers nothing, even when the caller passes the raw zeroed', () => {
      // zeroedNow true is what a caller reading cfg.zeroed raw would pass: the cfg's own bit still refuses it.
      expect(zeroCoversWindow({ zeroedNow: true, summaryCal: null, cfg: live({ zeroForced: true }), fromS: B })).toBe(false);
      expect(zeroCoversWindow({ zeroedNow: true, summaryCal: null, cfg: live({ zeroForced: true }), fromS: B + 86_400 })).toBe(false);
    });

    test('the fleet\'s calibration of a forced board covers nothing either', () => {
      expect(zeroCoversWindow({ zeroedNow: true, summaryCal: forcedCal(), cfg: null, fromS: 1794418000 })).toBe(false);
      // Control: the Corolla's real zero covers a window that began two minutes or more after it.
      const real = boardChargeCal(COR_SNAPS, null, COROLLA.header.device);
      expect(zeroCoversWindow({ zeroedNow: true, summaryCal: real, cfg: null, fromS: (real.zeroedAtS as number) + BOARD_CLOCK_MARGIN_S })).toBe(true);
    });
  });
});

/* ------------------------------------------------------------------ 2. the alerts' point rule */

describe('2. the alerts\' point rule: one reading does not accuse a car from a forced zero', () => {
  test('pointRuleZeroed: the local flag, refused only when the fleet\'s calibration says the newest zero is forced', () => {
    const forced = forcedCal();
    expect(forced.zeroForced).toBe(true);
    // The board is a local 1 (devices.zeroed is written from the raw cfg.zeroed, so 1 after a forced zero): refused.
    expect(pointRuleZeroed(1, forced)).toBe(false);
    expect(pointRuleZeroed(true, forced)).toBe(false);
    // A real zero keeps it, and NULL / 0 stay as they were.
    const real = boardChargeCal(COR_SNAPS, 1, COROLLA.header.device);
    expect(real.zeroForced).toBeUndefined();
    expect(pointRuleZeroed(1, real)).toBe(true);
    expect(pointRuleZeroed(1, null)).toBe(true);
    expect(pointRuleZeroed(1, undefined)).toBe(true);
    expect(pointRuleZeroed(1, { zeroForced: false })).toBe(true);
    expect(pointRuleZeroed(0, real)).toBe(false);
    expect(pointRuleZeroed(0, forced)).toBe(false);
    expect(pointRuleZeroed(null, real)).toBeNull();
    expect(pointRuleZeroed(undefined, forced)).toBeNull();
  });

  test('through parasitic.pointRuleSeverity: a 200 mA discharge at rest is critical on a real zero, nothing on a forced one', () => {
    const point = (zeroed: boolean | null) => ({ amps: -0.2, atRest: true, restedSeconds: MIN_QUIESCENT_S + 60, zeroed: zeroed === true });
    expect(pointRuleSeverity(point(pointRuleZeroed(1, boardChargeCal(COR_SNAPS, 1, COROLLA.header.device))))).toBe('critical');
    expect(pointRuleSeverity(point(pointRuleZeroed(1, forcedCal())))).toBeNull();
  });
});

/* ------------------------------------------------------------------ 3. the wording */

describe('3. the calibration carries zeroForced, for the windows that began under the forced zero', () => {
  test('chargeCalFromSnapshots: forced newest -> zeroForced and when it can have taken effect; a real zero -> neither', () => {
    const c = chargeCalFromSnapshots(SNAPS, DEV);
    expect(c).toMatchObject({ zeroed: false, zeroedAtS: null, zeroForced: true, zeroForcedAtS: FORCED_16C_S, zeroTempC: 16 });
    expect(c.zeroForced).toBe(true);
    const real = chargeCalFromSnapshots(COR_SNAPS, COROLLA.header.device);
    expect(real.zeroed).toBe(true);
    expect('zeroForced' in real).toBe(false);
    expect('zeroForcedAtS' in real).toBe(false);
    // An unzeroed board that never forced one.
    expect('zeroForced' in chargeCalFromSnapshots([SNAPS[0]], DEV)).toBe(false);
  });

  test('the forced run starts at ITS first read: a real zero earlier, or a forced zero at another temperature, is not part of it', () => {
    // cfae as it happened: forced 34 C (11-03), real 30 C (11-05 15:15), forced 30 C (16:14), forced 32 C (17:21), ..., forced 16 C.
    const upTo = (readAt: number) => SNAPS.filter((c) => c.read_at <= readAt);
    // Ends on the 16:14 forced read at 30 C: the 15:15-15:29 real reads at the same 30 C are NOT in its run.
    expect(chargeCalFromSnapshots(upTo(1793916894), DEV)).toMatchObject({ zeroForced: true, zeroForcedAtS: 1793916894 });
    // Ends on the 17:21 forced read at 32 C: a new run (a different temperature).
    expect(chargeCalFromSnapshots(upTo(1793920875), DEV)).toMatchObject({ zeroForced: true, zeroForcedAtS: 1793920875 });
  });

  test('boardChargeCal and offsetCalFrom carry it (the drive screen, the Trips tab, the vehicle screen); a local flag changes nothing', () => {
    for (const local of [null, 0, 1]) {
      expect(boardChargeCal(SNAPS, local, DEV)).toMatchObject({ zeroed: false, zeroForced: true, zeroForcedAtS: FORCED_16C_S });
      expect(offsetCalFrom(SNAPS, DEV, local).cal).toMatchObject({ zeroed: false, zeroForced: true, zeroForcedAtS: FORCED_16C_S });
    }
    expect('zeroForced' in offsetCalFrom(COR_SNAPS, COROLLA.header.device, null).cal).toBe(false);
    expect('zeroForced' in boardChargeCal([], 1, DEV, { nowS: 1 })).toBe(false);
  });

  test('calForWindow / tripCalAt: a window that began before the forced zero is plainly unzeroed, not "zeroed with the force option"', () => {
    const { cal } = offsetCalFrom(SNAPS, DEV, null);
    expect(calForWindow(cal, FORCED_16C_S).zeroForced).toBe(true);
    expect(calForWindow(cal, FORCED_16C_S + 3600).zeroForced).toBe(true);
    expect(calForWindow(cal, FORCED_16C_S - 1).zeroForced).toBe(false);
    expect(calForWindow(cal, null).zeroForced).toBe(false);
    expect(tripCalAt(cal, FORCED_16C_S + 3600).zeroForced).toBe(true);
    expect('zeroForced' in tripCalAt(cal, FORCED_16C_S - 3600)).toBe(false);
    // The band is the unzeroed one in every window.
    for (const t of [FORCED_16C_S - 3600, FORCED_16C_S + 3600]) expect(tripCalAt(cal, t).zeroed).toBe(false);
  });

  describe('the real drives: calApplied says so for those after 11-08 13:00 CST, and not for the one before', () => {
    const band = (startedAt: number) => {
      const d = CFAE.drives.find((x) => x.startedAt === startedAt)!;
      const log: LogPoint[] = d.samples.map(([epoch_s, volts, amps, temp_c, soc]) => ({ epoch_s, volts, amps, temp_c, soc } as LogPoint));
      const cranks = d.cranks.map((c) => rowToCrank({ ...c, device_id: DEV, battery_id: null } as CrankRow));
      const trip = deriveTrips(DEV, log, cranks, { shuntMicroOhm: 100 }).find((t) => Math.abs(t.startedAt - d.startedAt) <= 120)!;
      const rows = log.filter((p) => p.epoch_s >= trip.startedAt && p.epoch_s <= trip.endedAt);
      return tripBands(trip, rows, offsetCalFrom(SNAPS, DEV, null).cal, { tempValidAt: (_e, t) => t != null }).calApplied;
    };
    test('after the forced zero', () => {
      for (const s of [1794167427, 1794241703, 1794335150]) expect(band(s)).toMatchObject({ zeroed: false, zeroForced: true });
    });
    test('before it', () => {
      const before = band(1794164320);
      expect(before.zeroed).toBe(false);
      expect(before.zeroForced).toBeFalsy();
    });
  });
});

describe('3. currentCaveat and the generic cap text say it as it was', () => {
  const cal = (over: Partial<OffsetCal> = {}): OffsetCal => ({ deviceId: DEV, shuntMicroOhm: 100, zeroed: false, zeroTempC: 16, ...over });
  const ctx = (over: Partial<OffsetCal> = {}) => ({ cal: cal(over), tempC: 20, ratedAh: 50 });

  test('a forced zero: zeroed with the force option, not trusted, the unzeroed band, no "never been zeroed"', () => {
    const s = currentCaveat(false, ctx({ zeroForced: true }))!;
    expect(s).toContain(FORCED_SENTENCE);
    expect(s).toContain('which stores the zero without the board\'s check that no current is flowing, so the zero is not trusted');
    expect(s).not.toContain(NEVER);
    expect(s).toBe(forcedZeroSentence(ctx({ zeroForced: true })));
    expect(s.startsWith(FORCED_ZERO_HEAD)).toBe(true);
    // The figure is the UNZEROED band's, at this temperature (not the 16 C zero's).
    const mA = Math.round(currentOffsetBandA({ deviceId: DEV, shuntMicroOhm: 100, zeroed: false }, 20).a * 1000);
    expect(s).toContain(`can be out by up to ${mA} mA either way at the current temperature (20 °C)`);
    expect(s).toBe(`${FORCED_ZERO_HEAD}: amps and amp-hours ${offsetSentence(false, ctx())}. Re-zero with the vehicle cable off the busbar while the temperature reads normally.`);
    // The same figure as the plain unzeroed sentence on the same board.
    expect(currentCaveat(false, ctx())).toContain(`can be out by up to ${mA} mA either way at the current temperature (20 °C)`);
  });

  test('unchanged: not forced (false / null / absent) is still "never been zeroed"; zeroed is still no caveat', () => {
    for (const zeroForced of [false, null, undefined]) {
      expect(currentCaveat(false, ctx({ zeroForced }))).toContain(NEVER);
      expect(currentCaveat(null, ctx({ zeroForced }))).toContain(NEVER);
    }
    expect(currentCaveat(false)).toContain(NEVER);
    expect(currentCaveat(true, ctx({ zeroForced: true }))).toBeNull();
    expect(currentCaveat(1, ctx())).toBeNull();
    // A forced cal never gets the zeroed board's drift sentence: it is not zeroed.
    expect(zeroDriftCaveat(cal({ zeroForced: true }), 20)).toBeNull();
  });

  test('every window of the real board: the forced sentence after the forced zero, "never been zeroed" before it', () => {
    const { cal: c } = offsetCalFrom(SNAPS, DEV, null);
    const at = (t: number) => currentCaveat(tripCalAt(c, t).zeroed === true, { cal: tripCalAt(c, t), tempC: 20 })!;
    expect(at(FORCED_16C_S + 3600)).toContain(FORCED_SENTENCE);
    expect(at(FORCED_16C_S - 3600)).toContain(NEVER);
    expect(at(FORCED_16C_S - 3600)).not.toContain(FORCED_SENTENCE);
  });

  test('the generic cap text no longer says only "has not been zeroed"', () => {
    expect(CAP_TEXT['unzeroed-current'].reason).toContain('a zero made with the force option does not count');
    expect(CAP_TEXT['unzeroed-current'].reason).toContain('or its zero temperature was not recorded');
  });
});

describe('3. the parked-draw detail says it as it was', () => {
  const T0 = 1_800_000_000;
  const H = 3600;
  /** 2.5 h parked at 0.3 A out, a working sensor at 25 C (the unzeroed band's kink): the existing parasitic.test.ts case. */
  const input = (cal: OffsetCal): ParkedDrawInput => {
    const rows = Array.from({ length: 150 }, (_, k) => ({ epoch_s: T0 + k * 60, temp_c: 25 + [0, 0.0625, 0, -0.0625][k % 4], volts: 12.5 }));
    return {
      parkRestAs: -0.3 * 2.5 * H, parkRestSeconds: 2.5 * H, parkRestIsNet: true, cal,
      park: { fromS: T0, toS: T0 + 2.5 * H }, parkTempRows: rows, tempValidAt: () => true, annotations: [], ratedAh: 50,
    } as unknown as ParkedDrawInput;
  };
  const detail = (over: Partial<OffsetCal>) => parkedDraw(input({ zeroed: false, shuntMicroOhm: 100, deviceId: DEV, ...over })).detail;

  test('a forced zero: says the force option, never "never been zeroed"; the verdict is the same refusal', () => {
    const forced = parkedDraw(input({ zeroed: false, zeroForced: true, shuntMicroOhm: 100, deviceId: DEV }));
    const plain = parkedDraw(input({ zeroed: false, shuntMicroOhm: 100, deviceId: DEV }));
    expect(forced.caps).toContain('unzeroed-current');
    expect(forced.kind).toBe(plain.kind);
    expect(forced.bandA).toBe(plain.bandA);
    expect(forced.detail).toContain(`${FORCED_ZERO_HEAD}; re-zero with the vehicle cable off the busbar`);
    expect(forced.detail).not.toContain(NEVER);
  });

  test('control: not forced is still "never been zeroed"', () => {
    expect(detail({})).toContain(NEVER);
    expect(detail({ zeroForced: false })).toContain(NEVER);
    expect(detail({})).not.toContain(FORCED_SENTENCE);
  });
});

describe('3. the charge history caption says it as it was', () => {
  const H = 3600;
  const base = 1790000000 - (1790000000 % H);
  const dev = '441d644f733a';
  const quietHour = (h: number): SocHour => ({ hour_s: h, bins: { 25: 3600 }, invalidS: 0, chargeAh: 0, dischargeAh: 0.05, fault: false, source: 'raw' });
  const a12 = (epochS: number): SocAnchor => ({ epochS, kind: 'rested12h', volts: 12.62, tempC: 25, tempValid: true, parkedS: 13 * H, voltsCalibrated: true, source: 'reading' });
  const history = (cal: OffsetCal & { zeroedAtS?: number }, zeroedFlag: 0 | 1 = 0) => {
    const raw = Array.from({ length: 30 }, (_, i) => ({ hour_s: base + i * H, soc: 0.9 }));
    return socHistory({
      raw, rollups: [], anchors: [], chemistry: Chemistry.Flooded, sinceS: 0, hours: raw.map((r) => quietHour(r.hour_s)),
      countAnchors: [a12(base + 2 * H)], ratedAh: 50, zeroed: zeroedFlag, cal: { deviceId: dev, shuntMicroOhm: 100, ...cal }, deviceId: dev,
    });
  };

  test('a forced zero: the points-a-day sentence leads with the force option, and its caveat is the forced sentence', () => {
    const h = history({ zeroed: false, zeroForced: true });
    expect(h.caveats).toMatchObject({ zeroedNow: false, zeroForced: true });
    expect(h.caveats!.currentCaveat).toContain(FORCED_SENTENCE);
    const cap = socHistoryCaption(h, 0);
    expect(cap).toMatch(new RegExp(`${FORCED_ZERO_HEAD.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}, so the offset part alone grows by up to \\d+\\.\\d points a day`));
    expect(cap).toContain('re-zeroing it (vehicle cable off the busbar) is what shrinks it');
    expect(cap).not.toContain(NEVER);
  });

  test('control: an unforced unzeroed board still says "never been zeroed"; a zeroed one neither', () => {
    const plain = history({ zeroed: false });
    expect(plain.caveats!.zeroForced).toBeUndefined();
    expect(socHistoryCaption(plain, 0)).toContain(`The current channel has ${NEVER}, so the offset part alone grows by up to`);
    expect(socHistoryCaption(plain, 0)).not.toContain(FORCED_SENTENCE);
    const zeroed = history({ zeroed: true, zeroTempC: 25, zeroedAtS: base - 86400 }, 1);
    expect(socHistoryCaption(zeroed, 1)).not.toContain(NEVER);
    expect(socHistoryCaption(zeroed, 1)).not.toContain(FORCED_SENTENCE);
  });
});
