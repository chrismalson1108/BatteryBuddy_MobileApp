/**
 * The crash report's names, and the words the diagnostics screen puts on it.
 *
 * Firmware 0.29.0 makes every reset describe itself in DeviceInfo bytes 16-29
 * (src/CrashReport.h in the firmware repo): the reset reason, which
 * watchdog-subscribed task starved, the step of loop() / the BLE stack / the
 * sampler each was in, the bulk transfer in flight, the core dump's exception
 * PC, and how long after the last connect and the last sync request it died.
 * The board on Chris's car resets ~11 s after every sync starts and the reset
 * reason alone could not say which task starved
 * (firmware docs/RESET_INVESTIGATION_2026-10-01.md).
 *
 * ⚠️ THE TABLES BELOW ARE COPIED FROM THE FIRMWARE, VALUE BY VALUE. Its enums
 * are the wire: a renumbered LoopPhase compiles on both sides and the phone
 * then names the wrong step for every death from then on. Each value is pinned
 * in __tests__/crashReport.test.ts against the JSON the firmware's
 * test/crashreport_vectors.cpp prints. Append; never insert.
 *
 * ⚠️ NOTHING HERE IS A MEASUREMENT, AND NOTHING SAYS IT IS. It is the board's
 * account of where its tasks were when the watchdog fired. An unknown phase
 * renders as "phase N", never as the nearest name.
 *
 * Pure: the diagnostics screen and the export both read it.
 */
import { BulkOp, CrashFlag, type LastReset } from '../device/contract';
import { RESET_FAULT_CODES } from './resetReason';

/** The firmware that first sends the report. Older boards send zeros at 16-29. */
export const CRASH_REPORT_FIRMWARE = '0.29.0';

/** DeviceInfo byte 17, the firmware's crash::kFlag*. */
export const CRASH_FLAG = CrashFlag;

/** crash::LoopPhase - the step of loop() in progress, in call order. */
export const LOOP_PHASE_NAMES: Readonly<Record<number, string>> = {
  0: 'Idle', 1: 'BlePoll', 2: 'BleAdvertise', 3: 'BlePending', 4: 'BleBulk',
  5: 'BleTelemetry', 6: 'Estimators', 7: 'SocStore', 8: 'Console', 9: 'TempSense',
  10: 'Monitor', 11: 'FlashHold', 12: 'StorePoll', 13: 'StatusLed', 14: 'OtaHealth',
  15: 'Yield',
};

/**
 * crash::BlePhase. 1-9 and 14 are the Bluedroid host task's callbacks; 11-13
 * are loopTask's three notify() sites. 10 OnStatus is reserved and never set by
 * the firmware, but keeps its slot so nothing after it moves.
 */
export const BLE_PHASE_NAMES: Readonly<Record<number, string>> = {
  0: 'None', 1: 'OnConnect', 2: 'OnDisconnect', 3: 'CommandWrite', 4: 'CmdOtaBegin',
  5: 'CmdOtaFinish', 6: 'ConfigWrite', 7: 'BulkCtrlWrite', 8: 'OtaDataWrite',
  9: 'RawStateRead', 10: 'OnStatus', 11: 'NotifyTelemetry', 12: 'NotifyStatus',
  13: 'NotifyBulk', 14: 'NotifyOta',
};

/** crash::SamplerPhase - the sampler task's step. */
export const SAMPLER_PHASE_NAMES: Readonly<Record<number, string>> = {
  0: 'Top', 1: 'Parked', 2: 'WaitDrdy', 3: 'Sample', 4: 'Accumulate',
  5: 'FinishCrank', 6: 'CrankTemp', 7: 'SaveCrank',
};

/** The esp_reset_reason_t names, as crash::resetReasonName spells them. */
const RESET_NAMES: Readonly<Record<number, string>> = {
  0: 'UNKNOWN', 1: 'POWERON', 2: 'EXT', 3: 'SW', 4: 'PANIC', 5: 'INT_WDT',
  6: 'TASK_WDT', 7: 'WDT', 8: 'DEEPSLEEP', 9: 'BROWNOUT', 10: 'SDIO',
};

const named = (t: Readonly<Record<number, string>>) => (v: number): string =>
  Object.prototype.hasOwnProperty.call(t, v) ? t[v] : `phase ${v}`;

export const loopPhaseName = named(LOOP_PHASE_NAMES);
export const blePhaseName = named(BLE_PHASE_NAMES);
export const samplerPhaseName = named(SAMPLER_PHASE_NAMES);

/** The bulk op in flight at death (byte 21), by the wire's BulkOp values. */
export function bulkOpName(op: number): string {
  if (op === 0) return 'none';
  return (BulkOp as unknown as Record<number, string>)[op] ?? `op ${op}`;
}

/** The reset reason as the firmware's console spells it; 0/null is UNKNOWN. */
export function crashResetName(code: number | null): string {
  return RESET_NAMES[code ?? 0] ?? `code ${code}`;
}

/**
 * Which watchdog-subscribed task the ISR found late, or null when there is no
 * verdict - only a TASK_WDT death runs the firmware's handler, so a PANIC or a
 * brownout has phases but no starved task.
 *
 * ⚠️ IDLE0 IS AN INFERENCE AND IS LABELLED AS ONE. The firmware sets it when
 * neither loopTask nor the sampler was late: the third watched task, the one
 * none of our code runs on, by elimination.
 */
export function starvedTask(r: Pick<LastReset, 'starvedLoop' | 'starvedSampler' | 'starvedIdle0'>): string | null {
  if (r.starvedLoop && r.starvedSampler) return 'loopTask and the sampler task';
  if (r.starvedLoop) return 'loopTask';
  if (r.starvedSampler) return 'the sampler task';
  if (r.starvedIdle0) return 'IDLE0 (neither of ours, by elimination)';
  return null;
}

/** starvedTask from byte 17 alone, for a stored row; null = no verdict. */
export function starvedFromFlags(flags: number): string | null {
  return starvedTask({
    starvedLoop: !!(flags & CrashFlag.STARVED_LOOP),
    starvedSampler: !!(flags & CrashFlag.STARVED_SAMPLER),
    starvedIdle0: !!(flags & CrashFlag.STARVED_IDLE0),
  });
}

const hex32 = (n: number) => `0x${(n >>> 0).toString(16).padStart(8, '0')}`;

export interface LastResetDescription {
  title: string;
  lines: string[];
  /** What to do for more, or null when there is nothing more to get. */
  instruction: string | null;
  /** A panic, a watchdog or a brownout: resetReason.ts's RESET_FAULT_CODES. */
  fault: boolean;
}

/**
 * The "Last reset" card's text.
 *
 * Nothing here is a qualifier or a reading: the phases are where the tasks
 * WERE, and the seconds are the board's own clock between two of its own
 * events. A report without CRUMBS_VALID says only the reason, because the
 * phases are not this death's.
 *
 * ⚠️ WHY the no-crumbs line depends on the reason: firmware CrashReport.h
 * takes crumbs only when they were armed (kLiveMagic) or written from the
 * ISR. A panic or brownout before bootReport() arms them (a start-up crash,
 * a boot loop after a power-on) and the first fault after an OTA from a
 * firmware without crumbs both arrive as a FAULT reason with CRUMBS_VALID
 * clear. Saying "not a crash" under a red PANIC title is a false diagnosis on
 * the one card that exists to diagnose crashes.
 */
export function describeLastReset(r: LastReset | null | undefined): LastResetDescription {
  if (!r) {
    return {
      title: 'This firmware does not report why it reset',
      lines: [`Firmware before ${CRASH_REPORT_FIRMWARE} sends nothing here: update to ${CRASH_REPORT_FIRMWARE} and the next reset will describe itself.`],
      instruction: null,
      fault: false,
    };
  }
  const fault = r.resetReason != null && RESET_FAULT_CODES.includes(r.resetReason);
  const lines: string[] = [];
  if (r.crumbsValid) {
    lines.push(`The board was stuck in ${loopPhaseName(r.loopPhase)} / ${blePhaseName(r.blePhase)} / ${samplerPhaseName(r.samplerPhase)} (loop / BLE / sampler).`);
    const who = starvedTask(r);
    if (who) lines.push(`The watchdog found ${who} starved.`);
    if (r.bulkOp !== 0) lines.push(`A bulk transfer in flight: ${bulkOpName(r.bulkOp)}.`);
    if (r.sinceBulkS != null) lines.push(`${r.sinceBulkS.toFixed(1)} s after the last sync request.`);
    if (r.sinceConnectS != null) lines.push(`${r.sinceConnectS.toFixed(1)} s after the last connect.`);
  } else if (fault) {
    lines.push('The board did not record what its tasks were doing before this fault: it died before its crumbs were armed (during start-up, or on the first boot after an update).');
  } else {
    lines.push('No record of what the tasks were doing: this kind of reset is not a crash, or the board had just powered on.');
  }
  if (r.excPc != null) {
    lines.push(`Core-dump PC ${hex32(r.excPc)}${r.coredumpStale ? ' (from an earlier crash)' : ''}.`);
  }
  return {
    title: crashResetName(r.resetReason),
    lines,
    // Nothing to trace after a deliberate reset with no crumbs and no core dump.
    instruction: r.crumbsValid || fault || r.excPc != null
      ? 'Run `crash` on the serial console for the full backtrace.'
      : null,
    fault,
  };
}

/** One line for the 'up' row's free-text reason and the export. */
export function lastResetSummary(r: LastReset | null | undefined): string {
  if (!r) return 'crash=not reported';
  const parts = [`crash=${crashResetName(r.resetReason)}`];
  if (r.crumbsValid) {
    parts.push(`in=${loopPhaseName(r.loopPhase)}/${blePhaseName(r.blePhase)}/${samplerPhaseName(r.samplerPhase)}`);
    const who = starvedTask(r);
    if (who) parts.push(`starved=${who}`);
  }
  return parts.join(' ');
}
