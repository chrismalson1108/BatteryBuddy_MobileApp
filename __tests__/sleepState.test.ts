/**
 * The monitor's sleep cycle (firmware 0.48.0): GATT.SLEEP, SetSleepConfig, SleepNow,
 * the "asleep" mark in the advertisement, the app's guess that a monitor is asleep,
 * and the words the vehicle screen shows for it.
 *
 * The bytes are the firmware's own: lib/Ble/src/BleWire.h packSleepState and
 * test/sleepcycle_vectors.cpp / test/opcodes_vectors.cpp pin the same literals.
 * Guide: the firmware repo's docs/APP_SLEEP_INTEGRATION.md (copied to docs/firmware-0.50/).
 */
import { Command, GATT } from '../src/device/contract';
import { encodeCommand } from '../src/device/codec';
import {
  SleepPhase, argSleepConfig, connectBudgetMs, decodeSleepState, likelyAsleep, parseSleepAdvert, wakeWaitWords,
  type SleepMemory,
} from '../src/device/sleep';
import { connectionWords } from '../src/ui/vehicle/connectionWords';

const hex = (b: Uint8Array) => Array.from(b, (x) => x.toString(16).padStart(2, '0')).join('');
const un = (h: string) => new Uint8Array((h.match(/../g) ?? []).map((x) => parseInt(x, 16)));
const b64 = (b: Uint8Array) => Buffer.from(b).toString('base64');

const STATE = '0102010130003c00050a100e0000201c000088000000050074e8';
const DEFAULTS = { enabled: true, afterHours: 48, periodS: 60, windowS: 5, changeMv: 10 };

describe('GATT.SLEEP decodes the firmware golden', () => {
  it('is characteristic b0a7000f', () => {
    expect(GATT.SLEEP).toBe('b0a7000f-9e1f-4b3a-8c2d-1f4e5a6b7c8d');
  });

  it('armed, on, last woken by a phone, sleeps in an hour', () => {
    expect(decodeSleepState(un(STATE))).toEqual({
      phase: SleepPhase.Armed, enabled: true, benchCycle: false, lastWake: 1, afterHours: 48, periodS: 60, windowS: 5,
      changeMv: 10, sleepsInS: 3600, sleptS: 7200, wakes: 136, hold: 5,
    });
  });

  it('refuses every single flipped bit, a short frame and another version', () => {
    for (let i = 0; i < 26; i++) {
      const c = un(STATE);
      c[i] ^= 1;
      expect(() => decodeSleepState(c)).toThrow();
    }
    expect(() => decodeSleepState(un(STATE).slice(0, 25))).toThrow();
  });
});

describe('the two sleep commands', () => {
  it('SetSleepConfig with the defaults is the firmware frame 1d070130003c00050a2e78', () => {
    expect(hex(encodeCommand(Command.SetSleepConfig, argSleepConfig(DEFAULTS)))).toBe('1d070130003c00050a2e78');
  });

  it('SleepNow is 1e00733d', () => {
    expect(hex(encodeCommand(Command.SleepNow))).toBe('1e00733d');
  });

  it.each([
    { afterHours: 0 }, { afterHours: 721 }, { periodS: 19 }, { periodS: 601 }, { windowS: 2 }, { windowS: 31, periodS: 600 },
    { changeMv: 4 }, { changeMv: 201 }, { periodS: 20, windowS: 11 }, { periodS: 60.5 },
  ])('refuses %j, which the board would ignore without a reply', (c) => {
    expect(() => argSleepConfig({ ...DEFAULTS, ...c })).toThrow();
  });

  it('accepts the limits', () => {
    expect(() => argSleepConfig({ ...DEFAULTS, periodS: 20, windowS: 10 })).not.toThrow();
    expect(() => argSleepConfig({ ...DEFAULTS, afterHours: 720, periodS: 600, windowS: 30, changeMv: 200 })).not.toThrow();
  });
});

describe('the "asleep" mark in the scan response', () => {
  it('reads the mark a sleeping monitor sends', () => {
    expect(parseSleepAdvert(b64(un('ffffb501033c0005')))).toEqual({ autoOn: true, asleep: true, periodS: 60, windowS: 5 });
    expect(parseSleepAdvert(b64(un('ffffb501023c0005')))).toEqual({ autoOn: false, asleep: true, periodS: 60, windowS: 5 });
  });

  it('is null for no data, another device and another version', () => {
    expect(parseSleepAdvert(null)).toBeNull();
    expect(parseSleepAdvert(b64(un('4c000215')))).toBeNull();
    expect(parseSleepAdvert(b64(un('ffffb502033c0005')))).toBeNull();
  });
});

describe('the guess that a monitor is asleep', () => {
  const t0 = 1_800_000_000_000;
  const m: SleepMemory = { enabled: true, afterHours: 48, periodS: 60, armed: true, sleepsInS: 3600, linkEndedMs: t0, sentToSleep: false };

  it('an hour after the link ended, when the last read said so', () => {
    expect(likelyAsleep(m, t0 + 3_599_000)).toBe(false);
    expect(likelyAsleep(m, t0 + 3_600_000)).toBe(true);
  });

  it('a door was open at the last read: an hour if armed, the full 48 h if not', () => {
    expect(likelyAsleep({ ...m, sleepsInS: null }, t0 + 3_599_000)).toBe(false);
    expect(likelyAsleep({ ...m, sleepsInS: null }, t0 + 3_600_000)).toBe(true);
    expect(likelyAsleep({ ...m, armed: false, sleepsInS: null }, t0 + 47 * 3_600_000)).toBe(false);
    expect(likelyAsleep({ ...m, armed: false, sleepsInS: null }, t0 + 48 * 3_600_000)).toBe(true);
  });

  it('never when sleep is off or nothing is known, always after SleepNow', () => {
    expect(likelyAsleep({ ...m, enabled: false }, t0 + 1e10)).toBe(false);
    expect(likelyAsleep(null, t0)).toBe(false);
    expect(likelyAsleep({ ...m, enabled: false, sentToSleep: true }, t0 + 1)).toBe(true);
  });

  it('allows two wakes and a margin for a connection, 12 s otherwise', () => {
    expect(connectBudgetMs(m, t0)).toBe(12_000);
    expect(connectBudgetMs(m, t0 + 3_600_000)).toBe(135_000);
    expect(connectBudgetMs(null, t0)).toBe(12_000);
  });

  it('says how long, from the monitor\'s own period', () => {
    expect(wakeWaitWords(60)).toBe('up to a minute');
    expect(wakeWaitWords(90)).toBe('up to 2 minutes');
    expect(wakeWaitWords(300)).toBe('up to 5 minutes');
  });
});

describe('connectionWords with a sleeping monitor', () => {
  const base = { isLive: false, phase: 'disconnected', reconnecting: false, hasMonitor: true, lastError: null, monitorLabel: null };
  const w = wakeWaitWords(60);

  it('not connected: Asleep, with a Connect button', () => {
    expect(connectionWords({ ...base, asleepWait: w })).toMatchObject({
      kind: 'asleep', chip: 'Asleep', action: 'connect',
      line: 'The monitor is probably asleep to save the battery. Connecting can take up to a minute, near the car.',
    });
  });

  it('connecting or reconnecting: Waking the monitor, with a Stop button', () => {
    for (const i of [{ ...base, asleepWait: w, phase: 'connecting' }, { ...base, asleepWait: w, reconnecting: true }]) {
      expect(connectionWords(i)).toMatchObject({ kind: 'waking', action: 'stop', line: 'It is asleep to save the battery. This can take up to a minute. Stay near the car.' });
    }
  });

  it('the long attempt failed: Couldn\'t connect, Try again, and the same explanation', () => {
    expect(connectionWords({ ...base, asleepWait: w, lastError: 'Operation timed out' })).toMatchObject({ kind: 'asleep', chip: "Couldn't connect", action: 'try-again' });
  });

  it('live, and Bluetooth off, still win', () => {
    expect(connectionWords({ ...base, isLive: true, asleepWait: w }).kind).toBe('live');
    expect(connectionWords({ ...base, lastError: 'Bluetooth is turned off', asleepWait: w }).kind).toBe('bluetooth-off');
    expect(connectionWords({ ...base, phase: 'discovering', asleepWait: w }).kind).toBe('connecting');
  });

  it('changes nothing when the monitor is not thought asleep', () => {
    for (const phase of ['disconnected', 'connecting', 'discovering', 'scanning', 'error']) {
      for (const reconnecting of [false, true]) {
        for (const lastError of [null, 'Operation timed out']) {
          const i = { ...base, phase, reconnecting, lastError };
          expect(connectionWords({ ...i, asleepWait: null })).toEqual(connectionWords(i));
        }
      }
    }
  });
});
