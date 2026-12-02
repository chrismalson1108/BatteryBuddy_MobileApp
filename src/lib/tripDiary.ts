/**
 * The route recorder's "ended" diary line (lib/tripTracker.ts noteEnded), written and read in one place (E47).
 *
 * ⚠️ ONE ROW OF THE DIARY IS EVIDENCE, AND ONLY ONE. A trip.ended row whose reason is ENGINE_STOPPED_WHY was written
 * the moment the phone's live frames from THAT board (the row's device_id) dropped ENGINE_RUNNING: the board saying
 * its engine had stopped, heard by a phone. domain/driveEnd.ts takes it as the drive's end when it falls within one
 * sample interval of the last reading - the parked-after-download case, where the phone downloaded the log, the
 * engine stopped before the board wrote its next row, and the phone left before it could fetch that row.
 * Every other reason ("the car stopped", "probation lapsed", "the 3 h backstop") is the PHONE's guess from GPS or a
 * timer, and on 2026-12-02 one of them came from another car (E45). Those are never read as an end.
 *
 * Pure (no database, no native module), so the parse is tested against the writer's own builder
 * (__tests__/driveEnd.test.ts).
 */

export const ROUTE_ENDED_CODE = 'trip.ended';
/** endDrive's reason: the board's live frames said the engine stopped. */
export const ENGINE_STOPPED_WHY = 'the board said the engine stopped';

/** The diary's message for a route that ended: "Route recording ended (<why>): <n> fixes <what>". */
export function routeEndedMessage(why: string, fixes: number, what: string): string {
  return `Route recording ended (${why}): ${fixes} fix${fixes === 1 ? '' : 'es'} ${what}`;
}

const HEARD_PREFIX = `Route recording ended (${ENGINE_STOPPED_WHY}):`;

/** When a phone heard the board say its engine stopped (epoch seconds), from one diary row; null for any other row. */
export function heardEngineStopS(row: { code: string; message: string | null; epoch_ms: number }): number | null {
  if (row.code !== ROUTE_ENDED_CODE || typeof row.message !== 'string' || !row.message.startsWith(HEARD_PREFIX)) return null;
  return Number.isFinite(row.epoch_ms) ? row.epoch_ms / 1000 : null;
}
