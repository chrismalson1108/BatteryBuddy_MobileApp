/**
 * E52 (Chris, 2026-12-05): the Charge figure's voltage tiers use the resting-voltage prediction with the best
 * in-car error. That is the reading less the TYPICAL settling still to come (provenance SETTLING_TYPICAL_KNOTS).
 *
 * What this pins (three adversarial reviews of 2026-12-05 found earlier builds broke several of these):
 *  - the table: its knots, 0 at 12 h and for an unknown stop, never increasing, never above the settling bound; the
 *    correction a figure applies is the table in whole millivolts;
 *  - the band: the interval in volts CONTAINS the uncorrected one. The top edge is the same; the low edge is the same
 *    or lower;
 *  - the figure, over a grid of readings, hours, temperatures, chemistries and both boards' domains: THE CORRECTION
 *    MOVES THE NUMBER, NEVER THE LABEL. The tier, caps, reason and remedies are the uncorrected figure's, the top edge
 *    is the uncorrected one exactly, and the low edge and the value are never higher. A worse corrected tier falls
 *    back to the uncorrected figure, word for word;
 *  - a parked reading and a last rest together: chargeFigure picks the same tier slot with and without the
 *    correction (round 2: a corrected reading newly Rough outranked a last rest that was raising soc_low);
 *  - so no SoC alert raises later or clears sooner (alerts.ts band, point and clear rules), including both reviews'
 *    cases where an earlier build lost a soc_low;
 *  - only a quiet reading (|I| < REST.currentThresholdA, as the knots were measured) is corrected. One under a parked
 *    load of 0.5-1.0 A keeps the pre-E52 figure, word for word;
 *  - and only after SETTLING_QUIET_S of quiet before it (round 3): the knots' readings are 10-minute load-free medians,
 *    and the first quiet rows after a wake-up read 80-130 mV low. Where the quiet run begins comes from the log
 *    (EngineStop.quietSinceS) or the live frames (LiveEngineWatch.quietSinceS); unknown is no correction. On the
 *    Corolla's real rows, the readings seconds after a wake-up keep the pre-E52 figure. Round 4: only time the log or the
 *    frames saw counts (a hole over QUIET_RUN_GAP_S breaks the log's run; frames that began after the log's end do not
 *    carry it on; a load in a watch's first second is not erased; a stalled watch vouches for nothing);
 *  - the clocks: the bound counts from the LATEST the engine can have stopped, the correction from the EARLIEST (the
 *    newest engine row). A log hole late in a park makes the bound's clock short, never the correction large. Clocks
 *    the wrong way round are bad data and are refused;
 *  - the last rest is corrected only on a rest whose engine stop the log saw (never a 65-minute prediction, a reading
 *    timed by quiet seconds, or a log that began mid-rest);
 *  - why a figure has no correction (restingVoltsFigure's `why`), and the methods panel's corrected row beside the
 *    uncorrected one, with the figure's own correction or the TRUE reason it has none (round 3: a 65-minute result and
 *    a lower-bound rest clock are named as such, not as an engine stop the log did not see; round 4: a stored 65-minute
 *    result too, and a figure rested 12 h or more says there is nothing to correct);
 *  - the registry: the constant is a data-fit with its own box, metric and date.
 */
import { CHARGING_VOLTS, Chemistry } from '../src/device/contract';
import { socFromOcv } from '../src/domain/chemistry';
import {
  beyond12hTerm, settlingBoundV, settlingCorrectedTerm, settlingTerm, settlingTypicalV, tempcoTerm, voltsTerms,
} from '../src/domain/bands';
import { socMethods } from '../src/domain/methodsSoc';
import {
  OCV_BOX, PROVENANCE, SETTLING_KNOTS, SETTLING_MIN_H, SETTLING_TYPICAL_KNOTS, VALIDATED_BOX_IDS,
} from '../src/domain/provenance';
import { combine, type Band, type Qualified, type Tier } from '../src/domain/qualifier';
import {
  LIVE_WATCH_LOG_SLACK_S, QUIET_FRAME_GAP_S, QUIET_RUN_GAP_S, SETTLING_QUIET_S, earliestStopForReading, engineStopFromLog,
  quietSinceForReading, restingVoltsFigure, settlingCorrectionV, stopForReading, type EngineStop, type LiveEngineWatch,
  type NoCorrectionWhy,
} from '../src/domain/socCharge';
import { chargeFigure, type ChargeFigureArgs, type SocState } from '../src/domain/socEstimation';
import { socLevel, shouldClear, type AlertContext } from '../src/domain/alerts';
import { chargeAlertInputs, type ChargeSummaryInputs } from '../src/domain/alertInputs';
import {
  lastRestArg, noClockWhyOf, shownChargeFigure, shownLastRest, sinceEarliestStopOf, type ShownChargeInputs,
} from '../src/domain/shownCharge';
import { isBoard65RestedS } from '../src/domain/restReadings';
import { LOG_GAP_S } from '../src/domain/restClock';
import { RAW_HORIZON_WINDOW_S } from '../test-support/backtest/truth';
import { LIVE_FRAME_GAP_S, liveEngineWatch, noteLiveEngine, resetLiveEngine } from '../src/state/liveEngine';

const FL = Chemistry.Flooded;
const AGM = Chemistry.AGM;
const NOW = 1_800_000_000;
const BAT = { rated_ah: 50, rated_cca: 640 };
/** Both boards: 733a's rests are inside the validated box (Estimated is possible there), cfae's are not. */
const BOARDS = ['441d644f733a', '1c8f5733cfae'] as const;
const CAL = { deviceId: '1c8f5733cfae' };
/**
 * E52 round 3: the log quiet for the hour before NOW (chargeFigure's quietSinceS). The voltage tier corrects a reading
 * only after SETTLING_QUIET_S of quiet before it; with none known it is the pre-E52 figure (pinned below).
 */
const QUIET_HOUR = NOW - 3600;
const grid = (from: number, to: number, step: number) => Array.from({ length: Math.round((to - from) / step) + 1 }, (_, i) => from + i * step);
const merge = (...bs: Band[]): Band => ({ terms: bs.flatMap((b) => b.terms), caps: [...new Set(bs.flatMap((b) => b.caps))] });
/** The value a voltage-tier figure carries: q.value when it has a tier, else E40's display-only number. */
const shown = (f: ReturnType<typeof chargeFigure>) => f.q.value ?? f.q.wideRangeFigure?.value ?? null;
const edges = (q: Qualified) => ({
  value: q.value ?? q.wideRangeFigure?.value ?? null, lo: q.lo ?? q.wideRangeFigure?.lo ?? null, hi: q.hi ?? q.wideRangeFigure?.hi ?? null,
});
const RANK: Record<Tier, number> = { confirmed: 0, good: 1, estimated: 2, rough: 3, withheld: 4 };
const ctx = (over: Partial<AlertContext> = {}): AlertContext => ({
  vehicleName: 'Car', telemetry: null, socState: null, soh: null, recentCranks: [], installedAt: null, lastSeenAt: null, now: NOW, ...over,
});
const LEVEL = { null: 0, low: 1, critical: 2 } as const;
const levelOf = (q: Qualified) => LEVEL[`${socLevel(ctx({ charge: q })).level}` as keyof typeof LEVEL];
/** A counter that would clear on its own, so the shown figure decides (alerts.ts shouldClear, soc rules). */
const clearing: SocState = { soc: 0.9, confidence: 0.9, restedSeconds: 7200, secondsSinceAnchor: 0, driftAh: 0, anchored: true } as SocState;
const clears = (q: Qualified) => shouldClear('soc_low', ctx({ charge: q, socState: clearing }));
/** A correction is named in the detail: tier 3's "less N mV", tier 4's "the N mV it would typically still have fallen". */
const CORRECTED = /less \d+ mV|\d+ mV it would typically still have fallen/;

describe('the typical settling table (SETTLING_TYPICAL_KNOTS)', () => {
  test('its knots, read back exactly', () => {
    expect(SETTLING_TYPICAL_KNOTS.hours).toEqual([65 / 60, 1.5, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12]);
    expect(SETTLING_TYPICAL_KNOTS.mV).toEqual([107, 100, 94, 81, 71, 63, 52, 42, 30, 21, 14, 7, 0]);
    SETTLING_TYPICAL_KNOTS.hours.forEach((h, i) => expect(settlingTypicalV(h)).toBeCloseTo(SETTLING_TYPICAL_KNOTS.mV[i] / 1000, 12));
    expect(settlingTypicalV(2.5)).toBeCloseTo((94 + 81) / 2 / 1000, 12);
  });

  test('0 at 12 h and later, and 0 for an unknown stop (no correction without a stop time)', () => {
    for (const h of [12, 12.01, 13, 24, 1000]) expect(settlingTypicalV(h)).toBe(0);
    for (const h of [null, undefined, Number.NaN, Number.POSITIVE_INFINITY]) expect(settlingTypicalV(h as number | null | undefined)).toBe(0);
    expect(settlingCorrectionV(3, false)).toBe(0);
    expect(settlingCorrectionV(3, undefined)).toBe(0);
    expect(settlingCorrectionV(null, true)).toBe(0);
    expect(settlingCorrectionV(3, true)).toBe(0.081);
  });

  test('the correction applied is the table in whole millivolts (what the label prints), and 0 where that rounds to 0', () => {
    for (const h of grid(0, 12.5, 0.01)) {
      const mv = settlingCorrectionV(h, true) * 1000;
      expect([h, Math.abs(mv - Math.round(mv)) < 1e-9]).toEqual([h, true]);
      expect([h, Math.abs(settlingCorrectionV(h, true) - settlingTypicalV(h)) <= 0.0005 + 1e-12]).toEqual([h, true]);
    }
    // 0.07 mV a minute short of 12 h: no correction, so no figure moves by an amount its label does not name.
    expect(settlingTypicalV(11.99)).toBeGreaterThan(0);
    expect(settlingCorrectionV(11.99, true)).toBe(0);
  });

  test('under 65 min it holds the 65-minute knot (the figure is withheld there by the settling cap)', () => {
    for (const h of [0, 0.25, 0.5, 1]) expect(settlingTypicalV(h)).toBeCloseTo(0.107, 12);
  });

  test('never increases with time, and never exceeds the settling bound, so the low side is never negative', () => {
    let prev = Infinity;
    for (const h of grid(0, 12, 0.01)) {
      const t = settlingTypicalV(h);
      expect(t).toBeLessThanOrEqual(prev + 1e-15);
      prev = t;
      expect([h, t <= settlingBoundV(h) + 1e-15]).toEqual([h, true]);
    }
  });
});

describe('the corrected settling band (settlingCorrectedTerm)', () => {
  test('low side bound - correction in group relaxation; high side the correction, added linearly; caps as settlingTerm', () => {
    for (const h of [0.5, SETTLING_MIN_H, 2, 6, 11.5, 11.99]) {
      for (const typ of [settlingTypicalV(h), settlingCorrectionV(h + 1, true), 0.001]) {
        const b = settlingCorrectedTerm(h, typ);
        const [settle, corr] = b.terms;
        expect(settle).toMatchObject({ id: 'settling-to-12h', group: 'relaxation', hi: 0 });
        expect(corr).toMatchObject({ id: 'settling-correction', lo: 0, addLinearly: true });
        expect(corr.group).not.toBe('relaxation');
        expect(settle.lo).toBeCloseTo(Math.max(0, settlingBoundV(h) - typ), 12);
        expect(corr.hi).toBeCloseTo(typ, 12);
        expect([...b.caps].sort()).toEqual([...settlingTerm(h).caps].sort());
      }
    }
    expect(settlingCorrectedTerm(0.5, 0.107).caps).toContain('settling-under-65min');
    // A correction of nothing (or not a number) leaves nothing on the high side.
    for (const typ of [0, -0.01, Number.NaN]) expect(settlingCorrectedTerm(3, typ).terms[1].hi).toBe(0);
  });

  test('THE INTERVAL IN VOLTS CONTAINS THE UNCORRECTED ONE: the top edge the same, exactly; the low edge the same or lower', () => {
    // The correction's clock is never shorter than the bound's (it counts from the earliest stop), so its correction is
    // the typical settling at h or at any later hour.
    for (const volts of [11.9, 12.3, 12.55, 12.8]) {
      for (const tempC of [-5, 20, 45]) {
        for (const h of grid(SETTLING_MIN_H, 11.99, 0.07)) {
          for (const later of [0, 0.5, 3]) {
            const typ = settlingCorrectionV(h + later, true);
            if (!(typ > 0)) continue;
            for (const voltsCalibrated of [false, true]) {
              const gain = voltsTerms({ voltsCalibrated, volts, isEma: false });
              const u = combine(merge(gain, settlingTerm(h), beyond12hTerm(), tempcoTerm(tempC, h)).terms);
              const c = combine(merge(gain, settlingCorrectedTerm(h, typ), beyond12hTerm(), tempcoTerm(tempC, h)).terms);
              const key = `${volts} V ${tempC} °C ${h.toFixed(2)} h +${later} cal=${voltsCalibrated}`;
              expect([key, Math.abs((volts - typ) + c.hi - (volts + u.hi)) < 1e-12]).toEqual([key, true]);
              expect([key, (volts - typ) - c.lo <= volts - u.lo + 1e-12]).toEqual([key, true]);
              // ...and the low edge drops by no more than the correction itself.
              expect([key, (volts - typ) - c.lo >= volts - u.lo - typ - 1e-12]).toEqual([key, true]);
            }
          }
        }
      }
    }
  });
});

describe('chargeFigure: the voltage tier', () => {
  const reading = (volts: number, tempC = 20) => ({ epochS: NOW, volts, amps: -0.05, tempC, tempValid: true });
  /** A known stop seen in the log: both clocks at the same second unless `earliestS` says otherwise. */
  const fig = (
    volts: number, stopS: number | null, chem = FL, tempC = 20, earliestStopS: number | null = stopS, deviceId = CAL.deviceId,
    quietSinceS: number | null = QUIET_HOUR,
  ) => chargeFigure({
    socState: null, reading: reading(volts, tempC), lastRest: null, chemistry: chem, nowS: NOW, battery: BAT, cal: { deviceId }, stopS, earliestStopS,
    quietSinceS,
  });

  test('a known stop under 12 h: the value is the reading less the typical settling, and the label says it was corrected', () => {
    for (const chem of [FL, AGM]) {
      for (const h of [65 / 60, 2, 4, 6, 8, 10, 11.5]) {
        for (const volts of [12.35, 12.6, 12.75]) {
          const f = fig(volts, NOW - h * 3600, chem);
          expect(f.label).toMatch(/^estimate, corrected for settling · \d+h after engine off$/);
          expect(shown(f)).toBeCloseTo(socFromOcv(volts - settlingCorrectionV(h, true), chem, 20) * 100, 9);
          expect(f.detail).toContain(`less ${Math.round(settlingTypicalV(h) * 1000)} mV`);
        }
      }
    }
    expect(fig(12.6, NOW - 2 * 3600).label).toBe('estimate, corrected for settling · 2h after engine off');
  });

  test('the corrected value sits below the uncorrected reading by the correction (about 12 points flooded at 2 h)', () => {
    const f = fig(12.6, NOW - 2 * 3600);
    const raw = socFromOcv(12.6, FL, 20) * 100;
    expect(raw - (shown(f) as number)).toBeGreaterThan(10);
    expect(raw - (shown(f) as number)).toBeLessThan(14);
  });

  test('no correction without the earliest stop: the reading against its range, labelled as before E52', () => {
    const plain = chargeFigure({ socState: null, reading: reading(12.6), lastRest: null, chemistry: FL, nowS: NOW, battery: BAT, cal: CAL, stopS: NOW - 2 * 3600 });
    expect(plain.label).toBe('estimate, reads high · 2h after engine off');
    expect(shown(plain)).toBeCloseTo(socFromOcv(12.6, FL, 20) * 100, 9);
    expect(plain.detail).not.toMatch(CORRECTED);
    expect(fig(12.6, NOW - 2 * 3600, FL, 20, null)).toEqual(plain);
  });

  test('an unknown stop is NOT corrected: the reading against the 65-minute range, labelled as before', () => {
    // An earliest stop alone does not correct: the bound's clock (stopS) is what says the stop is known.
    for (const earliest of [null, NOW - 5 * 3600]) {
      const f = fig(12.6, null, FL, 20, earliest);
      expect(f.label).toBe('estimate, reads high · engine-off time unknown (taken as 65 min)');
      expect(shown(f)).toBeCloseTo(socFromOcv(12.6, FL, 20) * 100, 9);
      expect(f.detail).not.toMatch(CORRECTED);
    }
  });

  test('12 h or more after the stop there is nothing to correct: the reading, labelled as before', () => {
    for (const h of [12, 14, 30]) {
      const f = fig(12.6, NOW - h * 3600);
      expect(f.label).toBe(`estimate, reads high · ${h}h after engine off`);
      expect(shown(f)).toBeCloseTo(socFromOcv(12.6, FL, 20) * 100, 9);
    }
  });

  test('the correction counts from the EARLIEST stop: never more than the typical settling at the bound\'s hours', () => {
    // Bound's clock 2 h, correction's clock 10 h: 14 mV taken off, not 94.
    const f = fig(12.6, NOW - 2 * 3600, FL, 20, NOW - 10 * 3600);
    expect(f.label).toBe('estimate, corrected for settling · 2h after engine off');
    expect(f.detail).toContain('less 14 mV');
    expect(shown(f)).toBeCloseTo(socFromOcv(12.6 - 0.014, FL, 20) * 100, 9);
    // And the detail says the two clocks differ, so "2h after engine off ... less 14 mV" is not read as 2 h's correction.
    expect(f.detail).toContain('The log places the engine stop between 2 h and 10 h before this reading: the range counts from the later time and the correction from the earlier, so it takes off the least it could.');
    // Within 15 minutes of each other the clocks are not told apart.
    expect(fig(12.6, NOW - 2 * 3600, FL, 20, NOW - 2 * 3600 - 14 * 60).detail).not.toContain('The log places');
    // Round 3: two clocks that round to the same hour are given to one decimal, not "between 5 h and 5 h".
    expect(fig(12.6, NOW - 4.6 * 3600, FL, 20, NOW - 4.9 * 3600).detail).toContain('The log places the engine stop between 4.6 h and 4.9 h before this reading');
  });

  test('an earliest stop AFTER the latest one is bad data (no single log gives it): no correction, the pre-E52 figure', () => {
    // Round 1 took the latest stop's clock here, the LARGER correction. Round 2 refuses it.
    const g = fig(12.6, NOW - 4 * 3600, FL, 20, NOW - 1 * 3600);
    expect(g).toEqual(fig(12.6, NOW - 4 * 3600, FL, 20, null));
    expect(g.label).toBe('estimate, reads high · 4h after engine off');
  });

  test('ONLY A QUIET READING IS CORRECTED: under a parked load of 0.5-1.0 A it is the pre-E52 figure, word for word', () => {
    // The knots are the fall of readings taken at |I| < 0.5 A (REST.currentThresholdA). A reading under load already
    // reads low; lowering it again takes it further from the truth. Refusing it instead (round 1's 0.5 A gate) lost the
    // soc_low and soc_critical such a draining load raises, so the voltage tier still takes it, uncorrected.
    const at = (volts: number, amps: number, h: number, earliest: boolean) => chargeFigure({
      socState: null, reading: { epochS: NOW, volts, amps, tempC: 20, tempValid: true }, lastRest: null, chemistry: FL, nowS: NOW,
      battery: BAT, cal: CAL, stopS: NOW - h * 3600, ...(earliest ? { earliestStopS: NOW - h * 3600, quietSinceS: QUIET_HOUR } : {}),
    });
    for (const amps of [-0.5, -0.6, -0.9, -1.0, 0.5, 0.9]) {
      for (const h of [2, 4, 8, 11]) {
        for (const volts of [11.95, 12.05, 12.4]) {
          const f = at(volts, amps, h, true);
          expect([amps, h, volts, f]).toEqual([amps, h, volts, at(volts, amps, h, false)]);
          // Still the voltage tier's figure (shown, or withheld for width with its number): never refused.
          expect([amps, h, volts, f.label]).toEqual([amps, h, volts, expect.stringMatching(/^estimate, reads high · /)]);
          expect(f.q.value ?? f.q.wideRangeFigure?.value).toEqual(expect.any(Number));
        }
      }
    }
    // Just under the threshold it is corrected.
    expect(at(12.4, -0.49, 4, true).label).toMatch(/^estimate, corrected for settling · /);
    expect(at(12.4, 0.49, 4, true).label).toMatch(/^estimate, corrected for settling · /);
  });

  test('the second review\'s loaded readings, 13 h after the stop: soc_critical and soc_low, as before E52', () => {
    const level = (volts: number, amps: number) => socLevel(ctx(chargeAlertInputs({
      socState: null, lastSample: { epoch_s: NOW, volts, amps, temp_c: 20 }, lastRest: null, tempValid: true,
      chargeInputs: { stop: { stopS: NOW - 13 * 3600, asOfS: NOW, earliestS: NOW - 13 * 3600 }, board: null, cal: { deviceId: '441d644f733a' } },
      battery: { chemistry: FL, rated_ah: 50, rated_cca: 640 }, deviceId: '441d644f733a',
    }, NOW))).level;
    for (const amps of [-0.6, -0.9]) {
      expect([amps, level(11.95, amps)]).toEqual([amps, 'critical']);
      expect([amps, level(12.05, amps)]).toEqual([amps, 'low']);
    }
  });

  test('under 65 minutes it stays withheld with no number at all, and is not called corrected', () => {
    // The earliest stop may be older (a hole late in the park): the bound's clock is what says it is still settling.
    for (const earliest of [NOW - 30 * 60, NOW - 3 * 3600]) {
      const f = fig(12.6, NOW - 30 * 60, FL, 20, earliest);
      expect(f.pct).toBeNull();
      expect(f.q.tier).toBe('withheld');
      expect(f.q.wideRangeFigure).toBeUndefined();
      expect(f.q.caps).toContain('settling-under-65min');
      expect(f.label).toBe('estimate, reads high · 0.5h after engine off');
      expect(f.detail).not.toMatch(CORRECTED);
      expect(f).toEqual(fig(12.6, NOW - 30 * 60, FL, 20, null));
    }
  });

  test('the caps the uncorrected figure carried are all still there (rest clock, unresolved beyond-12 h, uncalibrated volts, domain)', () => {
    for (const h of [2, 6, 9]) {
      const caps = fig(12.6, NOW - h * 3600).q.caps;
      for (const c of ['rest-under-12h', 'rest-under-24h', 'unresolved-term', 'uncalibrated-volts', 'outside-validated-domain'] as const) {
        expect([h, c, caps.includes(c)]).toEqual([h, c, true]);
      }
    }
  });
});

describe('the corrected figure against the uncorrected one, over a grid (tiers 3 and 4, both boards)', () => {
  // ⚠️ THE REVIEW'S BLOCKER 1 (2026-12-05): near empty the corrected value sits on the table's 0 % with the whole range
  // above it, so its larger half-width grew past the Rough bar: a Rough "15 % (0-45 %)" became a withheld figure and
  // the soc_low it raised was lost. The figure now falls back to the uncorrected one whenever the corrected tier is
  // worse. These hold at every point of the grid.
  type Pair = { key: string; plain: ReturnType<typeof chargeFigure>; corr: ReturnType<typeof chargeFigure>; h: number };
  const pairs: Pair[] = [];
  for (const deviceId of BOARDS) {
    for (const chem of [FL, AGM]) {
      for (const tempC of [-10, 0, 25, 40]) {
        // 65 min to 11.6 h: the hours a correction applies (none at 12 h or later, where the figure is as before).
        for (const h of Array.from({ length: 22 }, (_, i) => SETTLING_MIN_H + i * 0.5)) {
          for (const volts of grid(11.7, 12.9, 0.04)) {
            const key = `${deviceId.slice(-4)} chem ${chem} ${tempC} °C ${h.toFixed(2)} h ${volts.toFixed(2)} V`;
            const base: ChargeFigureArgs = {
              socState: null, reading: { epochS: NOW, volts, amps: -0.05, tempC, tempValid: true }, lastRest: null,
              chemistry: chem, nowS: NOW, battery: BAT, cal: { deviceId }, stopS: NOW - h * 3600,
            };
            pairs.push({ key: `t3 ${key}`, h, plain: chargeFigure(base), corr: chargeFigure({ ...base, earliestStopS: NOW - h * 3600, quietSinceS: QUIET_HOUR }) });
            if (h >= 4) {
              const rest = { volts, tempC, ageS: 3600, restedS: h * 3600, drivenSince: false, excluded: null };
              const b4: ChargeFigureArgs = { socState: null, reading: null, lastRest: rest, chemistry: chem, nowS: NOW, battery: BAT, cal: { deviceId } };
              pairs.push({ key: `t4 ${key}`, h, plain: chargeFigure(b4), corr: chargeFigure({ ...b4, lastRest: { ...rest, sinceEarliestStopS: h * 3600 } }) });
            }
          }
        }
      }
    }
  }

  test('the grid exercises both tiers, the correction and its fallback', () => {
    const applied = pairs.filter((p) => CORRECTED.test(p.corr.detail)).length;
    const fellBack = pairs.filter((p) => !CORRECTED.test(p.corr.detail) && settlingCorrectionV(p.h, true) > 0).length;
    expect(pairs.length).toBeGreaterThan(8000);
    expect(applied).toBeGreaterThan(pairs.length * 0.9);
    expect(fellBack).toBeGreaterThan(0);
    expect(pairs.some((p) => p.key.startsWith('t4') && CORRECTED.test(p.corr.detail))).toBe(true);
    // And a figure withheld for width, whose display-only number the correction moves.
    expect(pairs.some((p) => p.corr.q.tier === 'withheld' && p.corr.q.wideRangeFigure && CORRECTED.test(p.corr.detail))).toBe(true);
  });

  test('THE LABEL IS THE UNCORRECTED FIGURE\'S: the same tier, caps, reason and remedies on every pair', () => {
    // Round 1 kept a better tier where the corrected value sat nearer the middle of a range no narrower: withheld for
    // width became Rough, Rough became Estimated where 0 % or 100 % clips a side, and near full the outside-validated-
    // domain cap dropped. Round 2: never better, never worse.
    const bad: string[] = [];
    for (const p of pairs) {
      const a = p.plain.q;
      const b = p.corr.q;
      if (a.tier !== b.tier) bad.push(`${p.key}: tier ${a.tier} -> ${b.tier}`);
      if (JSON.stringify(a.caps) !== JSON.stringify(b.caps)) bad.push(`${p.key}: caps ${a.caps} -> ${b.caps}`);
      if (a.reason !== b.reason) bad.push(`${p.key}: reason ${a.reason} -> ${b.reason}`);
      if (JSON.stringify(a.unlocks) !== JSON.stringify(b.unlocks)) bad.push(`${p.key}: remedies`);
      if (p.plain.kind !== p.corr.kind) bad.push(`${p.key}: kind ${p.plain.kind} -> ${p.corr.kind}`);
    }
    expect(bad).toEqual([]);
  });

  test('the same top edge, exactly; a low edge and a value never higher', () => {
    const bad: string[] = [];
    for (const p of pairs) {
      const a = edges(p.plain.q);
      const b = edges(p.corr.q);
      if (a.value == null || b.value == null) {
        // A figure with no number at all has none either way (the settling cap, a refused temperature).
        if ((a.value == null) !== (b.value == null)) bad.push(`${p.key}: number ${a.value} -> ${b.value}`);
        continue;
      }
      // Exactly: the band makes them equal up to about 3e-13 of floating point, and an alert edge must not move by that.
      if (a.hi !== b.hi) bad.push(`${p.key}: top ${a.hi} -> ${b.hi}`);
      if ((b.lo as number) > (a.lo as number) + 1e-9) bad.push(`${p.key}: low ${a.lo} -> ${b.lo}`);
      if (b.value > a.value + 1e-9) bad.push(`${p.key}: value ${a.value} -> ${b.value}`);
    }
    expect(bad).toEqual([]);
  });

  test('a fallback is the uncorrected figure, word for word', () => {
    for (const p of pairs.filter((x) => !CORRECTED.test(x.corr.detail))) {
      expect([p.key, p.corr.label, p.corr.detail]).toEqual([p.key, p.plain.label, p.plain.detail]);
    }
  });

  test('SO NO SOC ALERT RAISES LATER OR CLEARS SOONER: the band, point and clear rules on every pair', () => {
    const bad: string[] = [];
    for (const p of pairs) {
      if (levelOf(p.corr.q) < levelOf(p.plain.q)) bad.push(`${p.key}: level ${socLevel(ctx({ charge: p.plain.q })).level} -> ${socLevel(ctx({ charge: p.corr.q })).level}`);
      if (clears(p.corr.q) && !clears(p.plain.q)) bad.push(`${p.key}: clears sooner`);
    }
    expect(bad).toEqual([]);
    // Not vacuous: the grid raises both levels and holds some alerts open.
    expect(pairs.some((p) => levelOf(p.corr.q) === LEVEL.low)).toBe(true);
    expect(pairs.some((p) => levelOf(p.corr.q) === LEVEL.critical)).toBe(true);
    expect(pairs.some((p) => !clears(p.corr.q))).toBe(true);
  });
});

describe('the review\'s two lost alerts, through the alert pass\'s own inputs (chargeAlertInputs)', () => {
  // With the first build both became withheld "0 %" figures and soc_low was not raised.
  const summary = (volts: number, tempC: number, h: number, deviceId: string, earliest: boolean): ChargeSummaryInputs => ({
    socState: null, lastSample: { epoch_s: NOW, volts, amps: -0.05, temp_c: tempC }, lastRest: null, tempValid: true,
    chargeInputs: {
      stop: { stopS: NOW - h * 3600, asOfS: NOW, ...(earliest ? { earliestS: NOW - h * 3600, quietSinceS: QUIET_HOUR } : {}) }, board: null, cal: { deviceId },
    },
    battery: { chemistry: FL, rated_ah: 50, rated_cca: 640 }, deviceId,
  });
  test.each([
    [11.96, 0, 1.5, '441d644f733a'],
    [11.94, -5, 3, '1c8f5733cfae'],
  ])('%s V at %s °C, %s h after the stop, board %s: soc_low, as before E52', (volts, tempC, h, deviceId) => {
    const before = chargeAlertInputs(summary(volts, tempC, h, deviceId, false), NOW);
    const after = chargeAlertInputs(summary(volts, tempC, h, deviceId, true), NOW);
    expect(socLevel(ctx(before)).level).toBe('low');
    expect(socLevel(ctx(after)).level).toBe('low');
    expect(after.charge?.tier).toBe('rough');
    // Near empty the corrected tier would be worse, so the alert pass reads the uncorrected figure, word for word (and
    // with the clocks and the quiet run supplied, that is the fallback's doing, not a correction that never ran).
    expect(after.charge).toEqual(before.charge);
  });
});

describe('a parked reading and a last rest together: the same tier slot with and without the correction', () => {
  // ⚠️ THE SECOND REVIEW'S BLOCKER (2026-12-05, round 2). chargeFigure takes a parked reading's figure before a last
  // rest's only when it has a tier. Round 1 let the corrected reading earn a better tier from centring, so a reading
  // withheld for width became Rough and outranked a last rest that was raising soc_low, with a wider band. Now the
  // corrected figure's tier is the uncorrected one's, so the cascade picks the same slot either way.
  const AGM_CASES = [
    // AGM 20 °C on 733a: 12.19 V now, 5.75 h after the latest stop and 9.75 h after the newest engine row; a rest of
    // 12.20 V read 1.75 h ago, 8 h into a rest the log saw stop.
    { volts: 12.19, restV: 12.2, h: 5.75, hCorr: 9.75, restH: 8, ageH: 1.75, tempC: 20 },
    // AGM 0 °C: 12.10 V both, 4.25 h / 8.25 h; the rest read 0.25 h ago, 8 h in.
    { volts: 12.1, restV: 12.1, h: 4.25, hCorr: 8.25, restH: 8, ageH: 0.25, tempC: 0 },
  ];
  const summary = (c: typeof AGM_CASES[number], clocks: boolean): ChargeSummaryInputs => ({
    socState: null,
    lastSample: { epoch_s: NOW, volts: c.volts, amps: -0.05, temp_c: c.tempC },
    lastRest: {
      epochS: NOW - c.ageH * 3600, volts: c.restV, tempC: c.tempC, restedS: c.restH * 3600, drivenSince: false,
      ...(clocks ? { sinceEarliestStopS: c.restH * 3600 } : {}),
    },
    tempValid: true,
    chargeInputs: {
      stop: { stopS: NOW - c.h * 3600, asOfS: NOW, ...(clocks ? { earliestS: NOW - c.hCorr * 3600, quietSinceS: QUIET_HOUR } : {}) },
      board: null, cal: { deviceId: '441d644f733a' },
    },
    battery: { chemistry: AGM, rated_ah: 50, rated_cca: 640 }, deviceId: '441d644f733a',
  });
  test.each(AGM_CASES)('the review\'s case: AGM %#, through the alert pass\'s own inputs: the same figure slot and soc_low as before E52', (c) => {
    const before = chargeAlertInputs(summary(c, false), NOW);
    const after = chargeAlertInputs(summary(c, true), NOW);
    expect(socLevel(ctx(before)).level).toBe('low');
    expect(socLevel(ctx(after)).level).toBe('low');
    expect(after.charge?.tier).toBe(before.charge?.tier);
  });

  test('over a grid of readings, rests, hours and both boards: the same kind, tier and caps; never a later raise or a sooner clear', () => {
    const bad: string[] = [];
    let n = 0;
    let moved = 0;
    for (const deviceId of BOARDS) {
      for (const chem of [FL, AGM]) {
        for (const tempC of [0, 20]) {
          for (const volts of grid(11.8, 12.8, 0.1)) {
            for (const restV of grid(11.8, 12.8, 0.1)) {
              for (const [h, hCorr] of [[1.5, 1.5], [4, 8], [5.75, 9.75], [8, 8]]) {
                for (const [restH, ageH] of [[4, 0.25], [8, 1.75], [8, 6]]) {
                  const rest = { volts: restV, tempC, ageS: ageH * 3600, restedS: restH * 3600, drivenSince: false, excluded: null };
                  const base: ChargeFigureArgs = {
                    socState: null, reading: { epochS: NOW, volts, amps: -0.05, tempC, tempValid: true }, lastRest: rest,
                    chemistry: chem, nowS: NOW, battery: BAT, cal: { deviceId }, stopS: NOW - h * 3600,
                  };
                  const plain = chargeFigure(base);
                  const corr = chargeFigure({
                    ...base, earliestStopS: NOW - hCorr * 3600, quietSinceS: QUIET_HOUR, lastRest: { ...rest, sinceEarliestStopS: restH * 3600 },
                  });
                  const key = `${deviceId.slice(-4)} chem ${chem} ${tempC} °C ${volts.toFixed(1)} V at ${h}/${hCorr} h, rest ${restV.toFixed(1)} V ${restH} h in, ${ageH} h ago`;
                  n += 1;
                  if (shown(corr) !== shown(plain)) moved += 1;
                  if (corr.kind !== plain.kind) bad.push(`${key}: kind ${plain.kind} -> ${corr.kind}`);
                  if (corr.q.tier !== plain.q.tier) bad.push(`${key}: tier ${plain.q.tier} -> ${corr.q.tier}`);
                  if (JSON.stringify(corr.q.caps) !== JSON.stringify(plain.q.caps)) bad.push(`${key}: caps`);
                  // The same slot: tier 3's label or tier 4's, either way.
                  if (corr.label.split(' ')[0] !== plain.label.split(' ')[0]) bad.push(`${key}: slot ${plain.label} -> ${corr.label}`);
                  if (levelOf(corr.q) < levelOf(plain.q)) bad.push(`${key}: level`);
                  if (clears(corr.q) && !clears(plain.q)) bad.push(`${key}: clears sooner`);
                }
              }
            }
          }
        }
      }
    }
    expect(bad).toEqual([]);
    expect(n).toBeGreaterThan(5000);
    // Not vacuous: the correction moved most figures.
    expect(moved).toBeGreaterThan(n / 2);
  });
});

describe('the two clocks (EngineStop.earliestS, earliestStopForReading)', () => {
  const T0 = NOW - 10 * 3600;
  /** Rows every 60 s: driving at 14.2 V (charging, 12 A) up to the stop at T0, then parked quiet at `parkedV`, with an optional hole. */
  const log = (parkedV: number, hole?: { fromS: number; toS: number }) => {
    const rows: { epoch_s: number; volts: number; amps: number }[] = [];
    for (let t = T0 - 3600; t <= NOW; t += 60) {
      if (hole && t > hole.fromS && t < hole.toS) continue;
      rows.push({ epoch_s: t, volts: t < T0 ? 14.2 : parkedV, amps: t < T0 ? 12 : -0.05 });
    }
    return rows;
  };

  test('engineStopFromLog: earliestS is the newest row at or above CHARGING_VOLTS, whatever the latest stop says', () => {
    expect(engineStopFromLog([], NOW)).toEqual({ stopS: null, asOfS: null, earliestS: null, quietSinceS: null });
    // Round 3: quiet since the first parked row (the driving rows are at the engine's rail and charging).
    expect(engineStopFromLog(log(12.6), NOW)).toEqual({ stopS: T0 - 60, asOfS: NOW, earliestS: T0 - 60, quietSinceS: T0 });
    // A hole longer than LOG_GAP_S, a crank, a park start: the latest stop moves, the earliest does not.
    const hole = { fromS: T0 + 7.6 * 3600, toS: T0 + 7.6 * 3600 + 25 * 60 };
    const s = engineStopFromLog(log(12.6, hole), NOW, { crankEpochs: [T0 + 3600], parkStartS: T0 + 2 * 3600 });
    expect(s.stopS).toBeGreaterThan(hole.fromS);
    expect(s.earliestS).toBe(T0 - 60);
    // No row at or above CHARGING_VOLTS: no earliest stop, so no correction.
    expect(engineStopFromLog(log(12.6).filter((r) => r.volts < CHARGING_VOLTS), NOW).earliestS).toBeNull();
  });

  test('earliestStopForReading: null with no stop or no sighting; never after the latest stop', () => {
    const stop: EngineStop = { stopS: NOW - 3600, asOfS: NOW, earliestS: NOW - 5 * 3600 };
    expect(earliestStopForReading(null, NOW)).toBeNull();
    expect(earliestStopForReading({ ...stop, earliestS: null }, NOW)).toBeNull();
    expect(earliestStopForReading({ stopS: stop.stopS, asOfS: stop.asOfS }, NOW)).toBeNull();   // a summary cached before E52
    expect(earliestStopForReading(stop, NOW)).toBe(NOW - 5 * 3600);
    expect(earliestStopForReading({ ...stop, earliestS: NOW - 60 }, NOW)).toBe(NOW - 3600);
    // A reading the log does not reach (stopForReading null): no stop, no correction.
    expect(stopForReading(stop, NOW + 2 * 3600)).toBeNull();
    expect(earliestStopForReading(stop, NOW + 2 * 3600)).toBeNull();
  });

  test('live frames that cover the stretch after the log: their newest engine sighting counts, never past the latest stop', () => {
    const stop: EngineStop = { stopS: NOW - 3600, asOfS: NOW - 600, earliestS: NOW - 5 * 3600 };
    const live = { sinceS: NOW - 600 + LIVE_WATCH_LOG_SLACK_S, lastEngineS: NOW - 2 * 3600 };
    expect(earliestStopForReading(stop, NOW, live)).toBe(NOW - 2 * 3600);
    expect(earliestStopForReading(stop, NOW, { ...live, lastEngineS: null })).toBe(NOW - 5 * 3600);
    // Frames that begin too late cover nothing: the log's own sighting.
    expect(earliestStopForReading(stop, NOW - 300, { ...live, sinceS: NOW - 600 + LIVE_WATCH_LOG_SLACK_S + 1 })).toBe(NOW - 5 * 3600);
  });

  test('THE REVIEW\'S CASE: a 25-minute hole 7.6 h into a 10 h park makes a 2 h bound, but corrects by 10 h\'s 14 mV, not 2 h\'s 94', () => {
    const hole = { fromS: T0 + 7.6 * 3600, toS: T0 + 7.6 * 3600 + 25 * 60 };
    const stop = engineStopFromLog(log(12.55, hole), NOW);
    const stopS = stopForReading(stop, NOW);
    const earliestStopS = earliestStopForReading(stop, NOW);
    expect((NOW - (stopS as number)) / 3600).toBeCloseTo(2, 0);
    expect(earliestStopS).toBe(T0 - 60);
    // The hole is longer than LOG_GAP_S, so the quiet run begins after it too: 2 h of quiet, past SETTLING_QUIET_S.
    const quietSinceS = quietSinceForReading(stop, NOW);
    expect(quietSinceS).toBe(stopS);
    const f = chargeFigure({
      socState: null, reading: { epochS: NOW, volts: 12.55, amps: -0.05, tempC: 20, tempValid: true }, lastRest: null,
      chemistry: FL, nowS: NOW, battery: BAT, cal: CAL, stopS, earliestStopS, quietSinceS,
    });
    expect(f.label).toBe('estimate, corrected for settling · 2h after engine off');
    expect(f.detail).toContain('less 14 mV');
    expect(shown(f)).toBeCloseTo(socFromOcv(12.55 - 0.014, FL, 20) * 100, 9);
    // What the first build did: the late clock's 94 mV, 10 points lower.
    expect(settlingCorrectionV((NOW - (stopS as number)) / 3600, true)).toBeCloseTo(0.094, 3);
  });
});

describe('the quiet run before the reading (round 3: SETTLING_QUIET_S)', () => {
  // ⚠️ THE THIRD REVIEW (2026-12-05): tier 3 gated only on the reading's own current. The knots are the fall of
  // 10-minute LOAD-FREE medians, and the first quiet rows after a wake-up read 80-130 mV low and climb back over
  // minutes. Corrected, such a reading read 12 points low against its 12-hour truth where the uncorrected one read 6.
  test('SETTLING_QUIET_S is the knots\' own load-free window (truth.ts RAW_HORIZON_WINDOW_S): 10 minutes', () => {
    expect(SETTLING_QUIET_S).toBe(RAW_HORIZON_WINDOW_S);
    expect(SETTLING_QUIET_S).toBe(600);
  });

  /** Rows every 60 s from `fromAgo` seconds before NOW down to no later than `toAgo` before it, at `amps`. */
  const run = (fromAgo: number, toAgo: number, amps: number | null, volts = 12.6) => {
    const out: { epoch_s: number; volts: number; amps: number | null }[] = [];
    for (let ago = fromAgo; ago >= toAgo; ago -= 60) out.push({ epoch_s: NOW - ago, volts, amps });
    return out;
  };
  const q = (...parts: { epoch_s: number; volts: number; amps: number | null }[][]) =>
    engineStopFromLog(parts.flat().sort((a, b) => a.epoch_s - b.epoch_s), NOW).quietSinceS;

  test('engineStopFromLog: where the run of quiet rows that ends at the newest row begins', () => {
    expect(q(run(3600, 0, -0.05))).toBe(NOW - 3600);                                     // all quiet: the log's first row
    expect(q(run(3600, 1860, 0), run(1800, 1800, -1.0), run(1795, 0, 0.1))).toBe(NOW - 1795);   // the first row after a load
    expect(q(run(3600, 1860, 0), run(1800, 1800, 0.5), run(1740, 0, 0))).toBe(NOW - 1740);       // 0.5 A is a load
    expect(q(run(3600, 1860, 0), run(1800, 1800, 0.1, 13.6), run(1740, 0, 0))).toBe(NOW - 1740); // the engine's rail
    expect(q(run(3600, 1860, 0), run(1800, 1800, null), run(1740, 0, 0))).toBe(NOW - 1740);      // an unknown current
    // Round 4: a hole longer than QUIET_RUN_GAP_S ends it (nobody saw that stretch, and a wake-up could hide there); one
    // of QUIET_RUN_GAP_S does not, nor rows 90 s apart all along. Round 3 spanned holes up to LOG_GAP_S (20 min), which
    // credited 3 h of quiet to a reading 2 min after a 19-minute hole (the fourth review).
    const at = (ago: number) => [{ epoch_s: NOW - ago, volts: 12.6, amps: 0 }];
    expect(q(run(7200, 3780, 0), at(3600 + QUIET_RUN_GAP_S + 1), run(3600, 0, 0))).toBe(NOW - 3600);
    expect(q(run(7200, 3780, 0), at(3600 + QUIET_RUN_GAP_S), run(3600, 0, 0))).toBe(NOW - 7200);
    expect(q(run(7200, 3600 + LOG_GAP_S, 0), run(3600, 0, 0))).toBe(NOW - 3600);
    const every90: { epoch_s: number; volts: number; amps: number | null }[] = [];
    for (let ago = 7200; ago >= 0; ago -= 90) every90.push({ epoch_s: NOW - ago, volts: 12.6, amps: 0 });
    expect(q(every90)).toBe(NOW - 7200);
    // The newest row not quiet: no run at all.
    expect(q(run(3600, 60, 0), run(0, 0, -0.8))).toBeNull();
    expect(q(run(3600, 60, 0), run(0, 0, null))).toBeNull();
    expect(q(run(3600, 60, 0), run(0, 0, 0, 14.1))).toBeNull();
    // Rows with no current at all (a caller that predates round 3): none is known quiet.
    expect(engineStopFromLog(run(3600, 0, 0).map(({ epoch_s, volts }) => ({ epoch_s, volts })), NOW).quietSinceS).toBeNull();
  });

  test('quietSinceForReading: the log\'s newest row, and live frames after it under stopForReading\'s coverage rule', () => {
    const stop: EngineStop = { stopS: NOW - 5 * 3600, asOfS: NOW - 300, earliestS: NOW - 5 * 3600, quietSinceS: NOW - 3 * 3600 };
    // The log's own newest row: its run.
    expect(quietSinceForReading(stop, NOW - 300)).toBe(NOW - 3 * 3600);
    expect(quietSinceForReading({ ...stop, quietSinceS: null }, NOW - 300)).toBeNull();
    expect(quietSinceForReading({ stopS: stop.stopS, asOfS: stop.asOfS, earliestS: stop.earliestS }, NOW - 300)).toBeNull();  // cached before round 3
    expect(quietSinceForReading(null, NOW)).toBeNull();
    // A reading after the log with no frames covering the stretch, or one before the log's end: unknown.
    expect(quietSinceForReading(stop, NOW)).toBeNull();
    expect(quietSinceForReading(stop, NOW - 600)).toBeNull();
    // A watch as state/liveEngine.ts builds it: `whole` when every frame was quiet, the newest frame now unless said.
    const live = (sinceS: number, quietSinceS: number | null | undefined, o: { whole?: boolean; lastFrameS?: number | null } = {}): LiveEngineWatch => ({
      sinceS, lastEngineS: null, ...(quietSinceS !== undefined ? { quietSinceS } : {}), quietWholeWatch: o.whole === true,
      ...(o.lastFrameS !== null ? { lastFrameS: o.lastFrameS ?? NOW } : {}),
    });
    // Every frame quiet, the watch begun before the log's end: the log's run carries on through the frames.
    expect(quietSinceForReading(stop, NOW, live(NOW - 1200, NOW - 1200, { whole: true }))).toBe(NOW - 3 * 3600);
    expect(quietSinceForReading(stop, NOW, live(NOW - 300, NOW - 300, { whole: true }))).toBe(NOW - 3 * 3600);
    // A load the frames saw after the log ended: the frames' run.
    expect(quietSinceForReading(stop, NOW, live(NOW - 1200, NOW - 5))).toBe(NOW - 5);
    // A load the frames saw before the log ended: the later start of the two (the log's run reaches into the frames').
    expect(quietSinceForReading(stop, NOW, live(NOW - 1200, NOW - 900))).toBe(NOW - 900);
    expect(quietSinceForReading({ ...stop, quietSinceS: NOW - 400 }, NOW, live(NOW - 1200, NOW - 900))).toBe(NOW - 400);
    // The log ending on a load inside a quiet run of frames contradicts them: unknown.
    expect(quietSinceForReading({ ...stop, quietSinceS: null }, NOW, live(NOW - 1200, NOW - 900))).toBeNull();
    expect(quietSinceForReading({ ...stop, quietSinceS: null }, NOW, live(NOW - 1200, NOW - 1200, { whole: true }))).toBeNull();
    // The log ending on a load before the watch began, the frames quiet since: the watch's start.
    expect(quietSinceForReading({ ...stop, asOfS: NOW - 1250, quietSinceS: null }, NOW, live(NOW - 1200, NOW - 1200, { whole: true }))).toBe(NOW - 1200);
    // The newest frame not quiet, a watch without the field (before round 3), or frames that begin too late: unknown.
    expect(quietSinceForReading(stop, NOW, live(NOW - 1200, null))).toBeNull();
    expect(quietSinceForReading(stop, NOW, live(NOW - 1200, undefined))).toBeNull();
    expect(quietSinceForReading(stop, NOW, live(NOW - 300 + LIVE_WATCH_LOG_SLACK_S + 1, NOW - 100))).toBeNull();
  });

  test('ROUND 4: only time the log or the frames saw counts as quiet', () => {
    const stop: EngineStop = { stopS: NOW - 5 * 3600, asOfS: NOW - 300, earliestS: NOW - 5 * 3600, quietSinceS: NOW - 3 * 3600 };
    const live = (sinceS: number, quietSinceS: number | null, o: { whole?: boolean; lastFrameS?: number | null } = {}): LiveEngineWatch => ({
      sinceS, lastEngineS: null, quietSinceS, quietWholeWatch: o.whole === true, ...(o.lastFrameS !== null ? { lastFrameS: o.lastFrameS ?? NOW } : {}),
    });
    // (1) A watch begun AFTER the log's end, quiet throughout (a reconnect, or a frame gap that restarted the watch):
    // the stretch between the log and the first frame was seen by neither, and a wake-up there is invisible to both. The
    // run counts from the watch's start; round 3 carried the log's 3 h across it.
    expect(quietSinceForReading(stop, NOW, live(NOW - 300 + LIVE_WATCH_LOG_SLACK_S, NOW - 300 + LIVE_WATCH_LOG_SLACK_S, { whole: true }))).toBe(NOW - 180);
    expect(quietSinceForReading(stop, NOW, live(NOW - 299, NOW - 299, { whole: true }))).toBe(NOW - 299);
    // (2) A watch whose first frame saw a load, quiet from the same second on (whole-second stamps): the frames' run, never
    // the log's. Round 3 read quietSinceS === sinceS as "quiet since the watch began".
    expect(quietSinceForReading({ ...stop, asOfS: NOW - 130 }, NOW, live(NOW - 30, NOW - 30))).toBe(NOW - 30);
    expect(quietSinceForReading({ ...stop, asOfS: NOW - 130 }, NOW, live(NOW - 30, NOW - 30, { whole: true }))).toBe(NOW - 30);
    expect(quietSinceForReading(stop, NOW, live(NOW - 1200, NOW - 1200))).toBe(NOW - 1200);
    // (3) A stalled watch: the newest frame more than QUIET_FRAME_GAP_S before the reading (the screen's reading carries
    // the render time) vouches for nothing after it; an unknown newest frame vouches for nothing at all. Round 4 allowed
    // a minute (LIVE_FRAME_GAP_S, where the watch breaks); the fifth review showed a wake-up fits in that (round 5).
    expect(quietSinceForReading(stop, NOW, live(NOW - 1200, NOW - 1200, { whole: true, lastFrameS: NOW - QUIET_FRAME_GAP_S }))).toBe(NOW - 3 * 3600);
    expect(quietSinceForReading(stop, NOW, live(NOW - 1200, NOW - 1200, { whole: true, lastFrameS: NOW - QUIET_FRAME_GAP_S - 1 }))).toBeNull();
    expect(quietSinceForReading(stop, NOW, live(NOW - 1200, NOW - 1200, { whole: true, lastFrameS: null }))).toBeNull();
    expect(QUIET_FRAME_GAP_S).toBeLessThan(LIVE_FRAME_GAP_S);
    // (4) A reading in the same second as the log's newest row: frames that saw a load 5 s before it (between two log
    // rows) count too. Round 3 took the log's run for that second.
    const same: EngineStop = { ...stop, asOfS: NOW };
    expect(quietSinceForReading(same, NOW, live(NOW - 1800, NOW - 5))).toBe(NOW - 5);
    expect(quietSinceForReading(same, NOW, live(NOW - 1800, NOW - 1800, { whole: true }))).toBe(NOW - 3 * 3600);
    expect(quietSinceForReading(same, NOW)).toBe(NOW - 3 * 3600);
    // ...and frames whose run began after that row cannot vouch for it.
    expect(quietSinceForReading(stop, NOW - 300, live(NOW - 1800, NOW - 100))).toBeNull();
  });

  test('chargeFigure corrects only from SETTLING_QUIET_S of quiet on; without it, the pre-E52 figure word for word', () => {
    const at = (quiet: { quietSinceS?: number | null }) => chargeFigure({
      socState: null, reading: { epochS: NOW, volts: 12.6, amps: -0.05, tempC: 20, tempValid: true }, lastRest: null,
      chemistry: FL, nowS: NOW, battery: BAT, cal: CAL, stopS: NOW - 4 * 3600, earliestStopS: NOW - 4 * 3600, ...quiet,
    });
    const plain = chargeFigure({
      socState: null, reading: { epochS: NOW, volts: 12.6, amps: -0.05, tempC: 20, tempValid: true }, lastRest: null,
      chemistry: FL, nowS: NOW, battery: BAT, cal: CAL, stopS: NOW - 4 * 3600,
    });
    expect(at({ quietSinceS: NOW - SETTLING_QUIET_S }).label).toBe('estimate, corrected for settling · 4h after engine off');
    for (const quiet of [{}, { quietSinceS: null }, { quietSinceS: NOW - SETTLING_QUIET_S + 1 }, { quietSinceS: NOW - 5 }, { quietSinceS: NOW + 60 }]) {
      expect([quiet, at(quiet)]).toEqual([quiet, plain]);
    }
  });

  test('THE THIRD REVIEW\'S CASE, on the Corolla\'s real rows (11-11): seconds after a wake-up the reading keeps the pre-E52 figure', () => {
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    const fx = require('./fixtures/fleetChargeCorolla_2026-11-11.json') as { samples: [number, number, number, number | null][] };
    const rows = fx.samples.map(([epoch_s, volts, amps, temp_c]) => ({ epoch_s, volts, amps, temp_c })).sort((a, b) => a.epoch_s - b.epoch_s);
    const at = (epochS: number, clocks: boolean) => {
      const row = rows.find((r) => r.epoch_s === epochS)!;
      const stop = engineStopFromLog(rows.filter((r) => r.epoch_s <= epochS), epochS);
      return chargeFigure({
        socState: null, reading: { epochS, volts: row.volts, amps: row.amps, tempC: row.temp_c, tempValid: true }, lastRest: null,
        chemistry: AGM, nowS: epochS + 30, battery: { rated_ah: 50, rated_cca: 680 }, cal: { deviceId: '1c8f5733ce4a' },
        stopS: stopForReading(stop, epochS),
        ...(clocks ? { earliestStopS: earliestStopForReading(stop, epochS), quietSinceS: quietSinceForReading(stop, epochS) } : {}),
      });
    };
    // A 60 s wake-up at about 1 A, 5 h into the rest: its rows, and the quiet one before it.
    const wake = rows.filter((r) => r.epoch_s >= 1794379408 && r.epoch_s <= 1794379468);
    expect(wake.map((r) => r.amps)).toEqual([-0.9, -1]);
    // Before it, an hour and more of quiet: corrected.
    expect(at(1794379371, true).label).toBe('estimate, corrected for settling · 5h after engine off');
    // 5, 25 and 135 s after it the voltage is still climbing back: the pre-E52 figure, word for word (round 2 took
    // another 60 mV off a reading already about 100 mV low).
    for (const t of [1794379473, 1794379493, 1794379603]) expect([t, at(t, true)]).toEqual([t, at(t, false)]);
    // From SETTLING_QUIET_S after the first quiet row on, corrected again; just before, not.
    const first = rows.find((r) => r.epoch_s > 1794379468)!.epoch_s;
    const later = rows.find((r) => r.epoch_s >= first + SETTLING_QUIET_S)!;
    const before = [...rows].reverse().find((r) => r.epoch_s < first + SETTLING_QUIET_S)!;
    expect(at(later.epoch_s, true).label).toMatch(/^estimate, corrected for settling · /);
    expect(at(before.epoch_s, true)).toEqual(at(before.epoch_s, false));
  });

  test('the live watch (state/liveEngine.ts): where the run of quiet frames begins; a load, an unknown current, the engine or a break ends it', () => {
    const D = 'e52-quiet-watch';
    const T = NOW - 1000;
    resetLiveEngine(D);
    noteLiveEngine(D, T, 0, 0, 12.6, -0.05);
    noteLiveEngine(D, T + 1, 1, 0, 12.6, 0.1);
    expect(liveEngineWatch(D)).toEqual({ sinceS: T, lastEngineS: null, quietSinceS: T, quietWholeWatch: true, lastFrameS: T + 1 });
    noteLiveEngine(D, T + 2, 1, 0, 12.5, -1.0);
    expect(liveEngineWatch(D)!.quietSinceS).toBeNull();
    expect(liveEngineWatch(D)!.quietWholeWatch).toBe(false);
    noteLiveEngine(D, T + 3, 1, 0, 12.5, 0.1);
    expect(liveEngineWatch(D)!.quietSinceS).toBe(T + 3);
    expect(liveEngineWatch(D)!.quietWholeWatch).toBe(false);   // round 4: the load stays seen for the rest of the watch
    noteLiveEngine(D, T + 4, 1, 0, 12.5, null);
    expect(liveEngineWatch(D)!.quietSinceS).toBeNull();
    noteLiveEngine(D, T + 5, 1, 0, 12.5, 0);
    noteLiveEngine(D, T + 200, 195, 0, 12.5, 0);
    expect(liveEngineWatch(D)).toEqual({ sinceS: T + 200, lastEngineS: null, quietSinceS: T + 200, quietWholeWatch: true, lastFrameS: T + 200 });
    noteLiveEngine(D, T + 201, 1, 0, 13.8, 0.2);
    expect(liveEngineWatch(D)!.quietSinceS).toBeNull();
    // Round 4 (the fourth review): a load in the watch's first frame, then a quiet frame in the same second (frames every
    // 500 ms, stamped in whole seconds). The stamps are those of a watch quiet throughout; quietWholeWatch tells them apart.
    resetLiveEngine(D);
    noteLiveEngine(D, T, 0, 0, 12.45, -1.0);
    noteLiveEngine(D, T, 0.5, 0, 12.46, 0.0);
    expect(liveEngineWatch(D)).toEqual({ sinceS: T, lastEngineS: null, quietSinceS: T, quietWholeWatch: false, lastFrameS: T });
    // A caller that passes no current: never quiet, so never corrected.
    resetLiveEngine(D);
    noteLiveEngine(D, T, 0, 0, 12.6);
    expect(liveEngineWatch(D)!.quietSinceS).toBeNull();
    // Round 5 (the fifth review): a frame gap over QUIET_FRAME_GAP_S ends the quiet run, and the watch no longer saw every
    // frame quiet, though only a gap over LIVE_FRAME_GAP_S breaks the watch. A gap of QUIET_FRAME_GAP_S exactly does not.
    resetLiveEngine(D);
    noteLiveEngine(D, T, 0, 0, 12.6, 0.1);
    noteLiveEngine(D, T + QUIET_FRAME_GAP_S, QUIET_FRAME_GAP_S, 0, 12.6, 0.1);
    expect(liveEngineWatch(D)).toEqual({ sinceS: T, lastEngineS: null, quietSinceS: T, quietWholeWatch: true, lastFrameS: T + QUIET_FRAME_GAP_S });
    noteLiveEngine(D, T + 2 * QUIET_FRAME_GAP_S + 1, QUIET_FRAME_GAP_S + 0.5, 0, 12.6, 0.1);
    expect(liveEngineWatch(D)).toEqual({
      sinceS: T, lastEngineS: null, quietSinceS: T + 2 * QUIET_FRAME_GAP_S + 1, quietWholeWatch: false, lastFrameS: T + 2 * QUIET_FRAME_GAP_S + 1,
    });
    noteLiveEngine(D, T + 2 * QUIET_FRAME_GAP_S + 2, 1, 0, 12.6, 0.1);
    expect(liveEngineWatch(D)!.quietSinceS).toBe(T + 2 * QUIET_FRAME_GAP_S + 1);
    expect(liveEngineWatch(D)!.quietWholeWatch).toBe(false);
    resetLiveEngine(D);
  });

  test('the two screens: the fleet card\'s logged reading, quiet for hours, is corrected; the vehicle screen\'s live one 5 s after a wake-up is not', () => {
    const sum: ShownChargeInputs = {
      socState: null, lastSample: { epoch_s: NOW - 60, volts: 12.6, amps: -0.05, temp_c: 20 }, tempValid: true,
      chargeInputs: {
        stop: { stopS: NOW - 5 * 3600, asOfS: NOW - 60, earliestS: NOW - 5 * 3600, quietSinceS: NOW - 3 * 3600 }, board: null, cal: { deviceId: CAL.deviceId },
      },
      battery: { chemistry: FL, rated_ah: 50, rated_cca: 640 }, deviceId: CAL.deviceId,
    };
    const live = (amps: number, quietSinceS: number | null, whole = false) => ({
      socState: null, reading: { epochS: NOW, volts: 12.5, amps, tempC: 20 }, board: null,
      engine: { sinceS: NOW - 1800, lastEngineS: null, quietSinceS, quietWholeWatch: whole, lastFrameS: NOW },
    });
    expect(shownChargeFigure(sum, NOW).label).toBe('estimate, corrected for settling · 5h after engine off');
    expect(shownChargeFigure(sum, NOW, live(0.1, NOW - 5)).label).toBe('estimate, reads high · 5h after engine off');
    expect(shownChargeFigure(sum, NOW, live(0.1, NOW - 5)).detail).not.toMatch(CORRECTED);
    // 10 minutes on, or quiet since the watch began (the log's run continues it): corrected.
    expect(shownChargeFigure(sum, NOW, live(0.1, NOW - SETTLING_QUIET_S)).label).toBe('estimate, corrected for settling · 5h after engine off');
    expect(shownChargeFigure(sum, NOW, live(0.1, NOW - 1800, true)).label).toBe('estimate, corrected for settling · 5h after engine off');
  });

  test('ROUND 4, THE FOURTH REVIEW\'S CASE: a reconnect after a wake-up the phone did not see; corrected only once a log or the frames cover the stretch', () => {
    // The log is synced to asOfS, quiet for 3 h. The link drops; a 1 A wake-up is logged by the board but not yet synced.
    // The new watch's first frame is 110 s after asOfS (inside LIVE_WATCH_LOG_SLACK_S), quiet since. The live reading 5 s
    // into the watch still reads about 100 mV low. Round 3 corrected it, crediting the log's 3 h across the gap.
    const asOfS = NOW - 115;
    const stop: EngineStop = { stopS: NOW - 5 * 3600, asOfS, earliestS: NOW - 5 * 3600, quietSinceS: NOW - 3 * 3600 };
    const sum: ShownChargeInputs = {
      socState: null, lastSample: { epoch_s: asOfS, volts: 12.6, amps: -0.05, temp_c: 20 }, tempValid: true,
      chargeInputs: { stop, board: null, cal: { deviceId: CAL.deviceId } },
      battery: { chemistry: FL, rated_ah: 50, rated_cca: 640 }, deviceId: CAL.deviceId,
    };
    const watch = { sinceS: asOfS + 110, lastEngineS: null, quietSinceS: asOfS + 110, quietWholeWatch: true, lastFrameS: NOW };
    const at = (nowS: number, s: ShownChargeInputs) =>
      shownChargeFigure(s, nowS, { socState: null, reading: { epochS: nowS, volts: 12.5, amps: 0.1, tempC: 20 }, board: null, engine: { ...watch, lastFrameS: nowS } });
    expect(at(NOW, sum).label).toBe('estimate, reads high · 5h after engine off');
    // The first sync brings the wake rows: still the pre-E52 figure, the log's run now starting after the wake.
    const log = [
      ...Array.from({ length: 181 }, (_, k) => ({ epoch_s: NOW - 3 * 3600 + 60 * k, volts: 12.6, amps: -0.05 })).filter((r) => r.epoch_s <= asOfS),
      { epoch_s: asOfS + 40, volts: 12.55, amps: -1.0 }, { epoch_s: asOfS + 100, volts: 12.5, amps: -1.0 },
      { epoch_s: asOfS + 105, volts: 12.5, amps: 0 }, { epoch_s: NOW, volts: 12.5, amps: 0 },
    ];
    const synced = { ...engineStopFromLog(log, NOW), stopS: NOW - 5 * 3600, earliestS: NOW - 5 * 3600 };
    expect(synced.quietSinceS).toBe(asOfS + 105);
    expect(at(NOW, { ...sum, chargeInputs: { stop: synced, board: null, cal: { deviceId: CAL.deviceId } } }).label).toBe('estimate, reads high · 5h after engine off');
    // With no sync, the frames' own run: corrected once they have watched SETTLING_QUIET_S of quiet.
    expect(at(asOfS + 110 + SETTLING_QUIET_S - 1, sum).label).toMatch(/^estimate, reads high · /);
    expect(at(asOfS + 110 + SETTLING_QUIET_S, sum).label).toMatch(/^estimate, corrected for settling · /);
  });

  test('ROUND 5, THE FIFTH REVIEW\'S CASES: a wake-up inside a frame gap the watch spans, and a stalled link, are not counted as quiet', () => {
    const D = 'e52-round5';
    const sumOf = (stop: EngineStop): ShownChargeInputs => ({
      socState: null, lastSample: { epoch_s: stop.asOfS!, volts: 12.6, amps: -0.05, temp_c: 20 }, tempValid: true,
      chargeInputs: { stop, board: null, cal: { deviceId: CAL.deviceId } },
      battery: { chemistry: FL, rated_ah: 50, rated_cca: 640 }, deviceId: CAL.deviceId,
    });
    const screen = (s: ShownChargeInputs, nowS: number) =>
      shownChargeFigure(s, nowS, { socState: null, reading: { epochS: nowS, volts: 12.5, amps: 0.1, tempC: 20 }, board: null, engine: liveEngineWatch(D) });
    // Frames every second from `from` to `to`, the first `gapS` after the frame before it.
    const frames = (from: number, to: number, gapS: number, amps = 0.1) => {
      for (let t = from; t <= to; t++) noteLiveEngine(D, t, t === from ? gapS : 1, 0, 12.5, amps);
    };

    // (A) The log was synced 200 s ago, quiet for 3 h; the frames have been quiet since before that, so they carry the
    // log's run on. Then 50 s with no frame, the link still up (the watch spans it: under LIVE_FRAME_GAP_S), in which a
    // 30 s, 1 A wake-up comes and goes unseen; then quiet frames again. 20 s after the wake the reading still reads
    // 80-130 mV low. Round 4 credited the log's 3 h and corrected it.
    const stopA: EngineStop = { stopS: NOW - 5 * 3600, asOfS: NOW - 200, earliestS: NOW - 5 * 3600, quietSinceS: NOW - 3 * 3600 };
    resetLiveEngine(D);
    frames(NOW - 1500, NOW - 80, 0);
    frames(NOW - 30, NOW, 50);
    expect(liveEngineWatch(D)).toEqual({ sinceS: NOW - 1500, lastEngineS: null, quietSinceS: NOW - 30, quietWholeWatch: false, lastFrameS: NOW });
    expect(quietSinceForReading(stopA, NOW, liveEngineWatch(D))).toBe(NOW - 30);
    expect(screen(sumOf(stopA), NOW).label).toBe('estimate, reads high · 5h after engine off');
    // The frames' own run from the first frame after the gap: corrected once they have watched SETTLING_QUIET_S of it.
    frames(NOW + 1, NOW - 30 + SETTLING_QUIET_S, 1);
    expect(screen(sumOf(stopA), NOW - 30 + SETTLING_QUIET_S - 1).label).toMatch(/^estimate, reads high · /);
    expect(screen(sumOf(stopA), NOW - 30 + SETTLING_QUIET_S).label).toMatch(/^estimate, corrected for settling · /);
    // A gap of QUIET_FRAME_GAP_S exactly is watched: the log's run carries on, corrected.
    resetLiveEngine(D);
    frames(NOW - 1500, NOW - QUIET_FRAME_GAP_S, 0);
    frames(NOW, NOW, QUIET_FRAME_GAP_S);
    expect(quietSinceForReading(stopA, NOW, liveEngineWatch(D))).toBe(NOW - 3 * 3600);
    expect(screen(sumOf(stopA), NOW).label).toBe('estimate, corrected for settling · 5h after engine off');
    // The next sync, with the board's rows of the wake: the later of the two starts, still not corrected.
    resetLiveEngine(D);
    frames(NOW - 1500, NOW - 80, 0);
    frames(NOW - 30, NOW, 50);
    const synced: EngineStop = { ...stopA, asOfS: NOW - 10, quietSinceS: NOW - 40 };
    expect(quietSinceForReading(synced, NOW, liveEngineWatch(D))).toBe(NOW - 30);
    expect(screen(sumOf(synced), NOW).label).toBe('estimate, reads high · 5h after engine off');

    // (B) A stall: the frames saw a load end 600 s before the render and stopped 55 s before it, the link still up.
    // The screen re-renders on the minute with the frame from 545 s after the load. Round 4 (a minute's allowance)
    // corrected it; the same frame rendered when it came read high.
    const stopB: EngineStop = { stopS: NOW - 5 * 3600, asOfS: NOW - 200, earliestS: NOW - 5 * 3600, quietSinceS: NOW - 600 };
    const stall = (lastFrameS: number) => {
      resetLiveEngine(D);
      frames(NOW - 700, NOW - 601, 0, -1.0);
      frames(NOW - 600, lastFrameS, 1);
    };
    stall(NOW - 55);
    expect(liveEngineWatch(D)).toEqual({ sinceS: NOW - 700, lastEngineS: null, quietSinceS: NOW - 600, quietWholeWatch: false, lastFrameS: NOW - 55 });
    expect(quietSinceForReading(stopB, NOW, liveEngineWatch(D))).toBeNull();
    expect(screen(sumOf(stopB), NOW).label).toBe('estimate, reads high · 5h after engine off');
    expect(screen(sumOf(stopB), NOW - 55).label).toBe('estimate, reads high · 5h after engine off');
    // Frames up to the render: corrected. A newest frame QUIET_FRAME_GAP_S old still vouches; one second older does not.
    stall(NOW);
    expect(screen(sumOf(stopB), NOW).label).toBe('estimate, corrected for settling · 5h after engine off');
    stall(NOW - QUIET_FRAME_GAP_S);
    expect(quietSinceForReading(stopB, NOW, liveEngineWatch(D))).toBe(NOW - 600);
    stall(NOW - QUIET_FRAME_GAP_S - 1);
    expect(quietSinceForReading(stopB, NOW, liveEngineWatch(D))).toBeNull();
    resetLiveEngine(D);
  });
});

describe('chargeFigure: the last rest', () => {
  const rest = (restedS: number | null, sinceEarliestStopS?: number | null) =>
    ({ volts: 12.6, tempC: 20, ageS: 3 * 86400, restedS, drivenSince: false, excluded: null, ...(sinceEarliestStopS !== undefined ? { sinceEarliestStopS } : {}) });
  const fig = (restedS: number | null, sinceEarliestStopS?: number | null) =>
    chargeFigure({ socState: null, reading: null, lastRest: rest(restedS, sinceEarliestStopS), chemistry: FL, nowS: NOW, battery: BAT, cal: CAL });

  test('a rest read before 12 h whose engine stop the log saw is corrected the same way, and says so', () => {
    const f = fig(5 * 3600, 5 * 3600);
    expect(shown(f)).toBeCloseTo(socFromOcv(12.6 - settlingTypicalV(5), FL, 20) * 100, 9);
    expect(f.detail).toContain('the 63 mV it would typically still have fallen by 12 hours is taken off');
    expect(f.label).toMatch(/^last rest, /);
    // Its own clock, when longer: 7 h since the newest engine row, read 5 h after the latest stop. The detail says
    // which clock the correction counts from.
    expect(fig(5 * 3600, 7 * 3600).detail).toContain('It was read 5 h into that rest; the engine was last seen running 7 h before it, and counted from then, the 42 mV it would');
    expect(fig(5 * 3600, 5 * 3600).detail).toContain('It was read 5 h into that rest, so the 63 mV it would');
    // Round 3: not "read 5 h into that rest; the engine was last seen running 5 h before it".
    expect(fig(4.6 * 3600, 4.9 * 3600).detail).toContain('It was read 4.6 h into that rest; the engine was last seen running 4.9 h before it, and counted from then,');
  });

  test('a clock shorter than the rest itself is bad data (a cached sinceEarliestStopS under restedS): no correction', () => {
    const plain = fig(8 * 3600);
    for (const since of [6 * 3600, 8 * 3600 - 1, 0, -60]) {
      expect([since, fig(8 * 3600, since)]).toEqual([since, plain]);
    }
  });

  test('without that clock it is not: a 65-minute prediction, quiet seconds, a log begun mid-rest, a cached summary', () => {
    for (const [restedS, since] of [[3900, undefined], [5 * 3600, undefined], [5 * 3600, null]] as const) {
      const f = fig(restedS, since);
      expect(shown(f)).toBeCloseTo(socFromOcv(12.6, FL, 20) * 100, 9);
      expect(f.detail).not.toMatch(/mV/);
    }
  });

  test('a rest read at 12 h or more, or with an unknown rest time, is not', () => {
    for (const r of [12 * 3600, 20 * 3600, null]) {
      const f = fig(r, r);
      expect(shown(f)).toBeCloseTo(socFromOcv(12.6, FL, 20) * 100, 9);
      expect(f.detail).not.toMatch(/mV/);
    }
  });
});

describe('why a resting-voltage figure has no correction (restingVoltsFigure)', () => {
  const at = (o: {
    volts?: number; tempC?: number; restedS?: number | null; since?: number | null; asked?: boolean; showWide?: boolean;
    noClockWhy?: 'prediction' | 'lower-bound';
  }) => restingVoltsFigure({
    volts: o.volts ?? 12.6, tempC: o.tempC ?? 20, tempValid: true, restedS: o.restedS === undefined ? 5 * 3600 : o.restedS, chem: FL,
    extraCaps: ['single-observation'], settlingCorrected: o.asked ?? true, sinceEarliestStopS: o.since === undefined ? 5 * 3600 : o.since,
    showWide: o.showWide ?? true, ...(o.noClockWhy ? { noClockWhy: o.noClockWhy } : {}),
  });
  test('each reason, and none with a correction', () => {
    const cases: [NoCorrectionWhy | undefined, Parameters<typeof at>[0]][] = [
      [undefined, {}],
      ['not-asked', { asked: false }],
      ['no-stop', { restedS: null }],
      ['under-65-min', { restedS: 30 * 60, since: 30 * 60 }],
      ['no-engine-sighting', { since: null }],
      ['prediction', { since: null, noClockWhy: 'prediction' }],
      ['lower-bound', { since: null, noClockWhy: 'lower-bound' }],
      // Round 4: with no clock, rested 12 h or more on the bound's clock: nothing to correct on any clock, and it says so.
      ['rested-12h', { restedS: 12 * 3600, since: null }],
      ['rested-12h', { restedS: 11.99 * 3600, since: null, noClockWhy: 'lower-bound' }],
      ['rested-12h', { restedS: 20 * 3600, since: null }],
      ['clocks-disagree', { since: 4 * 3600 }],
      ['none-left', { restedS: 12 * 3600, since: 12 * 3600 }],
      ['none-left', { restedS: 11.99 * 3600, since: 11.99 * 3600 }],
      ['less-certain', { volts: 12.0, tempC: -10, restedS: 2 * 3600, since: 2 * 3600 }],
    ];
    for (const [why, o] of cases) {
      const r = at(o);
      expect([o, r.why]).toEqual([o, why]);
      expect([o, r.corrV > 0]).toEqual([o, why === undefined]);
    }
  });
  test('withheld for width with no number asked for (showWide off): nothing to move; asked for, the display-only number moves', () => {
    // Find a figure withheld for width: 65 min after the stop, where the settling bound is widest.
    const o = { volts: 12.3, tempC: 20, restedS: 65 * 60, since: 65 * 60 };
    const off = at({ ...o, showWide: false });
    expect(off.q.tier).toBe('withheld');
    expect(off.why).toBe('withheld');
    expect(off.corrV).toBe(0);
    const on = at(o);
    expect(on.q.tier).toBe('withheld');
    expect(on.why).toBeUndefined();
    expect(on.corrV).toBeCloseTo(0.107, 9);
    expect(on.q.wideRangeFigure!.value).toBeCloseTo(socFromOcv(12.3 - 0.107, FL, 20) * 100, 9);
    // The top of the display-only range is the uncorrected one, exactly.
    const plain = at({ ...o, asked: false });
    expect(on.q.wideRangeFigure!.hi).toBe(plain.q.wideRangeFigure!.hi);
    expect(on.q.reason).toBe(plain.q.reason);
  });
});

describe('sinceEarliestStopOf: which rests carry the correction\'s clock', () => {
  const rest = { engineOff: true, stopGapS: 60 };
  const best = { kind: 'direct' as const, parkedS: 5 * 3600, restedS: 5 * 3600 };
  test('a reading read off the battery, in a rest whose engine stop the log saw: parked seconds plus the stop gap', () => {
    expect(sinceEarliestStopOf(rest, best)).toBe(5 * 3600 + 60);
    expect(sinceEarliestStopOf({ engineOff: true, stopGapS: 0 }, best)).toBe(5 * 3600);
  });
  test('none for a prediction, a settling reading, a log begun mid-rest, an unknown stop gap, or a reading timed by quiet seconds', () => {
    expect(sinceEarliestStopOf(rest, { ...best, kind: 'prediction' })).toBeNull();
    expect(sinceEarliestStopOf(rest, { ...best, kind: 'settling' })).toBeNull();
    expect(sinceEarliestStopOf({ engineOff: false, stopGapS: 60 }, best)).toBeNull();
    expect(sinceEarliestStopOf({ engineOff: true, stopGapS: null }, best)).toBeNull();
    expect(sinceEarliestStopOf({ engineOff: true }, best)).toBeNull();
    expect(sinceEarliestStopOf(rest, { ...best, parkedS: null })).toBeNull();
    expect(sinceEarliestStopOf(rest, { ...best, parkedS: 5 * 3600, restedS: 6 * 3600 })).toBeNull();
    expect(sinceEarliestStopOf(rest, { ...best, parkedS: Number.NaN })).toBeNull();
  });
  test('round 3: why there is none, when the log says (noClockWhyOf), for the methods panel', () => {
    expect(noClockWhyOf(rest, best)).toBeNull();                                            // it has a clock
    expect(noClockWhyOf(rest, { ...best, kind: 'prediction' })).toBe('prediction');
    expect(noClockWhyOf({ engineOff: false, stopGapS: null }, { ...best, kind: 'prediction' })).toBe('prediction');
    expect(noClockWhyOf(rest, { ...best, parkedS: null })).toBe('lower-bound');            // quiet seconds
    expect(noClockWhyOf(rest, { ...best, restedS: 6 * 3600 })).toBe('lower-bound');        // restedS not parkedS
    expect(noClockWhyOf({ engineOff: false, stopGapS: 60 }, best)).toBeNull();             // the log did not see the stop
    expect(noClockWhyOf({ engineOff: true, stopGapS: null }, best)).toBeNull();
    expect(noClockWhyOf(rest, { ...best, kind: 'settling' })).toBeNull();
  });
});

describe('the methods panel', () => {
  const base = {
    coulombPct: null, coulombSource: null, restedOcv: 12.6, restedOcvTempC: 20, restedOcvTempValid: true,
    liveVolts: null, liveTempC: null, liveTempValid: true, chemistry: FL,
  } as const;
  const by = (rows: ReturnType<typeof socMethods>, id: string) => rows.find((r) => r.id === id)!;

  test('the corrected row sits right after the uncorrected one and carries the correction', () => {
    const rows = socMethods({ ...base, restedOcvRestedS: 2 * 3600, restedOcvSinceEarliestStopS: 2 * 3600 });
    const ids = rows.map((r) => r.id);
    expect(ids.indexOf('ocv-settling-corrected')).toBe(ids.indexOf('ocv') + 1);
    const c = by(rows, 'ocv-settling-corrected');
    expect(c.value).toBeCloseTo(socFromOcv(12.6 - 0.094, FL, 20) * 100, 9);
    expect(c.caveat).toBe('94 mV taken off for the settling still to come; the range still reaches past the largest fall seen, and the tier is the row above\'s.');
    expect(c.qualified!.tier).toBe(by(rows, 'ocv').qualified!.tier);
    expect(c.qualified!.caps).toContain('single-observation');
    expect(by(rows, 'ocv').value).toBeCloseTo(socFromOcv(12.6, FL, 20) * 100, 9);
    expect(c.basis).toMatch(/none had a clearly lower error\. The one nominally lower, by up to 12 mV, pulls every reading toward/);
  });

  test('without the correction it equals the uncorrected row and says why', () => {
    const cases: [number | null, number | null | undefined, RegExp][] = [
      [12 * 3600, 12 * 3600, /^The engine was last seen running 12 hours or more before this reading/],
      // Round 3 (the review's case): the rest began 11.7 h before, but the engine was last seen 12 h before.
      [11.7 * 3600, 12 * 3600, /^The engine was last seen running 12 hours or more before this reading/],
      [null, null, /^How long it had rested is not known/],
      [2 * 3600, undefined, /^The log did not see the engine stop/],
      [2 * 3600, null, /^The log did not see the engine stop/],
      [5 * 3600, 4 * 3600, /^The log’s times for this rest disagree/],
    ];
    for (const [restedOcvRestedS, restedOcvSinceEarliestStopS, why] of cases) {
      const rows = socMethods({ ...base, restedOcvRestedS, ...(restedOcvSinceEarliestStopS !== undefined ? { restedOcvSinceEarliestStopS } : {}) });
      const c = by(rows, 'ocv-settling-corrected');
      expect(c.value).toBeCloseTo(by(rows, 'ocv').value as number, 9);
      expect(c.caveat).toMatch(why);
      expect(c.caveat).toMatch(/the same as the row above\.$/);
    }
  });

  test('THE THIRD REVIEW\'S CASE: a 65-minute result, or a lower-bound rest clock, is named as such, not as an engine stop the log missed', () => {
    // The log saw the engine stop, but the rest's figure is the board's 65-minute reading: it has no clock because it is
    // already an estimate of the 12-hour voltage. Round 2 said "The log did not see the engine stop before this reading".
    const pred = by(socMethods({ ...base, restedOcvRestedS: 3900, restedOcvNoClockWhy: 'prediction' }), 'ocv-settling-corrected');
    expect(pred.caveat).toBe('This is a 65-minute result (the board’s, or rebuilt from its log with its rules), already an estimate of the 12-hour voltage, so no correction is applied: the same as the row above.');
    const lower = by(socMethods({ ...base, restedOcvRestedS: 5 * 3600, restedOcvNoClockWhy: 'lower-bound' }), 'ocv-settling-corrected');
    expect(lower.caveat).toMatch(/^How long it had rested is known only as a lower bound/);
    expect(lower.caveat).toBe('How long it had rested is known only as a lower bound (it was not timed from the engine stop), so no correction is applied: the same as the row above.');
    // Without a reason from the log, the engine stop it did not see.
    expect(by(socMethods({ ...base, restedOcvRestedS: 5 * 3600, restedOcvNoClockWhy: null }), 'ocv-settling-corrected').caveat)
      .toMatch(/^The log did not see the engine stop/);
    // Round 4: rested 12 h or more with no clock: nothing to correct, not a missing engine stop.
    expect(by(socMethods({ ...base, restedOcvRestedS: 43200, restedOcvNoClockWhy: null }), 'ocv-settling-corrected').caveat)
      .toMatch(/^It had rested 12 hours or more before this reading/);
    // A clock, when there is one, wins over any reason.
    expect(by(socMethods({ ...base, restedOcvRestedS: 2 * 3600, restedOcvSinceEarliestStopS: 2 * 3600, restedOcvNoClockWhy: 'prediction' }), 'ocv-settling-corrected').caveat)
      .toMatch(/^94 mV taken off/);
  });

  test('ROUND 4: the stored fallback\'s 65-minute result is named as one too, on the vehicle screen\'s own path', () => {
    // No settled rest, so shownLastRest quotes the newest stored reading rested 65 min or more: the board's 65-minute
    // result. Round 3 left it without a reason, so the row said the log had not seen the engine stop.
    const caveat = (stored: { epoch_s: number; volts: number; temp_c: number | null; rested_s: number; soc_method?: string | null }) => {
      const rest = shownLastRest({ rests: [], stored: [stored], nowS: NOW, annotations: [], deviceId: CAL.deviceId, log: [], invalidAt: () => false });
      const arg = lastRestArg(rest, NOW)!;
      return by(socMethods({
        ...base, restedOcv: arg.volts, restedOcvTempC: arg.tempC, restedOcvTempValid: arg.tempValid === true, restedOcvRestedS: arg.restedS ?? null,
        restedOcvSinceEarliestStopS: arg.sinceEarliestStopS ?? null, restedOcvNoClockWhy: arg.noClockWhy ?? null,
      }), 'ocv-settling-corrected').caveat;
    };
    expect(caveat({ epoch_s: NOW - 3600, volts: 12.6, temp_c: 20, rested_s: 3900 })).toMatch(/^This is a 65-minute result/);
    expect(caveat({ epoch_s: NOW - 3600, volts: 12.6, temp_c: 20, rested_s: 3960 })).toMatch(/^This is a 65-minute result/);
    // A board 12-hour row: nothing to correct. A phone's row is never the board's 65-minute result.
    expect(caveat({ epoch_s: NOW - 3600, volts: 12.6, temp_c: 20, rested_s: 43200 })).toMatch(/^It had rested 12 hours or more/);
    expect(caveat({ epoch_s: NOW - 3600, volts: 12.6, temp_c: 20, rested_s: 3900, soc_method: 'phone-live-v2' })).toMatch(/^The log did not see the engine stop/);
    // The one rule (buildRests, the export's source column, this fallback): within 60 s of 3900 s.
    expect([3840, 3900, 3960].map(isBoard65RestedS)).toEqual([true, true, true]);
    expect([3839, 3961, 43200, NaN, null, undefined].map(isBoard65RestedS)).toEqual([false, false, false, false, false, false]);
  });

  test('where the corrected figure would be less certain (near empty), the row shows the plain figure and says so', () => {
    const rows = socMethods({ ...base, restedOcv: 12.0, restedOcvTempC: -10, restedOcvRestedS: 2 * 3600, restedOcvSinceEarliestStopS: 2 * 3600 });
    const c = by(rows, 'ocv-settling-corrected');
    expect(c.caveat).toMatch(/^Not corrected: here the corrected figure would be less certain/);
    expect(c.value).toBeCloseTo(by(rows, 'ocv').value as number, 9);
    expect(c.qualified!.tier).toBe(by(rows, 'ocv').qualified!.tier);
  });

  test('a stuck temperature or an excluded rest gives it no number either', () => {
    const on = { restedOcvRestedS: 7200, restedOcvSinceEarliestStopS: 7200 };
    expect(by(socMethods({ ...base, ...on, restedOcvTempValid: false }), 'ocv-settling-corrected').value).toBeNull();
    expect(by(socMethods({ ...base, ...on, restedOcvExcluded: 'in a ground test' }), 'ocv-settling-corrected').value).toBeNull();
  });
});

describe('the registry', () => {
  test('settling-correction is a data-fit with its metric and date, boxed as the settling bound it sits inside; that bound is unchanged', () => {
    const e = PROVENANCE['settling-correction'];
    expect(e).toMatchObject({ kind: 'data-fit', n: 47, metric: 'ocv.settlingCorrectionRms', date: '2026-12-05' });
    expect(e.value).toBe(SETTLING_TYPICAL_KNOTS);
    // OCV_BOX: the correction never applies without settling-to-12h (same box), so a box of its own changes no figure.
    expect(e.validated).toBe(OCV_BOX);
    expect(PROVENANCE['settling-to-12h'].validated).toBe(OCV_BOX);
    expect(VALIDATED_BOX_IDS).toContain('settling-correction');
    // The settling bound itself (B1.5's knots) did not move.
    expect(SETTLING_KNOTS.mV).toEqual([313, 282, 212, 150, 100, 52, 27, 0]);
  });
});
