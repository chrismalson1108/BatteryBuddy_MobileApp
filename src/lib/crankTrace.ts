/**
 * Find a crank's waveform for the detail screen: phone, then cloud, then the
 * monitor - and say honestly why there is none when there is none.
 *
 * Pure of React so the order and the wording can be tested; the screen owns
 * the cancellation (a late run must not overwrite a newer one).
 */
import type { CrankEvent, WaveformPoint } from '../device/contract';
import type { WaveformAxis } from '../device/transport';

export const NEVER_STORED_NOTE =
  'This event was recorded before the app connected, so only its summary was stored.';

/**
 * ⚠️ AN INTERRUPTED DOWNLOAD IS NOT A TRACE THAT NEVER EXISTED. When the link
 * drops mid-transfer the screen re-runs with no transport, and with nothing
 * on the phone or in the cloud the only true statement is that the download
 * did not finish - the board still holds the trace (W2-062).
 */
export const INTERRUPTED_NOTE =
  'The waveform download from the monitor did not finish. It will be fetched again when the monitor reconnects.';

/**
 * After a renumbering the monitor answers a waveform request by NUMBER, with
 * whatever start now holds it - so for a crank whose number a later start has
 * taken, the monitor is not asked.
 */
export const NUMBER_REUSED_NOTE =
  'The monitor has since reused this start\'s number for a later one, so its waveform can only come from this phone or the cloud.';

export interface CrankTraceDeps {
  seq: number;
  /**
   * The seq to ask the MONITOR for (DB.traceBoardSeq): differs from `seq` for
   * a re-keyed start (src/domain/crankKey.ts); null = the monitor's number now
   * means a different start, so it is not asked. Omitted = `seq`.
   */
  boardSeq?: number | null;
  event: CrankEvent | null;
  getLocal: () => Promise<WaveformPoint[] | null>;
  fetchCloud: () => Promise<WaveformPoint[] | null>;
  saveLocal: (w: WaveformPoint[]) => Promise<void>;
  transport: { getWaveform: (seq: number, axis?: WaveformAxis) => Promise<WaveformPoint[]> } | null;
  /**
   * An earlier run for this crank started a monitor download that did not
   * return a trace - it was cut by a link drop, superseded, or failed. The
   * screen carries this across runs, because the run that finds no
   * transport is not the run whose download was interrupted.
   */
  interrupted?: boolean;
  /** Called just before the monitor is asked, so the screen can carry `interrupted`. */
  onTransportFetch?: () => void;
}

export async function resolveCrankTrace(
  d: CrankTraceDeps,
): Promise<{ wave: WaveformPoint[] | null; note: string | null }> {
  let w = await d.getLocal();

  // ⚠️ THE CLOUD BEFORE THE MONITOR, AND BEFORE GIVING UP. A second phone
  // holds every crank SUMMARY after a sync but only the 60 newest traces, so
  // the screen used to tell people a trace "was not stored" while it sat in
  // Postgres - and the only other route was standing next to the car with
  // Bluetooth on. Tried before the transport because it is faster than a BLE
  // waveform transfer and works from anywhere; the monitor remains the
  // fallback for a trace never uploaded at all.
  if (!w?.length) {
    const cloud = await d.fetchCloud();
    if (cloud?.length) {
      await d.saveLocal(cloud);
      // ⚠️ READ IT BACK THROUGH THE PHONE (W1-057). Traces pushed before the
      // axis fix carry integer-millisecond tMs; getWaveform rebuilds the axis
      // from the record's bucket_ms/pre_points on read. Returning the cloud
      // points as fetched drew - and exported - the 1 ms grid on the first
      // open of every legacy trace on a second phone.
      w = (await d.getLocal()) ?? cloud;
    }
  }

  let failure: string | null = null;
  const boardSeq = d.boardSeq === undefined ? d.seq : d.boardSeq;
  if (!w?.length && d.transport && boardSeq == null) failure = NUMBER_REUSED_NOTE;
  if (!w?.length && d.transport && boardSeq != null) {
    try {
      // The record carries its own time axis, so hand it over instead of
      // rescaling the trace afterwards. The old rescale spread the points
      // evenly across durationMs, which put the pre-trigger region at
      // positive times along with everything else.
      const e = d.event;
      d.onTransportFetch?.();
      w = await d.transport.getWaveform(boardSeq, e ? {
        bucketMs: e.bucketMs, prePoints: e.prePoints, durationMs: e.durationMs,
      } : undefined);
      if (w?.length) await d.saveLocal(w);
    } catch (err: any) {
      failure = err?.message ?? 'Could not download the waveform';
    }
  }

  if (w?.length) return { wave: w, note: null };
  // ⚠️ THE TRANSPORT'S ERROR IS THE ANSWER WHEN THERE IS ONE. This sentence
  // used to overwrite it unconditionally, so a stalled or refused download
  // told the user the trace had never existed (W2-062).
  if (failure) return { wave: null, note: failure };
  // ⚠️ AND AN EARLIER RUN'S UNFINISHED DOWNLOAD RULES OUT THE SENTENCE BELOW.
  // A link drop mid-transfer cancels that run (its error is discarded with
  // it) and re-runs this with no transport; without this line the re-run
  // told the user the trace was never captured while the board held it.
  if (d.interrupted && d.event) return { wave: null, note: INTERRUPTED_NOTE };
  return { wave: null, note: d.event ? NEVER_STORED_NOTE : null };
}
