/**
 * What a drive says about the charging system (src/domain/chargingDiagnostics.ts):
 * the lines, the alerts, the report and the spans to shade on a voltage chart.
 *
 * The lines mirror the firmware's src/ChargeDiag.h (kGoodMinV 13.4, kHighV 14.8,
 * kTempSlope 0.018 V/degC from 25 degC, kLowFloorMinV 13.0, kHighCeilMaxV 15.3):
 * constants this repo cannot import, so they are pinned by value here, and
 * checked against alerts.ts's own temperature allowance so the two cannot drift.
 */
import { CHARGING_VOLTS } from '../src/device/contract';
import { DriveFlag, decodeDiag, type DriveDiag } from '../src/device/diag';
import { alternatorLowFloorV, alternatorTempAllowanceV } from '../src/domain/alerts';
import { ALTERNATOR_OK } from '../src/domain/chemistry';
import {
  GOOD_MIN_V, HIGH_V, RIPPLE_MV, SAG_A, SAG_V, chargingReport, chargingSpans, driveFindings, driveJudged, drivePartial, highLineV,
  lowLineV,
} from '../src/domain/chargingDiagnostics';

const un = (h: string) => new Uint8Array((h.match(/../g) ?? []).map((x) => parseInt(x, 16)));
const FRAME = decodeDiag(un('010f02010000040100020cb00434040c836434656364336466633561'
  + '02010000b0042d000e001637e6370c00000000001f0078009900ffff6901dc002b006f0000000000'
  + '030100004b000000fffffe33d0343c0000000000fc0c36012c01ffffe7ff0a00ff7ffeff1600a631' + 'c0c7'));
const HEALTHY: DriveDiag = FRAME.lastDrive!;
const FLAGGED: DriveDiag = FRAME.drive!;

describe('the lines, as the firmware has them', () => {
  it('the constants', () => {
    expect({ GOOD_MIN_V, HIGH_V, RIPPLE_MV, SAG_V, SAG_A }).toEqual({ GOOD_MIN_V: 13.4, HIGH_V: 14.8, RIPPLE_MV: 250, SAG_V: 13.0, SAG_A: -10 });
  });

  it('low: 13.4 V to 25 degC, 13.04 V at 45, never under 13.0 V, no allowance when cold or unknown', () => {
    expect(lowLineV(25)).toBe(13.4);
    expect(lowLineV(-10)).toBe(13.4);
    expect(lowLineV(null)).toBe(13.4);
    expect(lowLineV(45)).toBeCloseTo(13.04, 9);
    expect(lowLineV(90)).toBe(13);
  });

  it('high: 14.8 V from 25 degC up, 15.25 V at 0, never over 15.3 V', () => {
    expect(highLineV(30)).toBe(14.8);
    expect(highLineV(null)).toBe(14.8);
    expect(highLineV(0)).toBeCloseTo(15.25, 9);
    expect(highLineV(-40)).toBe(15.3);
  });

  it('the temperature allowance is alerts.ts\'s own, at every temperature', () => {
    for (let t = -30; t <= 90; t += 2.5) {
      expect(GOOD_MIN_V - lowLineV(t) <= alternatorTempAllowanceV(t) + 1e-12).toBe(true);
      // With alerts.ts's base, the two "low" lines are one line.
      expect(lowLineV(t, ALTERNATOR_OK.min)).toBeCloseTo(alternatorLowFloorV(t), 9);
    }
  });
});

describe('alerts from a finished drive', () => {
  it('a healthy drive raises nothing', () => {
    expect(driveFindings('Camry', HEALTHY)).toEqual([]);
  });

  it('ripple and sag: two warnings with the figures in them', () => {
    const found = driveFindings('Camry', FLAGGED);
    expect(found.map((x) => x.kind)).toEqual(['alternator_ripple', 'alternator_sag']);
    expect(found.every((x) => x.severity === 'warn' && x.title.startsWith('Camry: '))).toBe(true);
    expect(found[0].body).toContain('310 mV');
    expect(found[1].body).toContain('12.71 V');
  });

  it('too high is critical, as alerts.ts has it', () => {
    const found = driveFindings('Camry', { ...HEALTHY, flags: DriveFlag.VOLT_HIGH, maxV: 15.4, highS: 120 });
    expect(found).toHaveLength(1);
    expect(found[0]).toMatchObject({ kind: 'alternator_high', severity: 'critical' });
  });

  it('not charging uses alternator_fault, as a warning that says the key may have been left on', () => {
    const found = driveFindings('Camry', { ...HEALTHY, flags: DriveFlag.NOT_CHARGING | DriveFlag.VOLT_LOW, notChargingS: 400 });
    expect(found.map((x) => x.kind)).toEqual(['alternator_fault']);
    expect(found[0].severity).toBe('warn');
    expect(found[0].body).toContain('ignition left on');
  });

  it('low alone: alternator_low, with the line for that temperature', () => {
    const found = driveFindings('Camry', { ...HEALTHY, flags: DriveFlag.VOLT_LOW, meanV: 13.2, boardTempC: 20 });
    expect(found.map((x) => x.kind)).toEqual(['alternator_low']);
    expect(found[0].body).toContain('13.20 V');
    expect(found[0].body).toContain('13.40 V');
  });
});

describe('charging with no start seen: a battery charger looks the same to the monitor', () => {
  // An hour on a maintainer at 13.3 V. The firmware sets no flag on such a block (ChargeDiag.h judge());
  // the app does not judge one either, whatever a frame claims.
  const CHARGER: DriveDiag = { ...HEALTHY, seq: null, chargingS: 3600, notChargingS: 0, meanV: 13.3, maxV: 13.32, underS: 3600, boardTempC: 20, toGoodS: null };

  it('a drive that began with a start is judged; one with no start is not', () => {
    expect(driveJudged(HEALTHY)).toBe(true);
    expect(driveJudged(CHARGER)).toBe(false);
  });

  it('raises nothing, even with every flag set', () => {
    const all = DriveFlag.VOLT_LOW | DriveFlag.VOLT_HIGH | DriveFlag.RIPPLE | DriveFlag.SAG | DriveFlag.NOT_CHARGING;
    expect(driveFindings('Camry', { ...CHARGER, flags: all })).toEqual([]);
    // The same figures after a start are low: the start is the only difference.
    expect(driveFindings('Camry', { ...CHARGER, seq: 12, flags: DriveFlag.VOLT_LOW }).map((x) => x.kind)).toEqual(['alternator_low']);
  });

  it('the report says what it is, and does not say what an alternator should reach', () => {
    const lines = chargingReport(CHARGER);
    expect(lines[0]).toBe('No engine start was recorded before this: a battery charger, or a start the monitor did not see. The figures are shown, not judged.');
    expect(lines[1]).toBe('Charging for 60 min.');
    expect(lines[2]).toBe('Charging voltage: 13.30 V on average, 13.32 V at most, monitor at 20 °C.');
    expect(lines.join(' ')).not.toContain('Expected at least');
  });
});

describe('a drive the monitor restarted in: partial', () => {
  // Start 31, twenty minutes of charging, a restart, twenty more at 13.3 V. The block has the start's
  // number and only what came after the restart (the firmware's kPartialFrame, decoded in diagFrame.test.ts).
  const PARTIAL: DriveDiag = {
    ...HEALTHY, seq: 31, chargingS: 1200, notChargingS: 0, toGoodS: null, meanV: 13.3, maxV: 13.41, underS: 1100, boardTempC: 20,
    flags: DriveFlag.VOLT_LOW | DriveFlag.PARTIAL, amps10: null, amps60: null, amps300: null, ah300: 0,
  };

  it('is still judged: it began with a start the monitor saw', () => {
    expect(drivePartial(PARTIAL)).toBe(true);
    expect(drivePartial(HEALTHY)).toBe(false);
    expect(driveJudged(PARTIAL)).toBe(true);
    expect(driveFindings('Camry', PARTIAL).map((x) => x.kind)).toEqual(['alternator_low']);
  });

  it('is never called "not charging": how long it charged before the restart is not known', () => {
    // The monitor does not set NOT_CHARGING with PARTIAL; a block that claims both is not believed.
    const both = { ...PARTIAL, flags: DriveFlag.NOT_CHARGING | DriveFlag.PARTIAL, chargingS: 20, notChargingS: 360 };
    expect(driveFindings('Camry', both)).toEqual([]);
    expect(driveFindings('Camry', { ...both, flags: DriveFlag.NOT_CHARGING }).map((x) => x.kind)).toEqual(['alternator_fault']);
  });

  it('the report says so, and gives no charge acceptance', () => {
    const lines = chargingReport(PARTIAL);
    expect(lines[0]).toBe('The monitor restarted during this drive. These figures cover only the part after the restart.');
    expect(lines).toContain('Charge acceptance: not measured (the monitor restarted during this drive).');
    expect(lines.join(' ')).not.toContain('Ah back');
    // Even if a block carried figures there, they would count from the restart, not from when charging began.
    expect(chargingReport({ ...PARTIAL, amps10: 4, amps60: 4, ah300: 0.3 }).join(' ')).not.toContain('A after 10 s');
  });
});

describe('the charging report', () => {
  it('a healthy drive, line by line', () => {
    expect(chargingReport(HEALTHY)).toEqual([
      'Charging for 20 min, and 45 s running without charging.',
      'Charging voltage: 14.10 V on average, 14.31 V at most, monitor at 31 °C. Expected at least 13.29 V.',
      'Time under 13.4 V: 12 s. Time at 14.8 V or more: 0 s.',
      'The alternator reached 13.4 V 1.4 s after the start was recorded.',
      'Ripple: 120 mV and 15.3 A, typical within a sixtieth of a second (limit 250 mV).',
      'Charge acceptance: 36.1 A after 10 s, 22.0 A after 1 min, 4.3 A after 5 min; 1.11 Ah back in the first 5 min.',
      'Voltage sag under load: none.',
    ]);
  });

  it('says what a short drive did not measure', () => {
    const lines = chargingReport({ ...HEALTHY, chargingS: 6, rippleMv: null, rippleA: null, amps10: null, amps60: null, amps300: null, toGoodS: null });
    expect(lines).toContain('Ripple: not measured (under 30 s of charging).');
    expect(lines).toContain('Charge acceptance: not measured (charging lasted under 10 s).');
  });
});

describe('spans to shade on a voltage chart, from rows 10 s apart', () => {
  const rows = Array.from({ length: 60 }, (_, i) => {
    const t = i * 10;
    return {
      epoch_s: 1000 + t,
      volts: t < 200 ? 14.1 : t < 300 ? 13.25 : t < 400 ? 12.7 : t < 500 ? 15.0 : 14.1,
      amps: t >= 300 && t < 400 ? -18 : 5,
      temp_c: 20 as number | null,
    };
  });

  it('low, then sag, then high', () => {
    expect(chargingSpans(rows).map((s) => `${s.kind}:${s.fromS - 1000}-${s.toS - 1000}`)).toEqual(['low:200-290', 'sag:300-390', 'high:400-490']);
  });

  it('charging means CHARGING_VOLTS, the one constant', () => {
    expect(CHARGING_VOLTS).toBe(13.2);
    expect(chargingSpans([{ epoch_s: 0, volts: 13.19, amps: 1, temp_c: 20 }])).toEqual([]);
    expect(chargingSpans([{ epoch_s: 0, volts: 13.21, amps: 1, temp_c: 20 }])).toHaveLength(1);
  });

  it('13.25 V on a hot drive is not low', () => {
    expect(chargingSpans(rows.map((r) => ({ ...r, temp_c: 47 }))).filter((s) => s.kind === 'low')).toEqual([]);
  });

  it('a gap of over 30 s between rows splits a span, and rows with no voltage are skipped', () => {
    expect(chargingSpans([{ epoch_s: 0, volts: 15, amps: 1 }, { epoch_s: 10, volts: 15, amps: 1 }, { epoch_s: 100, volts: 15, amps: 1 }])).toHaveLength(2);
    expect(chargingSpans([{ epoch_s: 0, volts: null, amps: null }])).toEqual([]);
  });
});
