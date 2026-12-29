/**
 * The monitor's sleep cycle (firmware 0.48.0+): GATT.SLEEP, the two sleep
 * commands, the "asleep" mark in the advertisement, and what to tell the user.
 * Byte layouts: the firmware repo's docs/APP_SLEEP_INTEGRATION.md. Pure.
 */
import { ContractError, base64ToBytes, crc16 } from './codec';

export const SLEEP_STATE_BYTES = 26;
export const SLEEP_STATE_VERSION = 1;

/** Byte 1. A phone reads Awake or Armed: connecting ends a sleep window. */
export enum SleepPhase { Awake = 0, Window = 1, Armed = 2 }

/** Byte 3: what ended the last sleep. A later firmware may add codes. */
export enum SleepWake {
  None = 0, Phone = 1, Voltage = 2, Load = 3, Charging = 4, NoReading = 5,
  CarChanged = 6, Console = 7, NoAdvertising = 8, Reset = 9, Blocked = 10,
}

/** Byte 22: what an automatic sleep is waiting for. A later firmware may add codes. */
export enum SleepHold {
  None = 0, Off = 1, SomethingOn = 2, NotMeasuring = 3, Phone = 4,
  QuietTime = 5, ParkedTime = 6, NoAdvertising = 7, Busy = 8,
}

export interface SleepConfig {
  enabled: boolean;
  /** Hours with no phone and no change in the car's state, before the first sleep. 1..720 */
  afterHours: number;
  /** One wake per this many seconds. 20..600, and at least windowS + 10 */
  periodS: number;
  /** Seconds on per wake, the restart included. 3..30 */
  windowS: number;
  /** A battery voltage change between two wakes, up or down, that ends the sleep, mV. 5..200 */
  changeMv: number;
}

export interface SleepState extends SleepConfig {
  phase: SleepPhase;
  /** The last sleep was a bench one (`sleep auto now force`). */
  benchCycle: boolean;
  lastWake: SleepWake;
  /** Seconds until it sleeps if this phone left now and nothing else happened. null: not scheduled, see hold. */
  sleepsInS: number | null;
  /** The last cycle: seconds spent asleep, and timed wakes. */
  sleptS: number;
  wakes: number;
  hold: SleepHold;
}

export function decodeSleepState(b: Uint8Array): SleepState {
  if (b.length < SLEEP_STATE_BYTES) throw new ContractError('SleepState', `expected ${SLEEP_STATE_BYTES} bytes, got ${b.length}`);
  const dv = new DataView(b.buffer, b.byteOffset, b.byteLength);
  if (crc16(b, 0, SLEEP_STATE_BYTES - 2) !== dv.getUint16(SLEEP_STATE_BYTES - 2, true)) throw new ContractError('SleepState', 'CRC mismatch');
  if (dv.getUint8(0) !== SLEEP_STATE_VERSION) throw new ContractError('SleepState', `version ${dv.getUint8(0)} from device. Update the app.`);
  const flags = dv.getUint8(2);
  const inS = dv.getUint32(10, true);
  return {
    phase: dv.getUint8(1),
    enabled: (flags & 1) !== 0,
    benchCycle: (flags & 2) !== 0,
    lastWake: dv.getUint8(3),
    afterHours: dv.getUint16(4, true),
    periodS: dv.getUint16(6, true),
    windowS: dv.getUint8(8),
    changeMv: dv.getUint8(9),
    sleepsInS: inS === 0xffffffff ? null : inS,
    sleptS: dv.getUint32(14, true),
    wakes: dv.getUint32(18, true),
    hold: dv.getUint8(22),
  };
}

/** The same limits as the board, which refuses the whole command if one field is out of range. */
export function sleepConfigValid(c: SleepConfig): boolean {
  const whole = (v: number, lo: number, hi: number) => Number.isInteger(v) && v >= lo && v <= hi;
  return whole(c.afterHours, 1, 720) && whole(c.periodS, 20, 600) && whole(c.windowS, 3, 30)
    && whole(c.changeMv, 5, 200) && c.periodS >= c.windowS + 10;
}

/** Command.SetSleepConfig's argument, 7 bytes. */
export function argSleepConfig(c: SleepConfig): Uint8Array {
  if (!sleepConfigValid(c)) throw new RangeError('sleep settings out of range');
  const b = new Uint8Array(7);
  const dv = new DataView(b.buffer);
  dv.setUint8(0, c.enabled ? 1 : 0);
  dv.setUint16(1, c.afterHours, true);
  dv.setUint16(3, c.periodS, true);
  dv.setUint8(5, c.windowS);
  dv.setUint8(6, c.changeMv);
  return b;
}

/** The mark in the scan response, sent only while asleep. null: another device's data. */
export interface SleepAdvert { autoOn: boolean; asleep: boolean; periodS: number; windowS: number }

export function parseSleepAdvert(manufacturerData: string | null | undefined): SleepAdvert | null {
  if (!manufacturerData) return null;
  const b = base64ToBytes(manufacturerData);
  // FF FF = no company, B5 = ours, then the version.
  if (b.length < 8 || b[0] !== 0xff || b[1] !== 0xff || b[2] !== 0xb5 || b[3] !== 1) return null;
  return { autoOn: (b[4] & 1) !== 0, asleep: (b[4] & 2) !== 0, periodS: b[5] | (b[6] << 8), windowS: b[7] };
}

/** After a wake, until the car is used, the monitor sleeps again after this long without a phone or a load. */
export const QUIET_HOUR_S = 3600;

/** Kept per monitor, so the app has something to say while no link is up. */
export interface SleepMemory {
  enabled: boolean;
  afterHours: number;
  periodS: number;
  /** From the last read before the link ended: phase was Armed, so one quiet hour is enough. */
  armed: boolean;
  /** From the same read. null if something was on at that moment, such as a door light. */
  sleepsInS: number | null;
  linkEndedMs: number;
  /** This phone sent SleepNow and the link then dropped. */
  sentToSleep: boolean;
}

/** A guess: nothing on the air says "asleep" between two windows. Clear the memory on the next connect. */
export function likelyAsleep(m: SleepMemory | null, nowMs: number): boolean {
  if (!m) return false;
  if (m.sentToSleep) return true;
  if (!m.enabled) return false;
  const waitS = m.sleepsInS ?? (m.armed ? QUIET_HOUR_S : m.afterHours * 3600);
  return nowMs - m.linkEndedMs >= waitS * 1000;
}

/** How long one attempt may take: the usual 12 s, or two wakes and a margin, so one missed window is not a failure. */
export function connectBudgetMs(m: SleepMemory | null, nowMs: number): number {
  return m && likelyAsleep(m, nowMs) ? (2 * m.periodS + 15) * 1000 : 12_000;
}

/** "up to a minute", "up to 5 minutes". */
export function wakeWaitWords(periodS: number): string {
  return periodS <= 60 ? 'up to a minute' : `up to ${Math.ceil(periodS / 60)} minutes`;
}
