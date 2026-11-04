import { Command, type DeviceConfig } from '../src/device/contract';
import { argCalItc, argCalSelf, argCalShunt, argCalTemp, argCalVolts, encodeCommand } from '../src/device/codec';
import { SimTransport } from '../src/device/simTransport';
import {
  AFFECTED, ZERO_BENCH_OVERRIDE_FIRMWARE, ZERO_NO_TEMP_FIRMWARE, consoleLine, diffConfig, fmtField, noChangeHint, parseInput,
} from '../src/domain/devCalibration';
import {
  DEV_TAP_WINDOW_MS, DEV_UNLOCK_TAPS, devModeUnlocked, lastBenchBoard, rememberBenchBoard, resetDevMode, tapForDevMode,
} from '../src/state/devMode';

const base = (): DeviceConfig => ({
  chemistry: 0, ratedCca: 650, ratedAh: 60, reserveCapacityMin: 100, installedAt: null,
  shuntMicroOhm: 100, vGainPpm: 0, vOffsetUv: 0, calibratedAt: 0, voltsCalibrated: false, zeroed: false,
  calibrationComplete: false, zeroTempC: null, adcFlagsPresent: true, crcProven: true, crcEnforced: true,
  reinits: 0, crcBad: 0, zeroCounts: 0, itcCountsPerC: 0, shuntVerified: false, zeroForced: false, selfCurrentSet: false,
});

describe('Developer Mode: poll-and-diff wording', () => {
  it('prints each moved field before -> after, and only the fields the command can move', () => {
    const after = { ...base(), vGainPpm: 2300, voltsCalibrated: true, shuntMicroOhm: 99 };
    const d = diffConfig(Command.CalVolts, base(), after);
    expect(d.unchanged).toBe(false);
    expect(d.changed).toEqual([
      'vGainPpm: 0 ppm (gain 1.000000) -> 2300 ppm (gain 1.002300)',
      'voltsCalibrated: no -> yes',
    ]);
  });

  it('nothing moved is "unchanged", never success', () => {
    const d = diffConfig(Command.CalShunt, base(), { ...base(), vGainPpm: 5 });
    expect(d).toEqual({ changed: [], unchanged: true });
    expect(noChangeHint(Command.CalShunt, '0.36.0')).toMatch(/^No change detected/);
  });

  it('a board older than 0.36.0 is named as the reason, except for the plain zero it does handle', () => {
    expect(noChangeHint(Command.CalVolts, '0.35.0')).toMatch(/0\.35\.0.*0\.36\.0/);
    expect(noChangeHint(Command.ZeroCurrent, '0.35.0')).not.toMatch(/does not handle/);
  });

  it('the two newer zeros name their own firmware floor, not the 0.36.0 calibration one', () => {
    expect(ZERO_NO_TEMP_FIRMWARE).toBe('0.37.0');
    expect(ZERO_BENCH_OVERRIDE_FIRMWARE).toBe('0.38.0');
    expect(noChangeHint(Command.ZeroCurrentNoTemp, '0.36.0')).toMatch(/runs 0\.36\.0.*needs 0\.37\.0\+/);
    expect(noChangeHint(Command.ZeroCurrentNoTemp, '0.37.0')).toMatch(/offset band/);
    expect(noChangeHint(Command.ZeroCurrentBenchOverride, '0.37.0')).toMatch(/runs 0\.37\.0.*needs 0\.38\.0\+/);
    expect(noChangeHint(Command.ZeroCurrentBenchOverride, '0.38.0')).toMatch(/ADC is completely offline/);
    // The simulator passes null: no version, so no "too old".
    expect(noChangeHint(Command.ZeroCurrentBenchOverride, null)).not.toMatch(/does not handle/);
  });

  it('every zero diffs the same Config fields', () => {
    expect(AFFECTED[Command.ZeroCurrentNoTemp]).toEqual(AFFECTED[Command.ZeroCurrent]);
    expect(AFFECTED[Command.ZeroCurrentBenchOverride]).toEqual(AFFECTED[Command.ZeroCurrent]);
    const after = { ...base(), zeroed: true, zeroForced: true, zeroCounts: -32768 };
    expect(diffConfig(Command.ZeroCurrentBenchOverride, base(), after).changed).toEqual([
      'zeroed: no -> yes', 'zeroCounts: 0 counts -> -32768 counts (wire limit - the stored zero may be larger)', 'zeroForced: no -> yes',
    ]);
    expect(fmtField('zeroCounts', 32767)).toMatch(/wire limit/);
    expect(fmtField('zeroCounts', 32766)).toBe('32766 counts');
  });

  it('cal temp diffs only calibratedAt: the offset is not on the wire', () => {
    expect(AFFECTED[Command.CalTemp]).toEqual(['calibratedAt']);
    const d = diffConfig(Command.CalTemp, base(), { ...base(), calibratedAt: 1_792_000_000, vGainPpm: 9 });
    expect(d.changed).toEqual(['calibratedAt: never -> 2026-10-14T17:46:40Z']);
    expect(noChangeHint(Command.CalTemp, '0.39.0')).toMatch(/offset over 10 °C.*same second.*The Live °C is the real check/);
    // Its own floor, not the 0.36.0 calibration one.
    expect(noChangeHint(Command.CalTemp, '0.38.0')).toMatch(/runs 0\.38\.0.*needs 0\.39\.0\+/);
    expect(noChangeHint(Command.CalVolts, '0.38.0')).not.toMatch(/does not handle/);
  });

  it('a pre-0.34 board says "not reported" rather than a confident no', () => {
    const d = diffConfig(Command.CalItc, null, { ...base(), itcCountsPerC: null });
    expect(d.changed).toEqual(['itcCountsPerC: not reported']);
  });

  it('echoes the console line as typed', () => {
    expect(consoleLine(Command.CalShunt, 0.0001, true)).toBe('cal shunt 0.0001 --ref');
    expect(consoleLine(Command.CalSelf, 45.5, false)).toBe('cal self 45.5');
    expect(consoleLine(Command.ZeroCurrent)).toBe('zero');
    expect(consoleLine(Command.CalTemp, 27.2)).toBe('cal temp 27.2');
    expect(consoleLine(Command.ZeroCurrentNoTemp)).toBe('zero (no temperature needed)');
    expect(consoleLine(Command.ZeroCurrentBenchOverride)).toBe('zero (bench override - unverified)');
  });

  it('parses typed numbers, negative and comma decimals included, and refuses junk', () => {
    expect(parseInput('-70')).toBe(-70);
    expect(parseInput(' 12,6 ')).toBe(12.6);
    expect(parseInput('1e-4')).toBe(0.0001);
    for (const bad of ['', '12.6V', 'abc', '--1', 'NaN', 'Infinity']) expect(parseInput(bad)).toBeNull();
  });
});

describe('Developer Mode: no forced zero (Chris, 2026-10-25)', () => {
  // `zero force` is serial-console only. The screen must have no path that
  // sends 0x18: no button, no AFFECTED entry, no reference in its source.
  it('the screen and its command table never name ZeroCurrentForce', () => {
    const fs = require('fs') as typeof import('fs');
    const path = require('path') as typeof import('path');
    const src = fs.readFileSync(path.join(__dirname, '../src/app/developer.tsx'), 'utf8');
    expect(src).not.toMatch(/ZeroCurrentForce|Zero FORCE|Force zero/);
    expect(Object.keys(AFFECTED).map(Number)).not.toContain(Command.ZeroCurrentForce);
  });

  // The bench override (0x1b, Chris 2026-10-26) is a different opcode, not 0x18 revived.
  it('the bench override is its own opcode and the screen sends it', () => {
    const fs = require('fs') as typeof import('fs');
    const path = require('path') as typeof import('path');
    const src = fs.readFileSync(path.join(__dirname, '../src/app/developer.tsx'), 'utf8');
    expect(Command.ZeroCurrentBenchOverride).not.toBe(Command.ZeroCurrentForce);
    expect(src).toMatch(/run\(Command\.ZeroCurrentBenchOverride/);
  });
});

describe('Developer Mode: the hidden unlock', () => {
  beforeEach(() => resetDevMode());

  it('unlocks on the seventh tap inside the window, once', () => {
    let t = 1000;
    for (let i = 1; i < DEV_UNLOCK_TAPS; i++) expect(tapForDevMode((t += 200))).toBe(false);
    expect(devModeUnlocked()).toBe(false);
    expect(tapForDevMode((t += 200))).toBe(true);
    expect(devModeUnlocked()).toBe(true);
    expect(tapForDevMode((t += 200))).toBe(false);
  });

  it('remembers the bench board for one-tap Reconnect, for the session only, without its stale signal strength', () => {
    expect(lastBenchBoard()).toBeNull();
    rememberBenchBoard({ id: 'p-1', deviceId: 'BEEF', name: 'BBUD-BEEF', rssi: -48, kind: 'ble' });
    expect(lastBenchBoard()).toEqual({ id: 'p-1', deviceId: 'BEEF', name: 'BBUD-BEEF', rssi: null, kind: 'ble' });
    resetDevMode();
    expect(lastBenchBoard()).toBeNull();
  });

  it('a pause longer than the window starts the count again', () => {
    let t = 1000;
    for (let i = 1; i < DEV_UNLOCK_TAPS; i++) tapForDevMode((t += 200));
    expect(tapForDevMode((t += DEV_TAP_WINDOW_MS + 1))).toBe(false);
    expect(devModeUnlocked()).toBe(false);
  });
});

describe('Developer Mode: the simulator echoes the calibration opcodes', () => {
  const sim = () => new SimTransport({ deviceId: 'aabbcc010203', scenario: 'healthy', timeScale: 1 });

  it('moves the Config fields the board would, so the diff has something to show', async () => {
    const s = sim();
    const before = await s.readConfig();
    await s.sendCommand(Command.CalVolts, argCalVolts(12.6 * 1.001));
    await s.sendCommand(Command.CalShunt, argCalShunt(0.000098, true));
    await s.sendCommand(Command.CalSelf, argCalSelf(45.5, true));
    await s.sendCommand(Command.CalItc, argCalItc(-70));
    const after = await s.readConfig();
    expect(diffConfig(Command.CalVolts, before, after).changed[0]).toMatch(/^vGainPpm: 0 ppm .* -> 1000 ppm/);
    expect(after.shuntMicroOhm).toBe(98);
    expect(after.shuntVerified).toBe(true);
    expect(after.selfCurrentSet).toBe(true);
    expect(after.itcCountsPerC).toBe(-70);

    // cal temp: offset = applied - raw, on every REPORTED temperature; only calibratedAt on the wire.
    const preTemp = await s.readConfig();
    s.engine.tick(0.001);   // a settled reading, as on a running board
    // Relative to raw: raw follows the UTC hour (16-28 °C), and a fixed value is refused whenever it is over 10 °C away.
    const appliedC = s.engine.rawTempC() + 5;
    await s.sendCommand(Command.CalTemp, argCalTemp(appliedC));
    const postTemp = await s.readConfig();
    expect(postTemp.calibratedAt).toBeGreaterThan(0);
    expect({ ...postTemp, calibratedAt: preTemp.calibratedAt }).toEqual(preTemp);
    const eng = s.engine;
    expect(eng.tempOffsetC).toBeCloseTo(Math.fround(appliedC) - eng.rawTempC(), 5);
    // The next telemetry reads the applied value (within one tick's drift and noise); the physics does not move.
    const tel = eng.tick(0.001);
    expect(tel.tempC).toBeCloseTo(appliedC, 0);
    expect(eng.rawTempC()).not.toBeCloseTo(tel.tempC!, 3);
    // Refused as the board refuses: an offset over 10 °C from its own reading moves nothing.
    const offBefore = eng.tempOffsetC;
    const cfgBefore = await s.readConfig();
    await s.sendCommand(Command.CalTemp, argCalTemp(eng.rawTempC() + 10.5));
    expect(eng.tempOffsetC).toBe(offBefore);
    expect(await s.readConfig()).toEqual(cfgBefore);
    await s.sendCommand(Command.CalReset);
    expect(eng.tempOffsetC).toBe(0);

    // As calpol::decideZero with a usable temperature (the simulator always has one): the
    // no-temperature zero stamps and is unforced like 0x10; the bench override stamps and is
    // ALWAYS forced; and the next unforced zero clears ZERO_FORCED (onZeroStored).
    await s.sendCommand(Command.CalReset);
    await s.sendCommand(Command.ZeroCurrentNoTemp);
    expect(await s.readConfig()).toMatchObject({ zeroed: true, zeroTempC: 25, zeroForced: false });
    await s.sendCommand(Command.CalReset);
    const pre = await s.readConfig();
    await s.sendCommand(Command.ZeroCurrentBenchOverride);
    const post = await s.readConfig();
    expect(post).toMatchObject({ zeroed: true, zeroTempC: 25, zeroForced: true });
    expect(diffConfig(Command.ZeroCurrentBenchOverride, pre, post).changed)
      .toEqual(['zeroed: no -> yes', 'zeroTempC: not reported -> 25 °C', 'zeroForced: no -> yes']);
    await s.sendCommand(Command.ZeroCurrent);
    expect(await s.readConfig()).toMatchObject({ zeroed: true, zeroForced: false });
    await s.sendCommand(Command.CalReset);

    // 0x18 does nothing: the forced zero is serial-console only (2026-10-25), as on the board.
    const beforeForce = await s.readConfig();
    await s.sendCommand(Command.ZeroCurrentForce);
    expect(await s.readConfig()).toEqual(beforeForce);
    await s.sendCommand(Command.CalReset);
    const reset = await s.readConfig();
    expect(reset).toMatchObject({ vGainPpm: 0, shuntMicroOhm: 100, zeroed: false, zeroForced: false, itcCountsPerC: 0 });
    s.disconnect?.();
  });

  it('refuses a malformed frame as calcmd::parse does: nothing moves', async () => {
    const s = sim();
    const before = await s.readConfig();
    await s.sendCommand(Command.CalShunt, new Uint8Array([0x17, 0xb7, 0xd1, 0x38, 0x02]));   // flag 2
    await s.sendCommand(Command.CalVolts, argCalShunt(12.6, true));                          // wrong length
    expect(await s.readConfig()).toEqual(before);
    // and the frame itself is still the golden one
    expect(Array.from(encodeCommand(Command.CalReset), (x) => x.toString(16).padStart(2, '0')).join('')).toBe('1700eb87');
    s.disconnect?.();
  });
});
