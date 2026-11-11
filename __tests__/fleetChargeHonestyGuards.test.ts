/**
 * Ship-gate review of #117 (OPEN_WORK E35), the Low-Medium finding: two guards of the one shown state of charge that
 * no test failed without.
 *
 * #117 moved the fleet's rest to the vehicle screen's rows (state/restInputs.ts) and gave the card the screen's stricter
 * temperature gate (domain/shownCharge.ts chargeFigureArgs). Hand mutation of the 9 suites around it left both
 * standing - the older tests of the same behaviour had been built for a 26 h log window that no longer exists:
 *
 *  - A10 (restInputs.loadRestInputs): the settled and newest rests are RE-JUDGED with tempValidAt, on the log a day either
 *    side of the reading. A board 12 h reading older than the rest window (the day before the newest stored sample) lies
 *    outside the rows held, so a frozen temperature run around it is invisible to the window's own verdict. Drop the
 *    re-judgement and the summary quotes a temperature nobody measured, and a percentage computed from it.
 *  - A1 (shownCharge.chargeFigureArgs): the card refuses a live reading while the COUNT says its temperature is not a
 *    measurement (socState.tempValid false), as the vehicle screen always did. Drop it and My Vehicles shows a figure
 *    the car's own screen withholds - the E35 disagreement, the other way round.
 *
 * SYNTHETIC rows. A10: the real store and db; A1: the pure function.
 */
import { OcvMethod } from '../src/device/contract';
import { initialSocState } from '../src/domain/estimation';
import { shownChargeFigure, type ShownChargeInputs } from '../src/domain/shownCharge';
import { loadStore, type StoreHarness } from '../test-utils/storeHarness';
import { fakeRawState } from '../test-utils/fakeTransport';

jest.setTimeout(300_000);
jest.mock('expo-device', () => ({ isDevice: false }));
jest.mock('react-native-ble-plx', () => ({ BleManager: jest.fn() }));

const H = 3600;
const NOW = 1_794_409_200;
const BOARD = '1c8f5733aa01';
const D6 = 'not computed (temperature not measured)';

/* ------------------------------------------------------------------ A10 */

describe('A10: a board 12 h reading older than the rest window, inside a frozen temperature run', () => {
  let h: StoreHarness | null = null;
  afterEach(async () => { await h?.dispose(); h = null; jest.restoreAllMocks(); });

  // A working sensor: a day-night swing of 20 C +- 2, with the sensor's 0.0625 C step.
  const tempAt = (s: number) => +(20 + 2 * Math.sin((2 * Math.PI * s) / 86400) + ((s / 60) % 3) * 0.0625).toFixed(4);

  /**
   * 13 h parked ending 100 h ago, the board's 12 h reading at its end, then (so the rest window does not reach back to
   * it) a short drive and an hour parked, 32-31 h ago, on a working sensor, and the log stops. The rest window is the
   * day before the newest stored sample, so the reading is 45 h outside it - and no live reading is young enough for the
   * card's voltage tier to answer before the rest. `frozen`: the temperature the log holds around the reading is one
   * value to the last digit (18.00 C) - a stuck sensor; otherwise it moves like a working one.
   */
  async function build(frozen: boolean) {
    jest.spyOn(Date, 'now').mockReturnValue(NOW * 1000);
    h = loadStore();
    const vid = await h.DB.createVehicle({ name: 'Board car' });
    await h.DB.createBattery({ vehicle_id: vid, chemistry: 0, rated_ah: 50, rated_cca: 640, installed_at: NOW - 400 * 86400 });
    await h.DB.upsertDevice({ device_id: BOARD, vehicle_id: vid, transport: 'ble', peripheral_id: null, last_seen_at: NOW - 31 * H, firmware: '0.46.0' });
    const readingS = NOW - 100 * H;
    const rows: { epochS: number; volts: number; amps: number; tempC: number; soc: null }[] = [];
    for (let t = readingS - 13 * H; t <= readingS + 600; t += 60) {
      rows.push({ epochS: t, volts: 12.58, amps: -0.03, tempC: frozen ? 18 : tempAt(t), soc: null });
    }
    const driveS = NOW - 32 * H;
    for (let s = 0; s <= 10 * 60; s += 10) rows.push({ epochS: driveS + s, volts: 14.05, amps: 12, tempC: tempAt(driveS + s) + 10, soc: null });
    for (let t = driveS + 660; t <= driveS + H; t += 60) rows.push({ epochS: t, volts: 12.62, amps: -0.03, tempC: tempAt(t), soc: null });
    await h.DB.insertSamples(BOARD, rows);
    await h.DB.recordEstimatorState(BOARD, fakeRawState({
      lastOcvEpoch: readingS, lastOcvVolts: 12.58, lastOcvTempC: frozen ? 18 : tempAt(readingS), lastOcvRestedS: 43200,
      ocvMethod: OcvMethod.TrueRested, reboots: 3,
    }), readingS + 300);
    await h.useApp.getState().refreshFleet();
    const f = h.useApp.getState().fleet.find((x) => x.vehicle.id === vid)!;
    return { f, readingS };
  }

  test('the summary quotes the reading with no temperature, and the card shows no percentage', async () => {
    const { f, readingS } = await build(true);
    expect(f.lastRest?.epochS).toBe(readingS);                 // it is the reading quoted ...
    expect(f.lastRest?.volts).toBeCloseTo(12.58, 2);
    expect(f.lastRest?.restedS).toBe(43200);                   // a real 12 h reading, outside the rows held
    expect(f.lastRest?.tempValid).toBe(false);                 // ... re-judged on the log either side of it: stuck
    expect(f.lastRest?.tempC ?? null).toBeNull();              // so no temperature is quoted (a number would be a guess)
    const fig = shownChargeFigure(f, NOW);
    expect(fig.pct).toBeNull();                                // and none is computed from it
    expect(fig.label).toBe(D6);
  });

  test('CONTROL: the same reading on a working sensor is quoted with its temperature and a figure', async () => {
    const { f, readingS } = await build(false);
    expect(f.lastRest?.epochS).toBe(readingS);
    expect(f.lastRest?.tempValid).toBe(true);
    expect(f.lastRest?.tempC).not.toBeNull();
    const fig = shownChargeFigure(f, NOW);
    expect(fig.pct).not.toBeNull();
    expect(fig.kind).toBe('last-rest');
  });
});

/* ------------------------------------------------------------------ A1 */

describe('A1: the card refuses a reading while the count says its temperature is not a measurement', () => {
  const base = (over: Partial<ShownChargeInputs> = {}): ShownChargeInputs => ({
    // A phone count whose temperature has been unmeasured for an hour, beside a summary whose reading says nothing against it.
    // 12.6 V parked 17 h after the engine stopped: the voltage tier shows it (a Rough range) unless the temperature is refused.
    socState: { ...initialSocState(), tempValid: false, tempInvalidSinceS: NOW - 3600 },
    tempValid: true,
    lastSample: { epoch_s: NOW - 600, volts: 12.6, amps: -0.03, temp_c: 21 },
    battery: { chemistry: 0, rated_ah: 50, rated_cca: 640 },
    chargeInputs: { stop: { stopS: NOW - 17 * H, asOfS: NOW - 600 } as never, board: null, cal: null },
    lastRest: null,
    deviceId: BOARD,
    ...over,
  });

  test('count tempValid false, reading tempValid true: no figure, the "temperature not measured" label', () => {
    const f = shownChargeFigure(base(), NOW);
    expect(f.pct).toBeNull();
    expect(f.label).toBe(D6);
  });

  test('CONTROL: the same reading with the count\'s temperature valid is a figure', () => {
    const f = shownChargeFigure(base({ socState: { ...initialSocState(), tempValid: true } }), NOW);
    expect(f.label).not.toBe(D6);
    expect(f.pct).not.toBeNull();
  });

  test('the summary\'s own gate still refuses it, as before (the stricter gate is the stricter of the two)', () => {
    const f = shownChargeFigure(base({ socState: { ...initialSocState(), tempValid: true }, tempValid: false }), NOW);
    expect(f.pct).toBeNull();
    expect(f.label).toBe(D6);
  });
});
