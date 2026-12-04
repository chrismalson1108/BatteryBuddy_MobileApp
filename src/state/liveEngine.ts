/**
 * ⚠️ WHAT THE PHONE SAW OF THE ENGINE WHILE CONNECTED (B3.2 review). The charge figure's voltage tier needs
 * when the engine stopped, and the fleet's log ends at the last sync: a drive since then would leave a
 * parked reading quoted as if rested for hours. store.ts notes every telemetry frame here. Frames cover
 * [sinceS, now] while no gap between them is longer than a minute; lastEngineS is the newest frame showing
 * the engine (ENGINE_RUNNING, CHARGING, or the 13.2 V rail). socCharge.stopForReading uses it only when the
 * frames begin before the log ends. Its own module so a screen can read it without loading the store.
 */
import { CHARGING_VOLTS, TFlag } from '../device/contract';
import type { LiveEngineWatch } from '../domain/socCharge';
import { ENGINE_OFF_HELD_S, type HeldEngineStop } from '../lib/engineEvents';

/** Frames further apart than this break the watch (store.ts caps a step at the same 60 s). */
export const LIVE_FRAME_GAP_S = 60;

const watches = new Map<string, LiveEngineWatch & { lastFrameS: number; stoppedS: number | null; stopLastEngineS: number | null; heldTaken: boolean }>();

/** A new connection: the watch starts again at its first frame. */
export function resetLiveEngine(deviceId: string): void {
  watches.delete(deviceId);
}

/**
 * One telemetry frame at `nowS`, `elapsedS` after the previous one.
 *
 * E47: returns the stop this phone heard, once, at the first frame where it has held for ENGINE_OFF_HELD_S - the
 * store writes it to the event log (lib/engineEvents.ts). A stop is a frame without the engine straight after a frame
 * with it, in an unbroken watch; any frame with the engine cancels it. Otherwise null.
 */
export function noteLiveEngine(deviceId: string, nowS: number, elapsedS: number, flags: number, volts: number | null | undefined): HeldEngineStop | null {
  const prev = watches.get(deviceId);
  const engine = (flags & (TFlag.ENGINE_RUNNING | TFlag.CHARGING)) !== 0 || (volts != null && Number.isFinite(volts) && volts >= CHARGING_VOLTS);
  const continuous = prev != null && elapsedS <= LIVE_FRAME_GAP_S;
  const lastEngineS = engine ? nowS : (prev?.lastEngineS ?? null);
  // ⚠️ ONLY A STOP THIS PHONE HEARD HAPPEN: the previous frame, in this unbroken watch, had the engine. lastEngineS
  // carries across a break (socCharge reads it), so "it ran at some point before" would date a stop at the first quiet
  // frame after the break - when the engine may have been off for an hour.
  const startsStop = !engine && continuous && prev.stoppedS == null && prev.lastEngineS != null && prev.lastEngineS === prev.lastFrameS;
  const stoppedS = engine ? null : startsStop ? nowS : continuous ? prev.stoppedS : null;
  const stopLastEngineS = stoppedS == null ? null : startsStop ? prev.lastEngineS : prev?.stopLastEngineS ?? null;
  const wasTaken = stoppedS != null && !startsStop && prev?.heldTaken === true;
  const held = stoppedS != null && stopLastEngineS != null && !wasTaken && nowS - stoppedS >= ENGINE_OFF_HELD_S;
  watches.set(deviceId, {
    sinceS: continuous ? prev.sinceS : nowS, lastEngineS, lastFrameS: nowS, stoppedS, stopLastEngineS, heldTaken: wasTaken || held,
  });
  return held ? { stoppedS: stoppedS!, lastEngineS: stopLastEngineS!, heldS: nowS - stoppedS! } : null;
}

/** The live engine watch for `deviceId` (null when no frame has arrived this connection). */
export function liveEngineWatch(deviceId: string | null | undefined): LiveEngineWatch | null {
  const w = deviceId ? watches.get(deviceId) : undefined;
  return w ? { sinceS: w.sinceS, lastEngineS: w.lastEngineS } : null;
}

/**
 * E47: what this phone heard of the engine in its live frames: the newest frame with the engine running (the drive's
 * end reads it as "this phone hears the engine now", domain/driveEnd.ts), and the frame where it was heard stopping
 * after that (null while it still runs, or when this watch never heard it run). ⚠️ stoppedS is NOT a drive's end: a
 * one-frame flicker sets it. The end reads a stop only from the event log, once it has held (lib/engineEvents.ts).
 * null when no frame has arrived this connection.
 */
export function liveEngineEnd(deviceId: string | null | undefined): { lastEngineS: number | null; stoppedS: number | null; lastFrameS: number } | null {
  const w = deviceId ? watches.get(deviceId) : undefined;
  return w ? { lastEngineS: w.lastEngineS, stoppedS: w.stoppedS, lastFrameS: w.lastFrameS } : null;
}
