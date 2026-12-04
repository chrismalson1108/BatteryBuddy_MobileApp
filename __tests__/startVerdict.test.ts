/**
 * E46 spec B.5 startVerdict: the one verdict precedence for an engine start.
 *
 * ⚠️ A NO_START START IS NEVER "Normal". isWeakCrank never reads the NO_START flag (crankQuality.ts), so CrankCard
 * showed a green "Normal" for a start the monitor saw fail while the engine-start screen said "No start".
 */
import { CFlag, type CrankEvent, type WaveformPoint } from '../src/device/contract';
import { isWeakCrank } from '../src/domain/crankQuality';
import { notAStart, partlyRecorded } from '../src/domain/sohEstimation';
import { startVerdict } from '../src/ui/startVerdict';

function crank(over: Partial<CrankEvent> = {}): CrankEvent {
  return {
    seq: 1, uptimeMs: 10_000, epochS: 1796233575, vRest: 12.62, vMin: 8.4, iPeak: -870, durationMs: 900, rInt: 0.0049,
    ccaEst: 600, tempC: 18, sampleCount: 3500, flags: 0, bucketMs: 0.256, prePoints: 40, vMax: 14.1, iMax: 40,
    iAtVmin: -860, tVminMs: 12, tIpeakMs: 10, tRecoverMs: 600, tCatchMs: 850, ...over,
  } as CrankEvent;
}

/** A trace whose sustained voltage (after the 50 ms inrush, before the catch) is `held` volts. */
function wave(held: number): WaveformPoint[] {
  const pts: WaveformPoint[] = [];
  for (let t = 0; t < 850; t += 10) pts.push({ tMs: t, volts: t < 60 ? 8.4 : held, amps: t < 60 ? -860 : -300 } as WaveformPoint);
  return pts;
}

/** 1c8f5733cfae #13's flags (2026-11-10 15:50): LOST_LOG2 class 13, the one real partly recorded record. */
const PARTLY = 0xd44e;

describe('startVerdict', () => {
  it('the fixtures are what they claim', () => {
    expect(partlyRecorded({ flags: PARTLY })).toBe(true);
    expect(notAStart(crank({ iAtVmin: 1200, iPeak: 1200 }))).toBe(true);
    expect(isWeakCrank(crank(), wave(11.5))).toBe(false);
    expect(isWeakCrank(crank(), wave(9.0))).toBe(true);
  });

  it('a NO_START start whose isWeakCrank is false gives "No start", never "Normal"', () => {
    const e = crank({ flags: CFlag.NO_START });
    expect(isWeakCrank(e, wave(11.5))).toBe(false);
    expect(startVerdict(e, wave(11.5))).toEqual({ word: 'No start', tone: 'bad', alsoNoStart: false });
    // With no trace too: the flag answers, not the dip.
    expect(startVerdict(e, null)).toEqual({ word: 'No start', tone: 'bad', alsoNoStart: false });
  });

  it('the precedence: Not a start, then Partly recorded (with alsoNoStart), then No start, then Weak / Normal, else null', () => {
    const fault = crank({ iAtVmin: 1200, iPeak: 1200, flags: CFlag.NO_START });
    expect(startVerdict(fault, wave(11.5))).toEqual({ word: 'Not a start', tone: 'bad', alsoNoStart: false });
    expect(startVerdict(crank({ flags: PARTLY }), wave(11.5))).toEqual({ word: 'Partly recorded', tone: 'watch', alsoNoStart: false });
    expect(startVerdict(crank({ flags: PARTLY | CFlag.NO_START }), wave(11.5))).toEqual({ word: 'Partly recorded', tone: 'watch', alsoNoStart: true });
    expect(startVerdict(crank(), wave(9.0))).toEqual({ word: 'Weak', tone: 'watch', alsoNoStart: false });
    expect(startVerdict(crank(), wave(11.5))).toEqual({ word: 'Normal', tone: 'good', alsoNoStart: false });
  });

  it('no trace, no verdict: never a fallback to the instantaneous dip', () => {
    expect(startVerdict(crank({ vMin: 7.0 }), null)).toBeNull();
    expect(startVerdict(crank({ vMin: 7.0 }), [])).toBeNull();
    expect(startVerdict(crank({ vMin: 11.0 }), undefined)).toBeNull();
  });

  it('every flag combination: NO_START is never Normal or Weak, and Normal is only ever green', () => {
    const flags = [0, CFlag.NO_START, CFlag.REST_UNCERTAIN, CFlag.CURRENT_CLIPPED, PARTLY, PARTLY | CFlag.NO_START, CFlag.NO_START | CFlag.REST_UNCERTAIN];
    for (const f of flags) {
      for (const w of [null, wave(11.5), wave(9.0)]) {
        for (const i of [-860, 1200]) {
          const v = startVerdict(crank({ flags: f, iAtVmin: i, iPeak: i }), w);
          if ((f & CFlag.NO_START) !== 0) expect(v?.word === 'Normal' || v?.word === 'Weak').toBe(false);
          if (v?.word === 'Normal') expect(v.tone).toBe('good');
          if (v && v.word !== 'Normal') expect(v.tone).not.toBe('good');
        }
      }
    }
  });
});
