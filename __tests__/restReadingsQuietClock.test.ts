/**
 * E45 A6: the app side of the firmware's 0.47.0 rest clock (ocvw::RestClock,
 * firmware PR #57). From 0.47.0 a short parked module wake PAUSES the board's
 * 12-hour rest clock instead of restarting it, and a 12-hour reading's
 * rested_s becomes the QUIET time: 43,200 s or a little more on a normal
 * night, far more for a second 12-hour reading after a later wake. The
 * reading's V0/V1/V2 are the windows after the LAST wake (NaN from the
 * firmware when it carried one).
 *
 * The log is real: Luke's Camry (1c8f5733cfae) on the night of 11-17/18
 * (fixtures/restClock_cfae_2026-11-18.json, bb-read read-only), key-off
 * 01:20:03Z, module wakes at +0.5 h (31 s) and +5.0 h (531 s), key-on 18:19Z -
 * one of the nights the firmware PR replays (old rule: longest rest 11.82 h,
 * no reading; new rule: a reading 12.21 h after key-off, 2 wakes). That board
 * ran 0.46.0; the 0.47.0 board rows here are SYNTHETIC, modelled on what the
 * new firmware publishes on those rows. The 0.46.0 cases pin today's behaviour.
 */
import { OcvMethod } from '../src/device/contract';
import {
  BOARD_12H_MIN_S, QUIET_AFTER_WAKE_S, TRUE_REST_S, WINDOWS_END_S, buildRests, isBoard12hRestedS, logWindows,
  ocvExtrapolate, parkedPeriods, quietClockFirmware, quietClockReading, restBehindReadingLabel, restClockByLog,
  type BoardOcv, type BoardRead, type Rest, type RestLogRow, type StoredOcv,
} from '../src/domain/restReadings';
import { buildExport, type ExportInput } from '../src/domain/exportBuilder';
import { DEFAULT_SELECTION, type ExportSelection } from '../src/domain/exportSelection';
import F from './fixtures/restClock_cfae_2026-11-18.json';

const LOG: RestLogRow[] = (F.rows as number[][]).map(([epoch_s, volts, amps, temp_c]) => ({ epoch_s, volts, amps, temp_c }));
const STOP = F.stopS;
const NIGHT = parkedPeriods(LOG).find((p) => p.startS === STOP)!;
const LAST = NIGHT.rows[NIGHT.rows.length - 1].epoch_s;
/** The log row at or after t. */
const rowAt = (t: number) => NIGHT.rows.find((r) => r.epoch_s >= t)!;

/** The night as the rests list builds it. */
const night = (rests: Rest[]) => rests.find((r) => r.startS === STOP)!;

/** A 0.47.0 board reading, as estimator_state records it. */
function board(over: Partial<BoardOcv>): BoardOcv {
  return {
    epoch_s: 0, method: OcvMethod.TrueRested, volts: 12.6, temp_c: 20, rested_s: TRUE_REST_S,
    v0: null, v1: null, v2: null, extrapolated: null, firmware: '0.47.0', ...over,
  };
}

/** The log's account of the firmware's rest clock on this night. */
const CLOCK = restClockByLog(NIGHT)!;

describe('the shape of the board\'s 12-hour ocv_readings row (isBoard12hRestedS)', () => {
  it('before 0.47.0, or with no firmware recorded, +-60 s of 43,200 exactly as before', () => {
    for (const fw of ['0.46.0', '0.28.0', null, undefined, 'garbage']) {
      expect([fw, isBoard12hRestedS(43_200, fw)]).toEqual([fw, true]);
      expect([fw, isBoard12hRestedS(43_140, fw)]).toEqual([fw, true]);
      expect([fw, isBoard12hRestedS(43_260, fw)]).toEqual([fw, true]);
      expect([fw, isBoard12hRestedS(43_261, fw)]).toEqual([fw, false]);
      expect([fw, isBoard12hRestedS(72_000, fw)]).toEqual([fw, false]);
      expect([fw, isBoard12hRestedS(43_139, fw)]).toEqual([fw, false]);
    }
  });

  it('from 0.47.0: 43,140 s and up, with no upper limit (the quiet total of a second 12-hour reading)', () => {
    for (const fw of ['0.47.0', '0.47.1', '0.48.0', 'v1.0.0']) {
      expect(isBoard12hRestedS(43_139, fw)).toBe(false);
      expect(isBoard12hRestedS(BOARD_12H_MIN_S, fw)).toBe(true);
      expect(isBoard12hRestedS(43_265, fw)).toBe(true);
      expect(isBoard12hRestedS(72_000, fw)).toBe(true);
    }
    expect(isBoard12hRestedS(NaN, '0.47.0')).toBe(false);
    expect(quietClockFirmware('0.46.9')).toBe(false);
    expect(quietClockFirmware(null)).toBeNull();
  });

  it('which readings run on the quiet clock: 0.47.0+ 12-hour readings, or any past 43,260 s (only that clock gives one)', () => {
    expect(quietClockReading(board({ firmware: '0.46.0', rested_s: 50_400 }))).toBe(true);
    expect(quietClockReading(board({}))).toBe(true);
    expect(quietClockReading(board({ firmware: '0.46.0', rested_s: 43_200 }))).toBe(false);
    expect(quietClockReading(board({ firmware: null, rested_s: 43_200 }))).toBe(false);
    expect(quietClockReading(board({ firmware: null, rested_s: 72_000 }))).toBe(true);
    expect(quietClockReading(board({ method: OcvMethod.Extrapolated, rested_s: WINDOWS_END_S }))).toBe(false);
  });
});

describe('a board 12-hour ocv_readings row with no estimator_state twin (buildRests, OCV-10)', () => {
  // The second 12-hour reading of a long park, after a later wake: 72,000 s of quiet.
  const row = (over: Partial<StoredOcv>): StoredOcv => ({
    epoch_s: 1_795_100_000, volts: 12.55, temp_c: 15, rested_s: 72_000, soc_method: 'bci-v1', firmware: '0.47.0', ...over,
  });
  const kinds = (stored: StoredOcv[]) => buildRests({ log: [], board: [], stored, reads: [] })
    .flatMap((r) => r.direct.map((d) => d.kind));

  it('0.47.0, 72,000 s and 43,265 s: the board\'s 12-hour reading, not the phone\'s', () => {
    expect(kinds([row({})])).toEqual(['board-12h']);
    expect(kinds([row({ rested_s: 43_265 })])).toEqual(['board-12h']);
  });

  it('0.46.0 or no firmware at 72,000 s: the phone\'s, as before (no old phone row is promoted)', () => {
    expect(kinds([row({ firmware: '0.46.0' })])).toEqual(['phone']);
    expect(kinds([row({ firmware: null })])).toEqual(['phone']);
  });

  it('a phone method is the phone\'s whatever the firmware says', () => {
    expect(kinds([row({ soc_method: 'phone-live-v2' })])).toEqual(['phone']);
  });
});

describe('the real night, the firmware\'s rest clock read off the log (restClockByLog)', () => {
  it('the log reaches the 12-hour reading about 12.2 h after key-off, carrying both wakes - as the firmware replay does', () => {
    expect(NIGHT.engineOff).toBe(true);
    expect(CLOCK.readyS).not.toBeNull();
    const h = (CLOCK.readyS! - STOP) / 3600;
    // Firmware PR #57's replay of the same rows through the Classifier and RestClock: 12.21 h, 2 wakes.
    expect(h).toBeGreaterThan(12.1);
    expect(h).toBeLessThan(12.3);
    expect(CLOCK.tolerated).toBe(2);
    expect(CLOCK.lastRestart).toBeNull();
    // Under the old rule the longest quiet stretch is the 11.8 h after the +5 h wake: no reading at all.
    expect(LAST - rowAt(STOP + 5 * 3600).epoch_s).toBeLessThan(TRUE_REST_S);
  });

  it('a wake averaging over 2 A restarts it, and the rest after it is too short', () => {
    const heavy = NIGHT.rows.map((r) => (r.epoch_s > STOP + 4.9 * 3600 && r.epoch_s < STOP + 5.2 * 3600 && Math.abs(r.amps) >= 0.5
      ? { ...r, amps: -3 } : r));
    const c = restClockByLog({ ...NIGHT, rows: heavy })!;
    expect(c.readyS).toBeNull();
    expect(c.lastRestart?.why).toBe('wake-mean-high');
  });

  it('a wake longer than 15 minutes restarts it', () => {
    const long = NIGHT.rows.map((r) => (r.epoch_s > STOP + 5 * 3600 && r.epoch_s < STOP + 5.4 * 3600 ? { ...r, amps: -0.8 } : r));
    expect(restClockByLog({ ...NIGHT, rows: long })!.lastRestart?.why).toBe('wake-too-long');
  });

  it('charge going in restarts it', () => {
    const chg = NIGHT.rows.map((r) => (r.epoch_s > STOP + 3 * 3600 && r.epoch_s < STOP + 3.05 * 3600 ? { ...r, amps: 1.2 } : r));
    expect(restClockByLog({ ...NIGHT, rows: chg })!.lastRestart?.why).toBe('charge');
  });

  it('needs the engine stop in the log', () => {
    expect(restClockByLog({ ...NIGHT, engineOff: false })).toBeNull();
  });
});

describe('a 0.47.0 12-hour reading on the real night: placed by the log, never by epoch - rested_s', () => {
  // What the firmware publishes: at the log's ready time, quiet total a few seconds over 12 h, windows NaN.
  const at = rowAt(CLOCK.readyS!);
  const twelve = board({ epoch_s: at.epoch_s, volts: at.volts, temp_c: at.temp_c, rested_s: TRUE_REST_S + 5 });

  it('NaN windows: one direct board reading 12.2 h after the stop, its quiet time kept as quiet, no 65-minute reading carried', () => {
    const r = night(buildRests({ log: LOG, board: [twelve], stored: [], reads: [] }));
    const d = r.direct.find((x) => x.kind === 'board-12h')!;
    expect(d.atS).toBe(at.epoch_s);
    expect(d.parkedS! / 3600).toBeCloseTo((at.epoch_s - STOP) / 3600, 6);
    expect(d.quietS).toBe(TRUE_REST_S + 5);
    expect(r.readings65.filter((x) => x.source === 'board')).toEqual([]);
    // The reading that counts is still the newest settled one (the log's, at key-on), as on every firmware.
    expect(r.best?.kind).toBe('direct');
    expect(r.notes.join(' ')).not.toMatch(/does not line up/);
    // A board 12-hour reading is here: no wake note.
    expect(r.notes.join(' ')).not.toMatch(/drew current/);
  });

  it('NaN from the wire (not null) reads the same', () => {
    const r = night(buildRests({ log: LOG, board: [{ ...twelve, v0: NaN, v1: NaN, v2: NaN, extrapolated: NaN }], stored: [], reads: [] }));
    expect(r.readings65.filter((x) => x.source === 'board')).toEqual([]);
  });

  // An edge row: finite windows that belong to the stretch after the +5 h wake.
  // The first quiet row after the last loaded row of the +5 h wake.
  const afterWake = (() => {
    const inWake = (x: RestLogRow) => x.epoch_s > STOP + 4.9 * 3600 && x.epoch_s < STOP + 5.3 * 3600 && Math.abs(x.amps) >= 0.5;
    const lastLoad = NIGHT.rows.map((x, k) => (inWake(x) ? k : -1)).reduce((a, b) => Math.max(a, b), -1);
    return NIGHT.rows[lastLoad + 1].epoch_s;
  })();
  const lw = logWindows(NIGHT.rows.filter((x) => x.epoch_s >= afterWake), afterWake)!;

  it('finite windows from the stretch after the last wake: the carried prediction is placed THERE, not at the stop', () => {
    const [v0, v1, v2] = lw.v;
    const b = { ...twelve, v0: v0 + 0.0004, v1: v1 - 0.0003, v2, extrapolated: ocvExtrapolate(v0, v1, v2) };
    const r = night(buildRests({ log: LOG, board: [b], stored: [], reads: [] }));
    const carried = r.readings65.filter((x) => x.source === 'board');
    expect(carried).toHaveLength(1);
    expect(carried[0].startS).toBe(afterWake);
    expect(carried[0].startS - STOP).toBeGreaterThan(5 * 3600);
    expect(carried[0].atS).toBe(afterWake + WINDOWS_END_S);
    expect(carried[0].aligned).toBe(true);
    expect(carried[0].windowsAgree).toBe(true);
    // epoch - rested_s would have put it 12 min after the stop, where the log holds a 30-minute stretch.
    expect(b.epoch_s - b.rested_s - STOP).toBeLessThan(15 * 60);
    // That stretch's 65 minutes are the board's, so no rebuild of them.
    expect(r.readings65.filter((x) => x.source === 'log' && x.startS === afterWake)).toEqual([]);
  });

  it('finite windows that match no stretch of the log: nothing carried, and a note says why', () => {
    const b = { ...twelve, v0: lw.v[0] + 0.02, v1: lw.v[1] + 0.02, v2: lw.v[2] + 0.02, extrapolated: 12.7 };
    const r = night(buildRests({ log: LOG, board: [b], stored: [], reads: [] }));
    expect(r.readings65.filter((x) => x.source === 'board')).toEqual([]);
    expect(r.notes.join(' ')).toMatch(/carries window averages that match no quiet stretch/);
  });

  it('0.46.0 (unchanged): the same row at 43,200 s is placed at epoch - rested_s, as before', () => {
    const [v0, v1, v2] = lw.v;
    const b = { ...twelve, firmware: '0.46.0', rested_s: TRUE_REST_S, v0, v1, v2, extrapolated: ocvExtrapolate(v0, v1, v2) };
    const r = night(buildRests({ log: LOG, board: [b], stored: [], reads: [] }));
    const carried = r.readings65.filter((x) => x.source === 'board');
    expect(carried).toHaveLength(1);
    expect(carried[0].startS).toBe(b.epoch_s - TRUE_REST_S);
  });
});

describe('the wake note on a 12-hour park with no 12-hour reading from the board', () => {
  const noteOf = (reads: BoardRead[], rows = LOG) => night(buildRests({ log: rows, board: [], stored: [], reads })).notes[0];
  const read = (over: Partial<BoardRead>): BoardRead => ({ reboots: 230, ocv_epoch: STOP - 86_400, first_read: STOP - 7200, last_read: STOP - 3600, firmware: '0.47.0', ...over });

  it('0.46.0: today\'s wording, word for word', () => {
    const n = noteOf([read({ firmware: '0.46.0' })]);
    expect(n).toMatch(/^Something drew current (once|\d+ times) while it was parked \(the car waking itself, a door, the key\)\. Each one restarts the board's rest clock, which is why the board never reached its 12-hour reading\.$/);
  });

  it('no firmware recorded: today\'s wording', () => {
    expect(noteOf([])).toMatch(/Each one restarts the board's rest clock, which is why the board never reached its 12-hour reading\.$/);
  });

  it('0.47.0, the rest qualified and the board already held a later reading: a later reading replaced it', () => {
    const n = noteOf([read({}), read({ ocv_epoch: LAST + 4000, first_read: LAST + 7200, last_read: LAST + 9000 })]);
    expect(n).toMatch(/pauses its 12-hour rest clock; a longer or heavier one, or charge going in, restarts it\./);
    expect(n).toMatch(/By the log the rest met that rule at .* \(2 wakes paused it\), but no 12-hour reading from the board reached this phone: when a phone next read the board it already held a later reading, which replaces a 12-hour one\.$/);
    expect(n).not.toMatch(/Each one restarts/);
  });

  it('0.47.0, read afterwards in the same uptime still holding an older reading: the board did not complete the rest', () => {
    const n = noteOf([read({}), read({ ocv_epoch: STOP - 86_400, first_read: STOP - 7200, last_read: LAST - 600 })]);
    expect(n).toMatch(/held no reading that new .* by its own passes the rest did not complete\.$/);
  });

  it('0.47.0, the board restarted / nobody read it: says so', () => {
    expect(noteOf([read({}), read({ reboots: 231, ocv_epoch: 0, first_read: LAST + 100, last_read: LAST + 200 })]))
      .toMatch(/the board restarted before a phone read it\.$/);
    expect(noteOf([read({})])).toMatch(/no phone read the board afterwards\.$/);
  });

  it('0.47.0, a heavy wake restarted the clock: says which, and that this is why there was no reading', () => {
    const heavy = LOG.map((r) => (r.epoch_s > STOP + 4.9 * 3600 && r.epoch_s < STOP + 5.2 * 3600 && Math.abs(r.amps) >= 0.5
      ? { ...r, amps: -3 } : r));
    expect(noteOf([read({})], heavy))
      .toMatch(/By the log, a wake averaging over 2 A at .* restarted it, which is why the board never reached its 12-hour reading\.$/);
  });
});

describe('fateOf: a reading the board withdrew is not one it refused', () => {
  // The +0.5 h .. +5 h stretch is long enough for a 65-minute reading; the board published none on this phone.
  const fateOfStretch = (reads: BoardRead[]) => night(buildRests({ log: LOG, board: [], stored: [], reads }))
    .readings65.find((x) => x.source === 'log' && x.startS > STOP + 1800 && x.startS < STOP + 3 * 3600)!;

  it('held a reading earlier this uptime, then none after the 65 minutes: withdrawn (battery changed), rebuilt and labelled', () => {
    const x = fateOfStretch([
      { reboots: 230, ocv_epoch: STOP - 86_400, first_read: STOP - 7200, last_read: STOP - 3600, firmware: '0.47.0' },
      { reboots: 230, ocv_epoch: 0, first_read: STOP + 3 * 3600, last_read: STOP + 4 * 3600, firmware: '0.47.0' },
    ]);
    expect(x.boardFate).toBe('withdrawn');
    const r = night(buildRests({ log: LOG, board: [], stored: [], reads: [
      { reboots: 230, ocv_epoch: STOP - 86_400, first_read: STOP - 7200, last_read: STOP - 3600, firmware: '0.47.0' },
      { reboots: 230, ocv_epoch: 0, first_read: STOP + 3 * 3600, last_read: STOP + 4 * 3600, firmware: '0.47.0' },
    ] }));
    expect(r.notes.join(' ')).toMatch(/the board withdrew its readings when the battery's install date changed/);
  });

  it('none held since the boot (every firmware before 0.47.0 starts an uptime this way): still refused, as before', () => {
    const x = fateOfStretch([
      { reboots: 230, ocv_epoch: 0, first_read: STOP - 7200, last_read: STOP + 4 * 3600, firmware: '0.46.0' },
      { reboots: 230, ocv_epoch: STOP + 10 * 3600, first_read: STOP + 11 * 3600, last_read: STOP + 12 * 3600, firmware: '0.46.0' },
    ]);
    expect(x.boardFate).toBe('refused');
    expect(x.volts).toBeNull();
  });

  it('an older reading still held in the same uptime: refused, as before', () => {
    expect(fateOfStretch([
      { reboots: 230, ocv_epoch: STOP - 86_400, first_read: STOP - 7200, last_read: STOP + 4 * 3600, firmware: '0.47.0' },
    ]).boardFate).toBe('refused');
  });
});

describe('board readings with no log behind them (0.47.0): one park, one rest', () => {
  const T0 = 1_795_000_000;
  // The Camry pattern: 65 minutes after the stop, a 12-hour reading 12 h + two wakes after it, a 65-minute
  // reading after the +5 h wake, and a second 12-hour reading after a later wake with 72,000 s of quiet.
  const first65 = board({ method: OcvMethod.Extrapolated, epoch_s: T0 + WINDOWS_END_S, rested_s: WINDOWS_END_S, volts: 12.70, extrapolated: 12.70, v0: 12.75, v1: 12.73, v2: 12.72 });
  const after5h = board({ method: OcvMethod.Extrapolated, epoch_s: T0 + 5.2 * 3600 + WINDOWS_END_S, rested_s: WINDOWS_END_S, volts: 12.62, extrapolated: 12.62, v0: 12.65, v1: 12.64, v2: 12.635 });
  const twelve = board({ epoch_s: T0 + TRUE_REST_S + 600, rested_s: TRUE_REST_S + 4, volts: 12.58 });
  const second = board({ epoch_s: T0 + 72_000 + 1500, rested_s: 72_000, volts: 12.56 });

  it('all four in one rest; the old start rule would have split them', () => {
    const rests = buildRests({ log: [], board: [first65, after5h, twelve, second], stored: [], reads: [] });
    expect(rests).toHaveLength(1);
    expect(rests[0].direct.filter((d) => d.kind === 'board-12h').map((d) => d.quietS)).toEqual([TRUE_REST_S + 4, 72_000]);
    expect(rests[0].readings65.map((x) => x.startS)).toEqual([T0, T0 + 5.2 * 3600]);
    expect(rests[0].startS).toBe(T0);
    expect(rests[0].best?.atS).toBe(second.epoch_s);
  });

  it('the previous park\'s 65-minute reading, ten minutes of driving before, stays its own rest', () => {
    const prev = board({ method: OcvMethod.Extrapolated, epoch_s: T0 - 600, rested_s: WINDOWS_END_S, volts: 12.75, extrapolated: 12.75, v0: 12.8, v1: 12.78, v2: 12.77 });
    const rests = buildRests({ log: [], board: [prev, twelve, second], stored: [], reads: [] });
    expect(rests).toHaveLength(2);
    expect(rests.find((r) => r.readings65.some((x) => x.atS === prev.epoch_s))!.direct).toEqual([]);
  });

  it('a quiet-clock reading\'s windows are never carried without a log', () => {
    const b = { ...twelve, v0: 12.65, v1: 12.64, v2: 12.635, extrapolated: 12.62 };
    const rests = buildRests({ log: [], board: [b], stored: [], reads: [] });
    expect(rests[0].readings65).toEqual([]);
    expect(rests[0].direct.map((d) => d.kind)).toEqual(['board-12h']);
  });

  it('0.46.0 (unchanged): a 12-hour reading with its carried prediction, and the start rule', () => {
    const old = { ...twelve, firmware: '0.46.0', rested_s: TRUE_REST_S, v0: 12.65, v1: 12.64, v2: 12.635, extrapolated: 12.62 };
    const rests = buildRests({ log: [], board: [old], stored: [], reads: [] });
    expect(rests[0].readings65.map((x) => [x.startS, x.volts])).toEqual([[old.epoch_s - TRUE_REST_S, 12.62]]);
  });
});

describe('the Diagnostics label for lastOcvRestedS', () => {
  it('a 0.47.0+ 12-hour reading: quiet time, short wakes excluded; anything else as before', () => {
    expect(restBehindReadingLabel(OcvMethod.TrueRested, '0.47.0')).toEqual({ k: 'Quiet time behind that reading', suffix: ' (short wakes excluded)' });
    expect(restBehindReadingLabel(OcvMethod.TrueRested, '0.46.0').k).toBe('Rest behind that reading');
    expect(restBehindReadingLabel(OcvMethod.TrueRested, null).k).toBe('Rest behind that reading');
    expect(restBehindReadingLabel(OcvMethod.Extrapolated, '0.47.0')).toEqual({ k: 'Rest behind that reading', suffix: '' });
  });
});

describe('the export\'s ocv_readings source column', () => {
  const sel: ExportSelection = { ...DEFAULT_SELECTION, kinds: ['ocv'] as ExportSelection['kinds'] };
  const T = 1_795_100_000;
  const input = (ocv: ExportInput['ocv']['x']): ExportInput => ({
    generatedAt: new Date('2026-11-20T00:00:00Z'), appVersion: 'test',
    vehicles: [{ id: 'v1', name: 'car', make: null, model: null, year: null, vin: null, plate: null, archived_at: null }],
    batteries: [{ id: 'b1', vehicle_id: 'v1', chemistry: 0, rated_cca: 640, rated_ah: 50, group_size: null, brand: null,
      installed_at: T - 86400 * 3, baseline_resistance: null }],
    devices: [{ device_id: 'dev1', vehicle_id: 'v1', firmware: '0.47.0', transport: 'ble', zeroed: 0 }],
    cranks: {}, waveforms: {}, ocv: { dev1: ocv }, samples: {}, rollups: {}, estimator: {}, alerts: [],
  } as unknown as ExportInput);
  const sources = (ocv: ExportInput['ocv']['x']) => {
    const e = buildExport(sel, input(ocv)).find((x) => x.name === 'ocv/car.csv')!;
    const [head, ...rows] = new TextDecoder().decode(e.data).trim().split('\n').map((l) => l.split(','));
    const k = head.indexOf('source');
    return rows.map((r) => r[k]);
  };
  let n = 0;
  const row = (rested_s: number, firmware: string | null, soc_method = 'bci-v1') =>
    ({ epoch_s: T + 3600 * n++, volts: 12.55, temp_c: 15, soc: 0.8, rested_s, soc_method, firmware });

  it('0.47.0: 43,265 s and 72,000 s are board-12h; 0.46.0 / unknown keep the +-60 s rule', () => {
    n = 0;
    expect(sources([row(43_265, '0.47.0'), row(72_000, '0.47.0'), row(72_000, '0.46.0'), row(72_000, null), row(43_200, '0.46.0')]))
      .toEqual(['board-12h', 'board-12h', 'phone', 'phone', 'board-12h']);
  });

  it('the export documents what rested_s means from 0.47.0', () => {
    const readme = buildExport(sel, input([row(43_200, '0.47.0')])).find((x) => x.name === 'README.txt')!;
    expect(new TextDecoder().decode(readme.data)).toMatch(/12-hour reading from firmware 0\.47\.0: QUIET/);
  });
});

it('QUIET_AFTER_WAKE_S mirrors the firmware\'s kQuietAfterWakeMs', () => {
  expect(QUIET_AFTER_WAKE_S).toBe(7200);
});
