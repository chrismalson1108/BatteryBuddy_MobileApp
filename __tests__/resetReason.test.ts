/**
 * The board's reset cause, decoded.
 *
 * Over 2026-09-29/30 the reboot counter climbed 0 -> 355 and the user's report
 * was literally "not sure if it is because the ESP32 is restarting or what".
 * STATUS byte 28 has carried esp_reset_reason() since firmware 0.26.0 and the
 * app never decoded it. The two traps are both about ZERO: it is
 * ESP_RST_UNKNOWN, and it is also what every board before 0.26 writes - so it
 * must read "not reported", never as a healthy reset or as a code.
 */
import {
  resetReasonFromWire, resetReasonName, resetReasonLabel, isRecentBoot,
  firmwareAtLeast, RESET_FAULT_CODES, RECENT_BOOT_MS,
} from '../src/domain/resetReason';

describe('resetReasonFromWire', () => {
  it('0 is not reported, not a reason', () => {
    expect(resetReasonFromWire(0)).toBeNull();
  });
  it('passes a real code through', () => {
    expect(resetReasonFromWire(6)).toBe(6);
    expect(resetReasonFromWire(1)).toBe(1);
  });
  it('refuses what a u16 cannot be', () => {
    expect(resetReasonFromWire(NaN)).toBeNull();
    expect(resetReasonFromWire(-1)).toBeNull();
    expect(resetReasonFromWire(2.5)).toBeNull();
  });
});

describe('resetReasonName', () => {
  it('names the esp_reset_reason_t values', () => {
    expect([1, 2, 3, 4, 5, 6, 7, 8, 9, 10].map(resetReasonName)).toEqual([
      'POWERON', 'EXT', 'SW', 'PANIC', 'INT_WDT', 'TASK_WDT', 'WDT', 'DEEPSLEEP', 'BROWNOUT', 'SDIO',
    ]);
  });
  it('6 is TASK_WDT and 9 is BROWNOUT', () => {
    expect(resetReasonName(6)).toBe('TASK_WDT');
    expect(resetReasonName(9)).toBe('BROWNOUT');
  });
  it('an unknown code is named by number, not guessed', () => {
    expect(resetReasonName(99)).toBe('code 99');
  });
  it('null - and a raw 0 - say why there is no answer', () => {
    expect(resetReasonName(null)).toBe('not reported (firmware before 0.26)');
    expect(resetReasonName(0)).toBe('not reported (firmware before 0.26)');
  });
});

describe('resetReasonLabel is version-aware', () => {
  it('(0, 0.27.0) is not reported and not a fault', () => {
    const l = resetReasonLabel(0, '0.27.0');
    expect(l.reported).toBe(false);
    expect(l.fault).toBe(false);
    expect(l.label).toMatch(/not reported/);
  });
  it('(6, 0.27.0) is the task watchdog, and a fault', () => {
    const l = resetReasonLabel(6, '0.27.0');
    expect(l).toEqual({ label: expect.stringMatching(/task watchdog/), fault: true, reported: true });
  });
  it('(1, 0.27.0) is power-on, which is normal', () => {
    const l = resetReasonLabel(1, '0.27.0');
    expect(l.reported).toBe(true);
    expect(l.fault).toBe(false);
    expect(l.label).toMatch(/power-on/);
  });
  it('(9, 0.28.0) is a brownout, and a fault', () => {
    const l = resetReasonLabel(9, '0.28.0');
    expect(l.fault).toBe(true);
    expect(l.label).toMatch(/brownout/);
  });
  it('(6, 0.25.0) is NOT reported - byte 28 did not carry the cause before 0.26.0', () => {
    const l = resetReasonLabel(6, '0.25.0');
    expect(l.reported).toBe(false);
    expect(l.fault).toBe(false);
    expect(l.label).toMatch(/before 0\.26/);
  });
  it('the fault set is panic and the watchdogs and brownout', () => {
    expect([...RESET_FAULT_CODES]).toEqual([4, 5, 6, 7, 9]);
    for (const c of [4, 5, 6, 7, 9]) expect(resetReasonLabel(c, '0.26.0').fault).toBe(true);
    for (const c of [1, 2, 3, 8, 10, 99]) expect(resetReasonLabel(c, '0.26.0').fault).toBe(false);
  });
  it('an unreadable firmware string does not hide a real code', () => {
    // Pre-0.26 boards send 0, so a non-zero code is the board talking.
    expect(resetReasonLabel(6, null).reported).toBe(true);
  });
});

describe('isRecentBoot', () => {
  it('is under two minutes of uptime', () => {
    expect(RECENT_BOOT_MS).toBe(120_000);
    expect(isRecentBoot(0)).toBe(true);
    expect(isRecentBoot(119_999)).toBe(true);
    expect(isRecentBoot(120_000)).toBe(false);
    expect(isRecentBoot(3_600_000)).toBe(false);
  });
  it('an unknown uptime is not evidence of a boot', () => {
    expect(isRecentBoot(null)).toBe(false);
    expect(isRecentBoot(NaN)).toBe(false);
  });
});

describe('firmwareAtLeast', () => {
  it('compares numerically, not as strings', () => {
    expect(firmwareAtLeast('0.10.0', '0.9.0')).toBe(true);
    expect(firmwareAtLeast('0.25.0', '0.26.0')).toBe(false);
    expect(firmwareAtLeast('0.26.0', '0.26.0')).toBe(true);
    expect(firmwareAtLeast('v0.28.1', '0.28.0')).toBe(true);
  });
  it('returns null, not false, when it cannot tell', () => {
    expect(firmwareAtLeast(null, '0.26.0')).toBeNull();
    expect(firmwareAtLeast('banana', '0.26.0')).toBeNull();
  });
});
