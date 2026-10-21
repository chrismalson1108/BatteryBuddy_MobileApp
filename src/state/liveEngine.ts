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

/** Frames further apart than this break the watch (store.ts caps a step at the same 60 s). */
export const LIVE_FRAME_GAP_S = 60;

const watches = new Map<string, LiveEngineWatch & { lastFrameS: number }>();

/** A new connection: the watch starts again at its first frame. */
export function resetLiveEngine(deviceId: string): void {
  watches.delete(deviceId);
}

/** One telemetry frame at `nowS`, `elapsedS` after the previous one. */
export function noteLiveEngine(deviceId: string, nowS: number, elapsedS: number, flags: number, volts: number | null | undefined): void {
  const prev = watches.get(deviceId);
  const engine = (flags & (TFlag.ENGINE_RUNNING | TFlag.CHARGING)) !== 0 || (volts != null && Number.isFinite(volts) && volts >= CHARGING_VOLTS);
  const continuous = prev != null && elapsedS <= LIVE_FRAME_GAP_S;
  watches.set(deviceId, {
    sinceS: continuous ? prev.sinceS : nowS,
    lastEngineS: engine ? nowS : (prev?.lastEngineS ?? null),
    lastFrameS: nowS,
  });
}

/** The live engine watch for `deviceId` (null when no frame has arrived this connection). */
export function liveEngineWatch(deviceId: string | null | undefined): LiveEngineWatch | null {
  const w = deviceId ? watches.get(deviceId) : undefined;
  return w ? { sinceS: w.sinceS, lastEngineS: w.lastEngineS } : null;
}
