/**
 * What a phone heard of a board's engine, in the event log, for a drive's end (E47, domain/driveEnd.ts).
 *
 * ⚠️ A HEARD STOP IS EVIDENCE ONLY ONCE IT HAS HELD. The board's ENGINE_RUNNING flag has no debounce: car::Classifier
 * runs every pass with no hysteresis (firmware main.cpp, CarState.h), so one pass at 13.0-13.2 V, or below 13.2 V at
 * under 2 A, clears it while the engine runs. On the diary since 11-15, 13 of the 117 "the board said the engine
 * stopped" rows fell mid-drive, 1.3-10 s after a charging row, with charging back within 10 s and no crank - the same
 * spacing as the genuine stops. So the route diary's trip.ended row is NOT read as a stop. The only stop read is
 * ENGINE_OFF_HEARD_CODE, written by the store's telemetry handler (independent of route recording, so a phone without
 * location access writes it too) once this phone's live frames have shown no ENGINE_RUNNING, no CHARGING and under
 * 13.2 V continuously for ENGINE_OFF_HELD_S (state/liveEngine.ts). Its row is stamped when the stop began and is never
 * rate-limited (windowMs 0), so a flicker's row cannot swallow the real stop's (eventLog RATE_WINDOW_MS).
 *
 * ⚠️ AND ANY ENGINE HEARD RUNNING AFTER IT, WITHIN THE JOIN WINDOW, UNDOES IT. trip.started_engine (lib/tripTracker.ts)
 * is the route recorder hearing ENGINE_RUNNING. It is rate-limited (2 min) and needs location access, so a missing one
 * proves nothing; a present one means the engine ran then, and deriveTrips joins a restart within MAX_GAP_S into the
 * same drive.
 *
 * Pure (no database, no native module), so __tests__/driveEnd.test.ts checks the writer's row against the reader.
 */

export const ENGINE_OFF_HEARD_CODE = 'board.engine_off_heard';
/** lib/tripTracker.ts startTracking's row: the board's live frames said the engine was running. */
export const ENGINE_STARTED_CODE = 'trip.started_engine';
/**
 * A stop this phone heard is written once it has held this long. The longest mid-drive flicker in the log was under
 * 10 s (one row), and a load dip of 20 s was seen on 1c8f5733ce4a on 12-01; 30 s is past both.
 */
export const ENGINE_OFF_HELD_S = 30;

/** A stop this phone heard and saw hold (state/liveEngine.ts noteLiveEngine). */
export interface HeldEngineStop {
  /** The first frame without the engine, straight after one with it (epoch seconds). */
  stoppedS: number;
  /** The last frame with the engine. */
  lastEngineS: number;
  /** How long the frames had shown it stopped when this was written. */
  heldS: number;
}

/** The event-log row for a held stop (lib/eventLog.ts logEvent's input, less the device). */
export function engineOffHeardEvent(stop: HeldEngineStop) {
  return {
    category: 'board' as const,
    severity: 'info' as const,
    code: ENGINE_OFF_HEARD_CODE,
    message: `The monitor said the engine stopped, and it stayed off for ${Math.round(stop.heldS)} s`,
    detail: `stopped_s=${stop.stoppedS} last_engine_s=${stop.lastEngineS} held_s=${Math.round(stop.heldS)}`,
    atMs: stop.stoppedS * 1000,
    windowMs: 0,
  };
}

type Row = { code: string; epoch_ms: number };

/** When a phone heard the board's engine stop and stay stopped (epoch seconds), from one event row; null otherwise. */
export function heardEngineStopS(row: Row): number | null {
  return row.code === ENGINE_OFF_HEARD_CODE && Number.isFinite(row.epoch_ms) ? row.epoch_ms / 1000 : null;
}

/** When a phone heard the board's engine running (epoch seconds), from one event row; null otherwise. */
export function heardEngineRunningS(row: Row): number | null {
  return row.code === ENGINE_STARTED_CODE && Number.isFinite(row.epoch_ms) ? row.epoch_ms / 1000 : null;
}
