/**
 * The live block's 60-second voltage trace (E46 spec A.8.2 "Live block"): a buffer by ARRIVAL time, no back-fill.
 *
 * ⚠️ BY THE PHONE'S RECEIPT STAMP (Telemetry.receivedAt), NOT BY A CLOCK READ. The stream rate is settable
 * (MIN_STREAM_RATE_MS), so "the last 60 s" is kept by time, capped at 600 frames, and a gap of more than 2 s between two
 * frames breaks the line: a line drawn across seconds nobody received reads as data.
 */
export const LIVE_TRACE_WINDOW_MS = 60_000;
export const LIVE_TRACE_MAX_FRAMES = 600;
export const LIVE_TRACE_GAP_MS = 2_000;
/** "last 60 s" only once the buffer spans this much; until then it says how much it holds. */
export const LIVE_TRACE_FULL_MS = 55_000;

export interface TraceFrame { t: number; v: number | null }

/** The buffer with `f` added: frames within the window of the newest, at most LIVE_TRACE_MAX_FRAMES. A frame no newer
 *  than the last is the same frame (a re-render), and returns the buffer unchanged. */
export function appendFrame(buf: readonly TraceFrame[], f: TraceFrame): readonly TraceFrame[] {
  if (!Number.isFinite(f.t)) return buf;
  const last = buf[buf.length - 1];
  if (last && f.t <= last.t) return buf;
  const from = f.t - LIVE_TRACE_WINDOW_MS;
  const kept = buf.filter((x) => x.t >= from);
  kept.push({ t: f.t, v: f.v != null && Number.isFinite(f.v) ? f.v : null });
  return kept.length > LIVE_TRACE_MAX_FRAMES ? kept.slice(kept.length - LIVE_TRACE_MAX_FRAMES) : kept;
}

/** The runs to draw: split at a missing voltage or a gap over LIVE_TRACE_GAP_MS. */
export function traceSegments(buf: readonly TraceFrame[]): { t: number; v: number }[][] {
  const out: { t: number; v: number }[][] = [];
  let cur: { t: number; v: number }[] = [];
  let prevT: number | null = null;
  for (const f of buf) {
    const broken = f.v == null || (prevT != null && f.t - prevT > LIVE_TRACE_GAP_MS);
    if (broken && cur.length) { out.push(cur); cur = []; }
    if (f.v != null) cur.push({ t: f.t, v: f.v });
    prevT = f.t;
  }
  if (cur.length) out.push(cur);
  return out;
}

/** "last 60 s" when the buffer spans at least 55 s, otherwise "last {n} s". */
export function traceLabel(buf: readonly TraceFrame[]): string {
  if (buf.length < 2) return 'last 0 s';
  const spanMs = buf[buf.length - 1].t - buf[0].t;
  return spanMs >= LIVE_TRACE_FULL_MS ? 'last 60 s' : `last ${Math.max(0, Math.round(spanMs / 1000))} s`;
}
