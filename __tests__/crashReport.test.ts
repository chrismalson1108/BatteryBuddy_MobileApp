/**
 * The crash report's enum tables and the words the screen puts on them.
 *
 * ⚠️ EVERY VALUE IS PINNED ONE BY ONE AGAINST THE FIRMWARE'S TABLE because the
 * app COPIES the firmware's enums (src/CrashReport.h). A renumbered LoopPhase
 * compiles on both sides and the phone then names the wrong step of loop() for
 * every death from then on - "StatusLed" when the board died in Store.poll.
 * The fixture tables are the firmware's own JSON (test/crashreport_vectors.cpp),
 * copied verbatim, so a drift on either side fails here.
 */
import FW from './fixtures/firmware_vectors.json';
import {
  CRASH_FLAG, LOOP_PHASE_NAMES, BLE_PHASE_NAMES, SAMPLER_PHASE_NAMES,
  loopPhaseName, blePhaseName, samplerPhaseName, bulkOpName, starvedTask,
  describeLastReset, CRASH_REPORT_FIRMWARE,
} from '../src/domain/crashReport';
import { decodeDeviceInfo } from '../src/device/codec';
import type { LastReset } from '../src/device/contract';

const V = FW.vectors.deviceInfoCrash;
const unhex = (s: string) => new Uint8Array((s.match(/../g) ?? []).map((h) => parseInt(h, 16)));
const entries = (t: Record<string, string>) => Object.entries(t).map(([k, v]) => [Number(k), v] as [number, string]);

describe('LoopPhase: the firmware table, value by value', () => {
  test.each(entries(V.loopPhaseNames))('%i -> %s', (value, name) => {
    expect(LOOP_PHASE_NAMES[value]).toBe(name);
    expect(loopPhaseName(value)).toBe(name);
  });
  // 0.35.0 added 16 Wifi (firmware LP_Wifi; crashreport_vectors.cpp emits the table).
  test('exactly 17 values, and 17 itself has no name', () => {
    expect(Object.keys(LOOP_PHASE_NAMES)).toHaveLength(17);
    expect(Object.keys(V.loopPhaseNames)).toHaveLength(17);
    expect(loopPhaseName(17)).toBe('phase 17');
  });
});

describe('BlePhase: the firmware table, value by value', () => {
  test.each(entries(V.blePhaseNames))('%i -> %s', (value, name) => {
    expect(BLE_PHASE_NAMES[value]).toBe(name);
    expect(blePhaseName(value)).toBe(name);
  });
  // 0.35.0 added 15 NotifyWifi and 16 WifiRead (wifi16 builds); 0.36.0 added
  // 17 NotifyConsole (both builds) - copied from the firmware's
  // crashreport_vectors.cpp JSON at PR #37, 2f713ff.
  // 0.47.0 added 18 StatusRead (Status repacks on read, OPEN_WORK E45 F2) -
  // copied from the firmware's crashreport_vectors.cpp JSON.
  test('exactly 19 values, and 19 has no name', () => {
    expect(Object.keys(BLE_PHASE_NAMES)).toHaveLength(19);
    expect(Object.keys(V.blePhaseNames)).toHaveLength(19);
    expect(BLE_PHASE_NAMES[17]).toBe('NotifyConsole');
    expect(BLE_PHASE_NAMES[18]).toBe('StatusRead');
    expect(blePhaseName(19)).toBe('phase 19');
  });
  test('10 OnStatus is reserved and never set by the firmware, but keeps its slot', () => {
    expect(BLE_PHASE_NAMES[10]).toBe('OnStatus');
  });
});

describe('SamplerPhase: the firmware table, value by value', () => {
  test.each(entries(V.samplerPhaseNames))('%i -> %s', (value, name) => {
    expect(SAMPLER_PHASE_NAMES[value]).toBe(name);
    expect(samplerPhaseName(value)).toBe(name);
  });
  test('exactly 8 values, and 8 has no name', () => {
    expect(Object.keys(SAMPLER_PHASE_NAMES)).toHaveLength(8);
    expect(samplerPhaseName(8)).toBe('phase 8');
  });
});

describe('byte 17 flag bits are the firmware\'s kFlag* values', () => {
  test('each bit', () => {
    const f = V.reportFlags;
    expect(CRASH_FLAG.PRESENT).toBe(f.present);
    expect(CRASH_FLAG.CORE_SUMMARY_OK).toBe(f.coreSummaryOk);
    expect(CRASH_FLAG.CRUMBS_VALID).toBe(f.crumbsValid);
    expect(CRASH_FLAG.STARVED_LOOP).toBe(f.starvedLoop);
    expect(CRASH_FLAG.STARVED_SAMPLER).toBe(f.starvedSampler);
    expect(CRASH_FLAG.STARVED_IDLE0).toBe(f.starvedIdle0);
    expect(CRASH_FLAG.COREDUMP_STALE).toBe(f.coredumpStale);
    expect(CRASH_FLAG.WAS_CONNECTED).toBe(f.wasConnected);
    // Eight distinct bits covering the byte once.
    expect(Object.values(CRASH_FLAG).reduce((a, b) => a | b, 0)).toBe(0xff);
  });
});

describe('bulk op names are the wire\'s BulkOp values', () => {
  test('known ops, none, and an unknown code', () => {
    expect(bulkOpName(0)).toBe('none');
    expect(bulkOpName(1)).toBe('ListCranks');
    expect(bulkOpName(2)).toBe('CrankWaveform');
    expect(bulkOpName(3)).toBe('Samples');
    expect(bulkOpName(0x10)).toBe('Ack');
    expect(bulkOpName(0x1f)).toBe('Abort');
    expect(bulkOpName(7)).toBe('op 7');
  });
});

describe('starvedTask: the watchdog\'s verdict, or none', () => {
  const r = (flags: number): LastReset => ({ ...decodeDeviceInfo(unhex(V.hex)).lastReset!, flags,
    starvedLoop: !!(flags & 0x08), starvedSampler: !!(flags & 0x10), starvedIdle0: !!(flags & 0x20) });
  test('loop, sampler, both, IDLE0 by elimination, and no verdict (a PANIC)', () => {
    expect(starvedTask(r(0x08))).toBe('loopTask');
    expect(starvedTask(r(0x10))).toBe('the sampler task');
    expect(starvedTask(r(0x18))).toBe('loopTask and the sampler task');
    expect(starvedTask(r(0x20))).toBe('IDLE0 (neither of ours, by elimination)');
    expect(starvedTask(r(0x05))).toBeNull();
  });
});

describe('describeLastReset: the words on the Last reset card', () => {
  const golden = decodeDeviceInfo(unhex(V.hex)).lastReset!;

  test('firmware before 0.29 (no report) says so and names the version to update to', () => {
    const d = describeLastReset(null);
    expect(d.title).toBe('This firmware does not report why it reset');
    expect(d.lines.join(' ')).toMatch(/update to 0\.29\.0/);
    expect(CRASH_REPORT_FIRMWARE).toBe('0.29.0');
  });

  test('the golden death: TASK_WDT, loopTask starved in BleBulk / NotifyBulk / WaitDrdy, 10.3 s after the sync request', () => {
    const d = describeLastReset(golden);
    expect(d.title).toBe('TASK_WDT');
    const all = d.lines.join('\n');
    expect(all).toMatch(/stuck in BleBulk \/ NotifyBulk \/ WaitDrdy/);
    expect(all).toMatch(/loopTask starved/);
    expect(all).toMatch(/bulk transfer in flight: Samples/);
    expect(all).toMatch(/10\.3 s after the last sync request/);
    expect(all).toMatch(/11\.0 s after the last connect/);
    expect(all).toMatch(/0x400d2130/);
    expect(all).not.toMatch(/earlier crash/);
    expect(d.instruction).toBe('Run `crash` on the serial console for the full backtrace.');
    expect(d.fault).toBe(true);
  });

  test('a stale core dump is labelled as an earlier crash, and a PANIC has no starved verdict', () => {
    const d = describeLastReset({ ...golden, resetReason: 4, flags: 0x47, starvedLoop: false,
      coredumpStale: true, sinceBulkS: null, sinceConnectS: null, wasConnected: false });
    expect(d.title).toBe('PANIC');
    const all = d.lines.join('\n');
    expect(all).toMatch(/0x400d2130 \(from an earlier crash\)/);
    expect(all).not.toMatch(/starved/);
    expect(all).not.toMatch(/after the last/);
  });

  test('an unknown phase value renders as "phase N", never a wrong name', () => {
    const d = describeLastReset({ ...golden, loopPhase: 99, blePhase: 77, samplerPhase: 55 });
    expect(d.lines.join('\n')).toMatch(/stuck in phase 99 \/ phase 77 \/ phase 55/);
  });

  test('a deliberate reset (POWERON) with no crumbs is not a fault and says so plainly', () => {
    const d = describeLastReset({ ...golden, resetReason: 1, flags: 0x01, crumbsValid: false,
      coreSummaryOk: false, starvedLoop: false, wasConnected: false, excPc: null,
      loopPhase: 0, blePhase: 0, samplerPhase: 0, bulkOp: 0, sinceConnectS: null, sinceBulkS: null });
    expect(d.title).toBe('POWERON');
    expect(d.fault).toBe(false);
    expect(d.lines.join('\n')).not.toMatch(/stuck in/);
  });

  test('a PANIC with no crumbs (died before they were armed: start-up, or the first boot after an update) is never called "not a crash"', () => {
    // ⚠️ WHY: firmware CrashReport.h buildReport takes crumbs only when they were
    // armed (kLiveMagic) or written from the ISR. A boot-loop panic before
    // bootReport() runs, or the first fault after an OTA, arrives as a fault
    // reason with CRUMBS_VALID clear. The card used to say "not a crash" under
    // a red PANIC title.
    const d = describeLastReset({ ...golden, resetReason: 4, flags: 0x03, coreSummaryOk: true,
      crumbsValid: false, starvedLoop: false, wasConnected: false, excPc: 0x400d2130,
      loopPhase: 0, blePhase: 0, samplerPhase: 0, bulkOp: 0, sinceConnectS: null, sinceBulkS: null });
    expect(d.title).toBe('PANIC');
    expect(d.fault).toBe(true);
    for (const line of d.lines) expect(line).not.toMatch(/not a crash/);
    expect(d.lines.join('\n')).toMatch(/did not record what its tasks were doing before this fault/);
    expect(d.lines.join('\n')).toMatch(/0x400d2130/);
    expect(d.instruction).toBe('Run `crash` on the serial console for the full backtrace.');
  });

  test('a TASK_WDT whose crumbs were not the death record is a fault, not "not a crash"', () => {
    const d = describeLastReset({ ...golden, resetReason: 6, flags: 0x01, crumbsValid: false,
      coreSummaryOk: false, excPc: null, starvedLoop: false, sinceConnectS: null, sinceBulkS: null });
    expect(d.fault).toBe(true);
    for (const line of d.lines) expect(line).not.toMatch(/not a crash/);
  });

  test('a POWERON with no crumbs and no core dump offers no backtrace to fetch', () => {
    const d = describeLastReset({ ...golden, resetReason: 1, flags: 0x01, crumbsValid: false,
      coreSummaryOk: false, starvedLoop: false, wasConnected: false, excPc: null,
      loopPhase: 0, blePhase: 0, samplerPhase: 0, bulkOp: 0, sinceConnectS: null, sinceBulkS: null });
    expect(d.lines.join('\n')).toMatch(/not a crash/);
    expect(d.instruction).toBeNull();
  });

  test('reset reason 0 with a report present is UNKNOWN, not "code 0" and not "not reported"', () => {
    const d = describeLastReset({ ...golden, resetReason: null });
    expect(d.title).toBe('UNKNOWN');
  });
});
