/**
 * B4.3 UI-DIAG: the Diagnostics screen's sentences, as pure functions
 * (src/domain/diagnosticsView.ts). The rendered screen is covered in
 * screensDiag.smoke.test.tsx.
 *
 * Labels (plan section 1): every real-data pin below is an IN-SAMPLE
 * REGRESSION PIN - it guards today's behaviour on the data the rules were
 * built knowing. Nothing here is evidence of accuracy; the synthetic sweeps
 * (shunts, chemistries, kinds) are universality checks of the construction.
 */
import { Chemistry, OcvMethod, TFlag, type DeviceConfig } from '../src/device/contract';
import {
  DQ_POLICY, KNOWN_ANNOTATIONS, KNOWN_CONTINUATIONS, excludedAt, knownAnnotationRow, knownContinuationRow,
  type DqAnnotation, type DqPurpose,
} from '../src/domain/dataQuality';
import {
  ampsPerCount, appCountFigure, appCountView, boardOcvQualified, calibrationRows, endSetupChangeNow, itcMilliampsPerC, ocvTierText,
  parseLocalDateTime, rinJumpLine, setupChangeAnnotation, tempReferenceFromInput, zeroHoldLine, zeroRefusal,
  boardHoldsZero, fmtLocalAndUtc, fmtLocalDateTimeExact, replaceReferencePrompt, sameMomentReference, setupChangeText,
  SETUP_KINDS, ZERO_REFUSAL_HEAD, type ZeroGateInput,
  calibratedText, invalidStretchSince, netChargeCaveatText,
  BOARD_CLOCK_MARGIN_S, ocvVoltsCalibratedAtReading, zeroCoversWindow, zeroInsideWindowSentence,
} from '../src/domain/diagnosticsView';
import { currentCaveat, zeroDriftCaveat } from '../src/domain/currentCaveat';
import { unavailableSince } from '../src/lib/tempHealth';
import { TIER_ORDER, displayRange, displayText } from '../src/domain/qualifier';
import { seedSocFromOcv, stepSoc, type SocState } from '../src/domain/socEstimation';
import { phoneCountQualified } from '../src/domain/socCharge';
import { fakeConfig } from '../test-utils/fakeTransport';

const A = '441d644f733a';
const F = '441d644f7402';
/** The seeded annotations every phone carries (B1.3), plus the open 733a TEMP_FROZEN continuation. */
const SEEDS: DqAnnotation[] = [
  ...KNOWN_ANNOTATIONS.map((a) => knownAnnotationRow(a, 1_792_600_000)),
  ...KNOWN_CONTINUATIONS.map((c) => knownContinuationRow(c, 1_792_600_000)),
];
const rank = (t: string) => TIER_ORDER.indexOf(t as any);

describe('TEM-7: the itc display converts counts at the reported shunt', () => {
  test('143.05 uA per count at 100 uOhm; 77 counts/°C is 11.0 mA/°C (B3.6\'s measured 733a slope)', () => {
    expect(ampsPerCount(100) * 1e6).toBeCloseTo(143.05, 2);
    expect(itcMilliampsPerC(77, 100)).toBeCloseTo(11.0, 1);
    // No shunt reported: the bands' 100 uOhm.
    expect(ampsPerCount(0)).toBe(ampsPerCount(100));
    expect(ampsPerCount(null)).toBe(ampsPerCount(100));
  });

  test('universality: the conversion scales with 1/shunt (50, 100, 200, 500 uOhm)', () => {
    for (const r of [50, 100, 200, 500]) {
      expect(itcMilliampsPerC(77, r)! * r).toBeCloseTo(itcMilliampsPerC(77, 100)! * 100, 9);
    }
    expect(itcMilliampsPerC(null, 100)).toBeNull();
  });
});

describe('TEM-7: calibration rows, in all three states', () => {
  const at = {
    board: { telemetrySeen: true, tempC: 21.5, tempStuck: false }, tempJudged: true,
    tempValidNow: true, invalidSinceS: null, nowS: 1_792_600_000,
  };
  const text = (cfg: DeviceConfig, x = at) => calibrationRows(cfg, x).map((r) => `${r.k}: ${r.v}`).join('\n');

  test('before 0.34 nothing is claimed: every provenance field reads "not reported"', () => {
    const t = text(fakeConfig({ shuntMicroOhm: 100 }));
    expect(t).toContain('Current tempco (itc): not reported (firmware before 0.34)');
    expect(t).toContain('firmware before 0.34 does not say whether it was checked');
    expect(t).toContain('Self-current: not reported (firmware before 0.34)');
    expect(t).toContain('Zero hold: not reported (firmware before 0.34)');
    expect(t).not.toContain('Zero forced');
    expect(t).not.toMatch(/verified against/);
  });

  test('0.34, nothing set: itc off, shunt assumed, self-current not set', () => {
    const t = text(fakeConfig({ itcCountsPerC: 0, shuntVerified: false, zeroForced: false, selfCurrentSet: false }));
    expect(t).toContain('Current tempco (itc): off');
    expect(t).toContain('Shunt: 100 µΩ, assumed - not checked against a reference meter');
    // B4.3 review round 2 (C15): SELF_CURRENT_SET needs a `cal self` value AND --bypass, so a clear flag may
    // still have a measured value behind it - "not set", with both causes, never a flat "not measured".
    expect(t).toContain('Self-current: not set (not measured, or its path around the shunt not confirmed: P7) - not subtracted');
    expect(t).not.toMatch(/Self-current: not measured/);
    expect(t).toContain('Calibrated: no stamp (not calibrated on 0.34, calibrated only by older firmware that never stamped, '
      + 'or last calibrated while the board\'s clock was not set)');
    expect(t).not.toContain('Zero forced');
    expect(t).toContain('Zero hold: not in use: no temperature coefficient is set');
  });

  test('0.34, everything set: itc applied with its mA/°C, verified, forced (shown), self measured, stamped', () => {
    const cfg = fakeConfig({
      itcCountsPerC: 77, zeroed: true, zeroTempC: 25, shuntVerified: true, zeroForced: true, selfCurrentSet: true,
      calibratedAt: 1_792_500_000,
    });
    const rows = calibrationRows(cfg, at);
    const t = rows.map((r) => `${r.k}: ${r.v}`).join('\n');
    expect(t).toContain('77.0 counts/°C ≈ 77.0 × 0.143 mA/°C = 11.0 mA/°C at the reported 100 µΩ shunt');
    expect(t).not.toContain('not applied');
    expect(t).toContain('verified against a reference meter');
    expect(rows.find((r) => r.k === 'Zero forced')?.tone).toBe('bad');
    // B5.3 (B5.2: ZERO_FORCED has two meanings on 0.34.0): both are named, never only the offset band.
    expect(rows.find((r) => r.k === 'Zero forced')?.v).toMatch(/past the amplifier-offset band/);
    expect(rows.find((r) => r.k === 'Zero forced')?.v).toMatch(/no usable board temperature/);
    expect(t).toContain('measured and subtracted');
    expect(t).toContain('2026-10-');
    expect(t).toContain('Zero hold: not holding');
  });

  test('an itc with no zero stamp is reported but marked not applied', () => {
    const t = text(fakeConfig({ itcCountsPerC: 77, zeroed: false, zeroTempC: null, shuntVerified: false, selfCurrentSet: false, zeroForced: false }));
    expect(t).toContain('not applied: no zero stamp to correct');
    expect(t).toContain('Zero hold: not in use: there is no zero stamp');
  });

  test('real data (in-sample, bb-read device_calibration 2026-10-21): 733a and 7402 are pre-0.34 and unstamped', () => {
    // 733a newest read 1792528143: zeroed false, zero_temp_c null, shunt 100, calibrated_at 0, zero_counts 0.
    const a = text(fakeConfig({ zeroed: false, zeroTempC: null, shuntMicroOhm: 100, calibratedAt: 0, zeroCounts: 0 }));
    // 7402 newest read 1790915981: zeroed true at 33 °C, zero_counts 475, calibrated_at 0.
    const f = text(fakeConfig({ zeroed: true, zeroTempC: 33, shuntMicroOhm: 100, calibratedAt: 0, zeroCounts: 475 }));
    for (const t of [a, f]) {
      expect(t).toContain('Current tempco (itc): not reported (firmware before 0.34)');
      // B4.3 review round 2: released firmware before 0.34 never stamps (setCalibratedAt has no caller on
      // firmware main 0.31.2), so a 0 here is not reported - never "never calibrated".
      expect(t).toContain('Calibrated: not reported (firmware before 0.34 never stamps a calibration)');
      expect(t).not.toContain('never calibrated');
      expect(t).not.toContain('no stamp');
    }
    // 7402's stored zero is 475 counts, about 68 mA through 100 uOhm: the size of the offset it removed.
    expect(475 * ampsPerCount(100) * 1000).toBeCloseTo(67.9, 1);
  });
});

describe('TEM-7: the calibration stamp claims only what the firmware can have said (review round 2)', () => {
  test('pre-0.34 zeroed with no stamp (7402\'s shape): not reported, never a cause', () => {
    const v = calibratedText(fakeConfig({ zeroed: true, zeroTempC: 33, calibratedAt: 0 }));
    expect(v).toBe('not reported (firmware before 0.34 never stamps a calibration)');
    expect(v).not.toMatch(/never calibrated|clock was not set/);
  });
  test('pre-0.34 with a stamp (no released build writes one): the date, saying it cannot be attributed', () => {
    expect(calibratedText(fakeConfig({ calibratedAt: 1_792_500_000 })))
      .toBe('2026-10-20T12:40Z (a stamp from firmware before 0.34, which does not say which step set it)');
  });
  test('0.34: a stamp names the steps that write it; 0 lists every cause, including a zero carried from older firmware', () => {
    expect(calibratedText(fakeConfig({ itcCountsPerC: 0, calibratedAt: 1_792_500_000 })))
      .toBe('2026-10-20T12:40Z (the board\'s stamp of its last zero, `cal volts`, `cal shunt` or `cal itc`; `cal self` does not stamp)');
    const z = calibratedText(fakeConfig({ itcCountsPerC: 77, zeroed: true, zeroTempC: 25, calibratedAt: 0 }));
    expect(z).toContain('calibrated only by older firmware that never stamped');
    expect(z).toContain('not calibrated on 0.34');
    expect(z).toContain('clock was not set');
    // Non-finite or negative is no stamp, never a 1970 date.
    expect(calibratedText(fakeConfig({ itcCountsPerC: 0, calibratedAt: NaN }))).toMatch(/^no stamp/);
    expect(calibratedText(fakeConfig({ itcCountsPerC: 0, calibratedAt: -5 }))).toMatch(/^no stamp/);
  });
});

describe('TEM-7: the zero hold is dated from the start of the whole invalid stretch (review round 2)', () => {
  const ann = (id: string, from: number, to: number | null, kind = 'TEMP_FROZEN'): DqAnnotation => ({
    ...knownAnnotationRow(KNOWN_ANNOTATIONS.find((k) => k.kind === 'TEMP_FROZEN')!, 1),
    id, device_id: A, kind: kind as any, from_s: from, to_s: to, retracted_at: null,
  });
  test('a closed row followed by its open continuation dates from the closed row, not the continuation', () => {
    const rows = [ann('a', 1000, 2000), ann('b', 2001, null)];
    expect(invalidStretchSince(rows, A, 5000)).toBe(1000);
    expect(invalidStretchSince(rows, A, 5000)).toBe(unavailableSince(rows, A, 2001));
  });
  test('a gap of more than one second breaks the chain; a retracted row is not walked; no cover is null', () => {
    expect(invalidStretchSince([ann('a', 1000, 1999), ann('b', 2001, null)], A, 5000)).toBe(2001);
    expect(invalidStretchSince([{ ...ann('a', 1000, 2000), retracted_at: 3 }, ann('b', 2001, null)], A, 5000)).toBe(2001);
    expect(invalidStretchSince([ann('a', 1000, 2000)], A, 5000)).toBeNull();
    expect(invalidStretchSince([ann('b', 2001, null)], F, 5000)).toBeNull();
  });
  test('real data (in-sample): 733a\'s seeded freeze + open continuation date back to 10-18, as unavailableSince does', () => {
    const now = 1_792_600_000;
    const cont = SEEDS.filter((a) => a.device_id === A && a.to_s == null && excludedAt([a], A, now, 'temperature'));
    expect(cont.length).toBeGreaterThan(0);
    const since = invalidStretchSince(SEEDS, A, now)!;
    expect(since).toBe(unavailableSince(SEEDS, A, Math.min(...cont.map((a) => a.from_s))));
    // Older than the continuation's own start by days: the hold is not made to look fresh.
    expect(Math.min(...cont.map((a) => a.from_s)) - since).toBeGreaterThan(48 * 3600);
    expect(new Date(since * 1000).toISOString().slice(0, 10)).toBe('2026-10-18');
  });
});

describe('SOC-8: the net-charge figure always carries an offset caveat (review round 2)', () => {
  const ctx = (cal: any, tempC: number | null = 21) => ({ cal: { shuntMicroOhm: 100, ...cal }, tempC, ratedAh: 64 });
  test('unzeroed: the never-zeroed sentence', () => {
    const c = ctx({ zeroed: false });
    expect(netChargeCaveatText(currentCaveat(false, c), null, false, c)).toBe(currentCaveat(false, c));
  });
  test('zeroed, no itc (7402\'s shape, 33 °C): the drift sentence beside the figure', () => {
    const c = ctx({ zeroed: true, zeroTempC: 33, itcCountsPerC: null });
    const d = zeroDriftCaveat(c.cal, c.tempC)!;
    expect(netChargeCaveatText(currentCaveat(true, c), d, true, c)).toBe(d);
  });
  test('zeroed with itc applied: still a sentence - the floor left after the zero', () => {
    const c = ctx({ zeroed: true, zeroTempC: 25, itcCountsPerC: 77 });
    expect(currentCaveat(true, c)).toBeNull();
    expect(zeroDriftCaveat(c.cal, c.tempC)).toBeNull();
    const v = netChargeCaveatText(null, null, true, c)!;
    expect(v).toMatch(/^Net charge integrates the offset left after the zero: amps and amp-hours can be out by up to \d+ mA either way at the current temperature \(21 °C\)/);
    // At least the 5.0 uV floor over 100 uOhm.
    expect(Number(v.match(/up to (\d+) mA/)![1])).toBeGreaterThanOrEqual(50);
  });
  test('zeroed unknown (no config, no row): no sentence of its own', () => {
    expect(netChargeCaveatText(null, null, null, ctx({}))).toBeNull();
  });

  // Review round 3: the integral is not reset by a zero (firmware g_net_as: boot and ZeroCoulomb only).
  test('zeroed now, but not before this boot: the unzeroed band for the time before the zero', () => {
    const c = ctx({ zeroed: true, zeroTempC: 25, itcCountsPerC: 77 });
    const v = netChargeCaveatText(null, null, true, c, false)!;
    expect(v).toBe(zeroInsideWindowSentence('net charge since boot', 'this boot', c));
    expect(v).toMatch(/^Net charge since boot may include time before the zero/);
    const mA = (t: string) => Number(t.match(/up to (\d+) mA/)![1]);
    // The band named is the unzeroed one: wider than the credited floor.
    expect(mA(v)).toBeGreaterThan(mA(netChargeCaveatText(null, null, true, c, true)!));
    expect(mA(v)).toBe(mA(currentCaveat(false, c)!));
    // The drift sentence of a zeroed board without itc follows it, not instead of it.
    const c2 = ctx({ zeroed: true, zeroTempC: 33, itcCountsPerC: null });
    const d = zeroDriftCaveat(c2.cal, c2.tempC)!;
    expect(netChargeCaveatText(null, d, true, c2, false)).toBe(`${zeroInsideWindowSentence('net charge since boot', 'this boot', c2)} ${d}`);
  });
});

describe('zeroCoversWindow: a zero made inside a window does not zero the whole window (review round 3)', () => {
  const B = 1_792_000_000;
  const cfg34 = (calibratedAt: number) => ({ zeroed: true, calibratedAt, itcCountsPerC: 77 });
  test('the board\'s 0.34 stamp before the window (less the clock margin): covered; inside it: not', () => {
    expect(zeroCoversWindow({ zeroedNow: true, summaryCal: null, cfg: cfg34(B - BOARD_CLOCK_MARGIN_S), fromS: B })).toBe(true);
    expect(zeroCoversWindow({ zeroedNow: true, summaryCal: null, cfg: cfg34(B - BOARD_CLOCK_MARGIN_S + 1), fromS: B })).toBe(false);
    expect(zeroCoversWindow({ zeroedNow: true, summaryCal: null, cfg: cfg34(B + 600), fromS: B })).toBe(false);
  });
  test('no proof is false: unknown window, pre-0.34 stamp, no stamp, not zeroed now', () => {
    expect(zeroCoversWindow({ zeroedNow: true, summaryCal: null, cfg: cfg34(B - 86400), fromS: null })).toBe(false);
    expect(zeroCoversWindow({ zeroedNow: true, summaryCal: null, cfg: { zeroed: true, calibratedAt: B - 86400, itcCountsPerC: null }, fromS: B })).toBe(false);
    expect(zeroCoversWindow({ zeroedNow: true, summaryCal: null, cfg: cfg34(0), fromS: B })).toBe(false);
    expect(zeroCoversWindow({ zeroedNow: false, summaryCal: { zeroed: true, zeroedAtS: B - 86400 }, cfg: cfg34(B - 86400), fromS: B })).toBe(false);
    expect(zeroCoversWindow({ zeroedNow: true, summaryCal: { zeroed: true, zeroedAtS: B - 86400 }, cfg: null, fromS: null })).toBe(false);
  });
  test('the fleet history (zeroedAtS) proves it when it predates the window', () => {
    expect(zeroCoversWindow({ zeroedNow: 1, summaryCal: { zeroed: true, zeroedAtS: B - 86400 }, cfg: null, fromS: B })).toBe(true);
    expect(zeroCoversWindow({ zeroedNow: 1, summaryCal: { zeroed: true, zeroedAtS: B - 60 }, cfg: null, fromS: B })).toBe(false);
    expect(zeroCoversWindow({ zeroedNow: 1, summaryCal: { zeroed: true, zeroedAtS: null }, cfg: null, fromS: B })).toBe(false);
  });
});

describe('TEM-7: the zero hold shows its age honestly', () => {
  const applied = fakeConfig({ itcCountsPerC: 77, zeroed: true, zeroTempC: 25 });
  // 0.33+ withholds a stuck reading as NaN (telemetry null) and sets TEMP_STUCK.
  const stuck = { telemetrySeen: true, tempC: null, tempStuck: true };
  const live = (tempC: number | null) => ({ telemetrySeen: true, tempC, tempStuck: false });
  test('holding while the temperature is invalid, with the age the app worked out', () => {
    // 733a's freeze: board TEMP_FROZEN from 1792321696; 55.4 h of it is about 2.3 d.
    const r = zeroHoldLine(applied, {
      board: stuck, tempJudged: true, tempValidNow: false, invalidSinceS: 1_792_321_696, nowS: 1_792_321_696 + 55.4 * 3600,
    })!;
    expect(r.v).toContain('holding the last temperature-corrected zero for about 2.3 d');
    expect(r.v).toContain('sets no time limit');
    expect(r.v).toContain('worked out by this app');
    expect(r.tone).toBe('watch');
  });
  test('an unknown start says so, never a number', () => {
    expect(zeroHoldLine(applied, { board: stuck, tempJudged: true, tempValidNow: false, invalidSinceS: null, nowS: 1 })!.v)
      .toContain('since an unknown time');
  });
  test('no config, no row; no telemetry yet, no row', () => {
    expect(zeroHoldLine(null, { board: live(21), tempJudged: true, tempValidNow: true, invalidSinceS: null, nowS: 1 })).toBeNull();
    expect(zeroHoldLine(applied, {
      board: { telemetrySeen: false, tempC: null, tempStuck: false }, tempJudged: true, tempValidNow: false, invalidSinceS: 1, nowS: 10,
    })).toBeNull();
  });

  // B4.3 review: "holding" is the FIRMWARE's rule (B3.6: finite and -45..130 °C), not the app's verdict.
  test('(a) while the app has not judged the temperature: no row if the board is correcting; holding (undated) if it is not', () => {
    expect(zeroHoldLine(applied, { board: live(21), tempJudged: false, tempValidNow: false, invalidSinceS: null, nowS: 10 })).toBeNull();
    const h = zeroHoldLine(applied, { board: stuck, tempJudged: false, tempValidNow: false, invalidSinceS: 5, nowS: 10 })!;
    expect(h.v).toContain('holding the last temperature-corrected zero since an unknown time');
    expect(h.v).toContain('cannot date it');
  });
  test('(b) the app judges the reading invalid (a pre-0.33 frozen sensor, a BOOT_BURST) but the board corrects with it', () => {
    const r = zeroHoldLine(applied, { board: live(19.625), tempJudged: true, tempValidNow: false, invalidSinceS: 1_792_321_696, nowS: 1_792_321_696 + 3600 })!;
    expect(r.v).toMatch(/^not holding: the board is correcting its zero with its reading of 19\.6 °C, a temperature this app judges not a measurement for about 1\.0 h \(since /);
    expect(r.v).not.toContain('holding the last');
    expect(r.tone).toBe('watch');
  });
  test('(d) a live frame with no temperature is a hold even while the log still looks valid', () => {
    const r = zeroHoldLine(applied, { board: live(null), tempJudged: true, tempValidNow: true, invalidSinceS: null, nowS: 10 })!;
    expect(r.v).toContain('holding the last temperature-corrected zero since an unknown time');
    expect(r.v).toContain('no reading in its -45..130 °C range');
  });
  test('the firmware range: -45 and 130 correct, -45.5 and 130.5 hold', () => {
    const v = (t: number) => zeroHoldLine(applied, { board: live(t), tempJudged: true, tempValidNow: true, invalidSinceS: null, nowS: 10 })!.v;
    expect(v(-45)).toMatch(/^not holding/);
    expect(v(130)).toMatch(/^not holding/);
    expect(v(-45.5)).toMatch(/^holding/);
    expect(v(130.5)).toMatch(/^holding/);
    expect(boardHoldsZero({ telemetrySeen: false, tempC: 20, tempStuck: true })).toBe(true);
    expect(boardHoldsZero({ telemetrySeen: false, tempC: 20, tempStuck: false })).toBeNull();
  });
});

describe('TEM-7: the zero refuses without a measured temperature', () => {
  const ok: ZeroGateInput = { tempC: 21.5, tempStuck: false, annotationsLoaded: true, excludedNow: false, gateValid: true };
  test('passes only when every input is positively valid', () => {
    expect(zeroRefusal(ok)).toBeNull();
  });
  test.each([
    ['no reading', { tempC: null }, 'no-reading'],
    ['NaN reading', { tempC: NaN }, 'no-reading'],
    ['board stuck flag', { tempStuck: true }, 'stuck-flag'],
    ['annotations not read', { annotationsLoaded: false }, 'unjudged'],
    ['open temperature annotation', { excludedNow: true }, 'annotation'],
    ['frozen run in the log', { gateValid: false }, 'frozen-log'],
    ['gate not judged', { gateValid: null }, 'unjudged'],
  ] as const)('%s refuses', (_n, over, reason) => {
    const r = zeroRefusal({ ...ok, ...over } as ZeroGateInput);
    expect(r?.reason).toBe(reason);
    expect(r?.message.startsWith(ZERO_REFUSAL_HEAD)).toBe(true);
  });
  test('the head is the plan\'s sentence', () => {
    expect(ZERO_REFUSAL_HEAD).toBe('Fix the temperature sensor first: a zero without a temperature cannot be corrected for drift');
  });

  test('real data (in-sample): the zero is refused on 733a now and at its newest row; 7402\'s newest row is excluded too', () => {
    // 733a newest sample 1792528122 (frozen at 19.625 °C): the seeded freeze and its open continuation.
    expect(excludedAt(SEEDS, A, 1_792_528_122, 'temperature')).toBe(true);
    expect(excludedAt(SEEDS, A, 1_792_600_000, 'temperature')).toBe(true);
    expect(zeroRefusal({ ...ok, tempC: 19.625, excludedNow: excludedAt(SEEDS, A, 1_792_600_000, 'temperature') })?.reason).toBe('annotation');
    // 7402 newest row 1790916576 is a bench row (BENCH excludes every purpose).
    expect(excludedAt(SEEDS, F, 1_790_916_576, 'temperature')).toBe(true);
  });
});

describe('SOC-8 / B3.2 hand-off: App SoC is the SOC-7 count, "—" unless anchored', () => {
  test('no state, no count, an unanchored count and an unchecked gap all show "—"', () => {
    expect(appCountView(null).soc).toBeNull();
    // A legacy state with the old 30-minute anchor and no count: still "—".
    expect(appCountView({ soc: 0.78, anchored: true } as any).soc).toBeNull();
    expect(appCountView({ count: { soc: 0.7, anchored: false, quietS: 600 } }).soc).toBeNull();
    expect(appCountView({ count: { soc: 0.7, anchored: true, gapUnverifiedFromS: 1 } }).soc).toBeNull();
  });
  test('an anchored count shows, with what it rests on', () => {
    const v = appCountView({ count: { soc: 0.71, anchored: true, anchorKind: 'seed12h', quietS: 1200, sinceAnchorS: 7200 } });
    expect(v.soc).toBe(0.71);
    expect(v.anchor).toBe('12-h reading');
    expect(v.quietS).toBe(1200);
    expect(v.sinceAnchorS).toBe(7200);
  });
});

/**
 * B3.2 x B4.3 integration (E4 hand-off): "App SoC" is rendered through B3.2's
 * phoneCountQualified. Synthetic states built by B3.2's own seed and step, so
 * the qualifier sees a real PhoneCount; universality across ratings and
 * chemistries, not accuracy evidence.
 */
describe('B3.2 x B4.3: App SoC through phoneCountQualified', () => {
  const NOW = 1_792_500_000;
  /** Seeded from a 12-hour reading at `tempC`, then 30 min at -0.5 A. */
  function anchored(chem: Chemistry, ah: number, tempC: number | null): SocState {
    let s = seedSocFromOcv({ epoch_s: NOW - 2400, volts: 12.6, temp_c: tempC, rested_s: 43200 }, chem, NOW - 1800)!;
    for (let i = 0; i < 30; i++) {
      s = stepSoc(s, {
        volts: 12.55, amps: -0.5, tempC: tempC ?? 25, tempValid: tempC != null, dtSeconds: 60, chemistry: chem,
        capacityAh: ah, counterCapacityAh: ah, nowS: NOW - 1800 + 60 * (i + 1),
      });
    }
    return s;
  }

  test('no count to show is "—" with no tier line, whatever the qualifier says', () => {
    const fake = { quantity: 'charge_pct', value: 70, lo: 60, hi: 80, tier: 'estimated', reason: '' } as any;
    expect(appCountFigure({ soc: null }, fake)).toEqual({ value: '—', tier: null });
  });

  test('a withheld qualifier (or none) is "—" with the reason, never the bare count', () => {
    expect(appCountFigure({ soc: 0.71 }, null)).toEqual({ value: '—', tier: 'App SoC withheld: the count has no qualifier.' });
    // The partial count the screen test used before B3.2 merged: no anchor temperature, so the qualifier withholds.
    const q = phoneCountQualified({ count: { soc: 0.712, anchored: true, anchorKind: 'rested12h', quietS: 1800, sinceAnchorS: 7200 } } as any,
      { battery: { rated_ah: 60 }, cal: { deviceId: A }, chem: Chemistry.Flooded });
    expect(q.tier).toBe('withheld');
    const f = appCountFigure({ soc: 0.712 }, q);
    expect(f.value).toBe('—');
    expect(f.tier).toBe(`App SoC withheld: ${q.reason}.`);
  });

  test.each([
    [Chemistry.Flooded, 40], [Chemistry.Flooded, 60], [Chemistry.Flooded, 100], [Chemistry.AGM, 70], [Chemistry.EFB, 60], [Chemistry.Gel, 50],
  ])('an anchored count on %s %d Ah shows the qualifier\'s displayed value and its tier and range', (chem, ah) => {
    const s = anchored(chem, ah, 25);
    expect(appCountView(s).soc).not.toBeNull();
    const q = phoneCountQualified(s, { battery: { rated_ah: ah }, cal: { deviceId: A }, chem });
    const f = appCountFigure(appCountView(s), q);
    // A 12-hour seed then 30 counted minutes qualifies (B3.2's tiering; Rough on every case today).
    expect(q.tier).not.toBe('withheld');
    expect(f.value).toBe(displayText(q).replace(/%$/, ''));
    // Whole percent (Rough: to 5), never the one-decimal bare count it replaced.
    expect(f.value).toMatch(/^≈?\d+$/);
    expect(f.tier).toBe(`App SoC: ${q.tier[0].toUpperCase()}${q.tier.slice(1)}, ${displayRange(q)}.`);
  });

  test('no battery rating: the count is never shown bare', () => {
    const s = anchored(Chemistry.Flooded, 60, 25);
    const q = phoneCountQualified(s, { battery: null, cal: { deviceId: A }, chem: Chemistry.Flooded });
    const f = appCountFigure(appCountView(s), q);
    expect(q.tier).toBe('withheld');
    expect(f).toEqual({ value: '—', tier: `App SoC withheld: ${q.reason}.` });
  });
});

/**
 * Every distinct board resting-voltage reading in the dataset's
 * estimator_state.json (analysis2/dataset, pull 2026-10-20 19:04Z): epoch,
 * ocv_method, volts, rested_s, temp_c. IN-SAMPLE REGRESSION PIN.
 */
const READINGS: Record<string, [number, number, number, number, number][]> = {
  [A]: [
    [1790681588, 1, 12.6294775, 3900, 32.625], [1790922197, 3, 12.6225338, 3900, 42.375],
    [1791044122, 2, 12.5317650, 43200, 26.375], [1791202152, 3, 12.5874777, 3900, 26.9375],
    [1791268738, 3, 12.7005720, 3900, 33.3125], [1791338120, 1, 12.7351122, 3900, 53.125],
    [1791662184, 2, 12.5378723, 43200, 47.125], [1791831761, 2, 12.6257410, 43200, 32.125],
    [1791928966, 2, 12.5829334, 43200, 43.6875], [1792100027, 2, 12.5506830, 43200, 44.375],
    [1792429999, 2, 12.5702095, 43200, 19.625], [1792508555, 3, 12.6066227, 3900, 19.625],
  ],
  [F]: [
    [1790385286, 1, 12.2454433, 3900, 43.5], [1790394355, 1, 12.1871014, 3900, 30.375],
    [1790406494, 2, 12.1318855, 43200, 37.5625], [1790520335, 1, 12.2117310, 3900, 38.625],
    [1790541951, 1, 12.1190538, 3900, 40.0625], [1790556900, 1, 12.2760658, 3900, 42.625],
  ],
};

describe('PRE-3: the board OCV line carries its tier', () => {
  const q = (dev: string, r: [number, number, number, number, number], chem = Chemistry.Flooded, cal = false) => boardOcvQualified(
    { lastOcvVolts: r[2], lastOcvTempC: r[4], lastOcvRestedS: r[3], ocvMethod: r[1] },
    { chemistry: chem },
    !excludedAt(SEEDS, dev, r[0], 'temperature'),
    cal,
  )!;

  test('real data (in-sample): nothing above Rough on either board; every 65-minute result withheld or Rough with its cap', () => {
    const tiers: Record<string, string[]> = {};
    for (const [dev, rows] of Object.entries(READINGS)) {
      tiers[dev] = rows.map((r) => {
        const x = q(dev, r);
        expect(rank(x.tier)).toBeGreaterThanOrEqual(rank('rough'));
        if (r[1] !== OcvMethod.TrueRested) expect(x.caps).toContain('board-65-prediction');
        return x.tier;
      });
    }
    // 733a: the five TrueRested readings at a valid temperature are Rough; the
    // 65-minute results and the two under the freeze are withheld.
    expect(tiers[A]).toEqual(['withheld', 'withheld', 'rough', 'withheld', 'withheld', 'withheld',
      'rough', 'rough', 'rough', 'rough', 'withheld', 'withheld']);
    expect(tiers[F].every((t) => t === 'withheld')).toBe(true);
    // The frozen-sensor reading says why.
    expect(q(A, READINGS[A][10]).reason).toContain('temperature was not measured');
  });

  test('universality: a calibrated TrueRested reading is still capped (rest under 24 h, unresolved term) - never Confirmed', () => {
    for (const chem of [Chemistry.Flooded, Chemistry.AGM, Chemistry.EFB, Chemistry.Gel]) {
      for (const v of [12.2, 12.5, 12.7]) {
        const x = q(A, [1791831761, OcvMethod.TrueRested, v, 43200, 25], chem, true);
        expect(rank(x.tier)).toBeGreaterThanOrEqual(rank('good'));
        expect(x.caps).toContain('rest-under-24h');
        if (chem !== Chemistry.Flooded) expect(x.caps).toContain('outside-validated-domain');
      }
    }
  });

  test('no reading, no line; the text names the tier', () => {
    expect(boardOcvQualified({ lastOcvVolts: null, lastOcvTempC: null, lastOcvRestedS: 0, ocvMethod: OcvMethod.None }, null, true, false)).toBeNull();
    expect(ocvTierText(q(A, READINGS[A][2]))).toMatch(/^as a charge reading: Rough - /);
    expect(ocvTierText(q(A, READINGS[A][0]))).toMatch(/^as a charge reading: Withheld - /);
  });

  // Review round 3: B3.2's rule - TODAY'S CALIBRATION DOES NOT CALIBRATE AN OLDER READING. The firmware keeps
  // lastOcv across `cal volts`, so a Config that says calibrated now proves nothing about the stored reading.
  describe('the voltage counts as calibrated only when the calibration predates the reading', () => {
    const R = 1_791_831_761;
    const raw = { lastOcvVolts: 12.70, lastOcvTempC: 25, lastOcvRestedS: 43200, ocvMethod: OcvMethod.TrueRested, lastOcvEpoch: R };
    const cfg34 = (calibratedAt: number) => ({ voltsCalibrated: true, calibratedAt, itcCountsPerC: 0, chemistry: Chemistry.Flooded });
    const tierOf = (calibratedAt: number) => {
      const c = cfg34(calibratedAt);
      return boardOcvQualified(raw, c, true, ocvVoltsCalibratedAtReading(null, c, raw.lastOcvEpoch))!;
    };
    const uncal = boardOcvQualified(raw, { chemistry: Chemistry.Flooded }, true, false)!;

    test('Config calibrated, the calibration AFTER the reading: the uncalibrated caps, tier and range', () => {
      const x = tierOf(R + 3600);
      expect(x.caps).toContain('uncalibrated-volts');
      expect(x.tier).toBe(uncal.tier);
      expect(displayRange(x)).toBe(displayRange(uncal));
      expect(x.reason).toBe(uncal.reason);
    });

    test('control: a 0.34 stamp at or before the reading credits the gain (and moves this cell up a tier, so the rule bites)', () => {
      const before = tierOf(R - 3600);
      expect(before.caps).not.toContain('uncalibrated-volts');
      expect(rank(before.tier)).toBeLessThan(rank(uncal.tier));
      expect(tierOf(R).caps).not.toContain('uncalibrated-volts');
    });

    test('no proof is false: pre-0.34 stamp, no stamp, no reading time, not calibrated now', () => {
      expect(ocvVoltsCalibratedAtReading(null, { voltsCalibrated: true, calibratedAt: R - 3600, itcCountsPerC: null }, R)).toBe(false);
      expect(ocvVoltsCalibratedAtReading(null, { voltsCalibrated: true, calibratedAt: 0, itcCountsPerC: 0 }, R)).toBe(false);
      expect(ocvVoltsCalibratedAtReading(null, cfg34(R - 3600), 0)).toBe(false);
      expect(ocvVoltsCalibratedAtReading(null, cfg34(R - 3600), null)).toBe(false);
      expect(ocvVoltsCalibratedAtReading(null, { voltsCalibrated: false, calibratedAt: R - 3600, itcCountsPerC: 0 }, R)).toBe(false);
      expect(ocvVoltsCalibratedAtReading(null, null, R)).toBe(false);
    });

    test('the fleet history (B3.2 voltsCalibratedAt) decides when it proves it', () => {
      const pre = { voltsCalibrated: false, calibratedAt: 0, itcCountsPerC: null };
      expect(ocvVoltsCalibratedAtReading({ voltsCalibrated: true, voltsCalibratedAtS: R - 1 }, pre, R)).toBe(true);
      expect(ocvVoltsCalibratedAtReading({ voltsCalibrated: true, voltsCalibratedAtS: R + 1 }, pre, R)).toBe(false);
      expect(ocvVoltsCalibratedAtReading({ voltsCalibrated: true, voltsCalibratedAtS: null }, pre, R)).toBe(false);
    });
  });
});

describe('SOH-3 Phase A: "No sharp rise reported" only with SOH_VALID', () => {
  test.each([
    [{ rinJump: true, firmware: '0.31.0', telemetryFlags: 0 }, 'Sharp rise at the last qualifying start'],
    [{ rinJump: false, firmware: '0.30.0', telemetryFlags: TFlag.SOH_VALID }, 'jump check not reported (firmware before 0.31.0)'],
    [{ rinJump: false, firmware: '0.31.0', telemetryFlags: TFlag.SOH_VALID }, 'No sharp rise reported'],
    [{ rinJump: false, firmware: '0.31.0', telemetryFlags: TFlag.AT_REST }, 'not evaluated'],
    [{ rinJump: null, firmware: null, telemetryFlags: TFlag.SOH_VALID }, 'jump check not reported'],
  ])('%o', (x, want) => {
    expect(rinJumpLine(x).value).toContain(want);
  });
});

describe('TEM-1: setup changes', () => {
  const NOW = 1_792_600_000;
  const base = { deviceId: A, fromS: NOW - 3600, toS: NOW - 600, open: false, note: '', nowS: NOW, existing: [] as DqAnnotation[] };
  const ok = (x: Parameters<typeof setupChangeAnnotation>[0]) => {
    const r = setupChangeAnnotation(x);
    if ('error' in r) throw new Error(r.error);
    return r.ok;
  };

  test('each kind writes an owner row with the deterministic id', () => {
    for (const k of SETUP_KINDS) {
      const row = ok({ ...base, kind: k.kind, note: k.kind === 'OTHER' ? 'power-cycled the board (P2)' : '' });
      expect(row.source).toBe('owner');
      expect(row.kind).toBe(k.dq);
      expect(row.id).toBe(`${A}:${k.dq}:${row.from_s}`);
      expect(row.retracted_at).toBeNull();
      if (k.point) expect(row.to_s).toBe(row.from_s);
    }
  });

  test('never loosens: every interval kind excludes current and charge; OTHER excludes like an install change', () => {
    for (const k of SETUP_KINDS) {
      const row = ok({ ...base, kind: k.kind, note: 'x' });
      for (const p of ['current', 'charge', 'crank_r'] as DqPurpose[]) {
        expect(excludedAt([row], A, row.from_s + 1, p)).toBe(!k.point);
      }
      expect(DQ_POLICY[row.kind].purposes).toContain('trend_boundary');
    }
  });

  test('never loosens: adding an owner row to the seeds never un-excludes anything (union)', () => {
    const owner = ok({ ...base, kind: 'GROUND_TEST', fromS: 1_792_300_000, toS: 1_792_310_000 });
    const purposes: DqPurpose[] = ['temperature', 'current', 'charge', 'voltage_abs', 'crank_r', 'ocv', 'time'];
    for (let t = 1_792_200_000; t <= 1_792_600_000; t += 3_600) {
      for (const p of purposes) {
        if (excludedAt(SEEDS, A, t, p)) expect(excludedAt([...SEEDS, owner], A, t, p)).toBe(true);
      }
    }
  });

  test('still open; a future start or end is refused; the end cannot precede the start', () => {
    expect(ok({ ...base, kind: 'INSTALL_CHANGE', open: true, toS: null }).to_s).toBeNull();
    expect(setupChangeAnnotation({ ...base, kind: 'INSTALL_CHANGE', fromS: NOW + 3600 })).toHaveProperty('error');
    expect(setupChangeAnnotation({ ...base, kind: 'INSTALL_CHANGE', toS: NOW + 3600 })).toHaveProperty('error');
    expect(setupChangeAnnotation({ ...base, kind: 'INSTALL_CHANGE', toS: base.fromS - 1 })).toHaveProperty('error');
    expect(setupChangeAnnotation({ ...base, kind: 'INSTALL_CHANGE', fromS: null })).toHaveProperty('error');
    expect(setupChangeAnnotation({ ...base, kind: 'OTHER', note: '  ' })).toHaveProperty('error');
    expect(setupChangeAnnotation({ ...base, deviceId: null, kind: 'GROUND_TEST' })).toHaveProperty('error');
  });

  test('an id that exists, from any source or retracted, is refused rather than silently not written', () => {
    const row = ok({ ...base, kind: 'GROUND_TEST' });
    expect(setupChangeAnnotation({ ...base, kind: 'GROUND_TEST', existing: [{ ...row, source: 'analysis' }] })).toHaveProperty('error');
    expect(setupChangeAnnotation({ ...base, kind: 'GROUND_TEST', existing: [{ ...row, retracted_at: NOW }] })).toHaveProperty('error');
  });

  test('real data (in-sample): a wall-clock time inside 733a\'s seeded +261 s clock shift is stored on the board clock', () => {
    // CLOCK_SHIFTED [1792291943, 1792340574] board, offset 261: true = board + 261.
    const trueS = 1_792_300_000 + 261;
    const row = ok({ ...base, existing: SEEDS, kind: 'GROUND_TEST', fromS: trueS, toS: trueS + 600 });
    expect(row.from_s).toBe(1_792_300_000);
    expect(row.to_s).toBe(1_792_300_600);
    expect(row.params).toMatchObject({ entered_from_s: trueS });
  });

  test('ending an open owner row now; detector/analysis rows and point kinds are not the owner\'s to end', () => {
    const open = ok({ ...base, kind: 'INSTALL_CHANGE', open: true, toS: null });
    const ended = endSetupChangeNow(open, [], NOW + 100)!;
    expect(ended.to_s).toBe(NOW + 100);
    expect(ended.id).toBe(open.id);
    expect(endSetupChangeNow({ ...open, source: 'detector' }, [], NOW)).toBeNull();
    expect(endSetupChangeNow({ ...open, to_s: NOW }, [], NOW)).toBeNull();
    expect(endSetupChangeNow(ok({ ...base, kind: 'CALIBRATION' }), [], NOW)).toBeNull();
  });

  test('local date-time parsing refuses impossible dates', () => {
    const t = parseLocalDateTime('2026-10-18 02:50', 0)!;
    const d = new Date(t * 1000);
    expect([d.getFullYear(), d.getMonth(), d.getDate(), d.getHours(), d.getMinutes()]).toEqual([2026, 9, 18, 2, 50]);
    expect(parseLocalDateTime('now', 123.7)).toBe(123);
    expect(parseLocalDateTime('2026-02-30 10:00', 0)).toBeNull();
    expect(parseLocalDateTime('18/10/2026 02:50', 0)).toBeNull();
    expect(parseLocalDateTime('2026-10-18 24:00', 0)).toBeNull();
  });
});

describe('TEM-9: reference readings', () => {
  const NOW = 1_792_600_000;
  const base = { deviceId: A, atS: NOW - 60, caseText: '23.5', method: 'thermocouple', note: '', nowS: NOW };
  test('a reading is written on the phone clock', () => {
    const r = tempReferenceFromInput(base);
    expect(r).toEqual({ ok: { device_id: A, epoch_s: NOW - 60, case_c: 23.5, method: 'thermocouple', note: null } });
    expect(tempReferenceFromInput({ ...base, caseText: '23,5' })).toHaveProperty('ok.case_c', 23.5);
  });
  test.each([
    ['not a number', { caseText: 'warm' }], ['too hot', { caseText: '120' }], ['too cold', { caseText: '-50' }],
    ['future', { atS: NOW + 3600 }], ['no time', { atS: null }], ['no device', { deviceId: null }],
  ] as const)('%s is refused', (_n, over) => {
    expect(tempReferenceFromInput({ ...base, ...over } as any)).toHaveProperty('error');
  });
});

describe('TEM-9: a second reading at the same moment is a correction, and is asked for (B4.3 review)', () => {
  const NOW = 1_792_600_000;
  const refs = [
    { device_id: A, epoch_s: NOW - 3600, case_c: 18.5, method: 'ir-thermometer', note: null },
    { device_id: 'other', epoch_s: NOW, case_c: 30, method: null, note: null },
  ];
  test('only the same device at the same second collides', () => {
    expect(sameMomentReference(refs, { device_id: A, epoch_s: NOW - 3600 })).toBe(refs[0]);
    expect(sameMomentReference(refs, { device_id: A, epoch_s: NOW - 3599 })).toBeNull();
    expect(sameMomentReference(refs, { device_id: A, epoch_s: NOW })).toBeNull();
    expect(sameMomentReference([], { device_id: A, epoch_s: NOW })).toBeNull();
  });
  test('the prompt names the value on record and the one replacing it', () => {
    const p = replaceReferencePrompt(refs[0], { case_c: 27 });
    expect(p.title).toBe(`Replace 18.5 °C at ${fmtLocalDateTimeExact(NOW - 3600)}?`);
    expect(p.message).toContain('Saving 27 °C at that moment replaces it');
    expect(p.message).toContain('enter its own time');
  });
  test('a moment off the whole minute prints its seconds; on the minute it does not', () => {
    expect(fmtLocalDateTimeExact(NOW)).toMatch(/^\d{4}-\d\d-\d\d \d\d:\d\d:\d\d$/);
    expect(fmtLocalDateTimeExact(NOW - (NOW % 60))).toMatch(/^\d{4}-\d\d-\d\d \d\d:\d\d$/);
  });
});

describe('TEM-1: a setup change is listed in the entry zone, with UTC beside it (B4.3 review)', () => {
  test('the plan\'s ground-test start reads as local time with its Z equivalent', () => {
    const fromS = Date.UTC(2026, 9, 18, 2, 50) / 1000;
    expect(fmtLocalAndUtc(fromS)).toContain('local (2026-10-18 02:50Z)');
    const line = setupChangeText({
      id: `${A}:GROUND_TEST:${fromS}`, device_id: A, kind: 'GROUND_TEST', from_s: fromS, to_s: fromS + 3600,
      source: 'owner', detector: null, detector_version: 1, params: null, note: null, retracted_at: null, created_at: 0, updated_at: 0,
    });
    expect(line).toContain(`${fmtLocalAndUtc(fromS)} to ${fmtLocalAndUtc(fromS + 3600)}`);
  });
});
