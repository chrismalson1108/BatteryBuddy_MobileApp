/**
 * The history list's per-row "Weak" verdict, without holding the traces.
 *
 * ⚠️ THE LIST NEEDS ONE BOOLEAN PER ROW, NOT 5,000 POINTS. It used to load and
 * parse every waveform held on the phone into a Map<seq, WaveformPoint[]> and
 * keep them all in state, re-doing it on every `fleet` change - and that store
 * is never pruned (each sync can add 12, each pull up to 60 per device), so it
 * grew without bound at about 107 KB of JSON per trace (W2-130). The verdict
 * for a given (device, seq) cannot change once its trace is on the phone, so it
 * is computed once and cached; the points are dropped as soon as isWeakCrank
 * has read them.
 *
 * isWeakCrank stays the ONLY judge. A row whose trace is not on the phone gets
 * no entry at all, which the screen renders as no badge - never a vMin
 * fallback (see weakVerdictOneDefinition.test.ts for why).
 */
import type { CrankEvent, WaveformPoint } from '../device/contract';
import { isWeakCrank } from '../domain/crankQuality';

export type VerdictCache = Map<string, boolean | null>;

export async function computeWeakVerdicts(
  deviceId: string,
  rows: CrankEvent[],
  haveSeqs: Set<number>,
  loadWave: (seq: number) => Promise<WaveformPoint[] | null>,
  cache: VerdictCache,
): Promise<Map<number, boolean | null>> {
  const out = new Map<number, boolean | null>();
  for (const row of rows) {
    if (!haveSeqs.has(row.seq)) continue;
    const key = `${deviceId}:${row.seq}`;
    if (cache.has(key)) { out.set(row.seq, cache.get(key)!); continue; }
    const wave = await loadWave(row.seq);
    const verdict = isWeakCrank(row, wave);
    // ⚠️ A TRACE THAT READ BACK EMPTY IS NOT CACHED. waveformSeqs said it was
    // there, so an empty read is a transient (a write racing the read), and
    // caching null would hide the badge for the rest of the app's life.
    if (wave && wave.length) cache.set(key, verdict);
    out.set(row.seq, verdict);
  }
  return out;
}
