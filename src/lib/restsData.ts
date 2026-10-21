/**
 * The rests for one board, read from SQLite and built (build 47,
 * domain/restReadings.ts).
 *
 * ⚠️ SEQUENTIAL, ON PURPOSE. One expo-sqlite handle serialises these anyway,
 * and build 43's transaction collision came from overlapping work on that one
 * handle; a Promise.all here buys interleaving and nothing else.
 */
import * as DB from '../db';
import { buildRests, type Rest } from '../domain/restReadings';
import { tempInvalidAtFor } from './tempHealth';

/**
 * @param sinceEpoch how far back to read the LOG (0 = every raw sample kept,
 * as the Trips tab reads). The board's and phone's readings are always read
 * in full: a rest older than the log still has its board reading.
 */
export async function loadRests(deviceId: string, sinceEpoch = 0): Promise<Rest[]> {
  const log = await DB.listSamples(deviceId, sinceEpoch);
  const board = await DB.listBoardOcv(deviceId);
  const stored = await DB.listOcv(deviceId, 0, 2000);
  const reads = await DB.listBoardOcvReads(deviceId);
  // A reading at a temperature the annotations say was not measured keeps its
  // volts and loses its percentage (plan B1.6; Best.tempValid / pctWithheld).
  const tempInvalidAt = await tempInvalidAtFor(deviceId).catch(() => undefined);
  return buildRests({ log, board, stored, reads, tempInvalidAt });
}
