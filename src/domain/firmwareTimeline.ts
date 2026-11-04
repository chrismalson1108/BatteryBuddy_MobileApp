/**
 * Which firmware was running when, and the crank capture revision that
 * follows from it (plan B3.3, SOH-4 / TEM-8; plan 4.3; amendment C17; D22).
 *
 * WHY. The crank capture changed twice before any record carried its own
 * revision: 0.29.0 moved R by +2.9 to +5 % (rev 2), 0.31.0 made the board's
 * r_int subtract the pre-crank current (rev 3). A health median or a wear
 * slope that pools across one of those steps reads the step as wear. From
 * 0.34.0 the board stamps CAPTURE_REV in crank flags bits 8-11 (rev 4); every
 * older record takes its revision from the firmware timeline here. Rev 5
 * (0.40.0 source, first shipped as 0.43.0) runs the ADC at OSR 512, 128 us
 * instead of 256 us, which moves the crank scalars (v_min, i_at_vmin, i_peak,
 * t_*). It is stamped in the record, so revForVersion does not derive it.
 *
 * ⚠️ AN AMBIGUITY WINDOW GIVES null, NEVER A GUESS. Between the last time the
 * phone saw version A and the first time it saw version B the board could be
 * running either (or something in between: the 0.23 -> 0.25 USB flash was
 * never logged). A record there gets null and is never pooled with a known
 * revision (APP_R_SEGMENT). A timeline label that itself names two versions
 * ('0.28.0/0.29.x', '0.23.0->0.25.0 (USB flash window)') is such a window.
 *
 * ⚠️ THE CLOCKS. Crank epochs are the board's clock; app events and reads are
 * the phone's. They differ by the board's clock error (733a: 261 s for a few
 * hours after the 10-18 watchdog reboot, CLOCK_SHIFTED), which is far inside
 * every ambiguity window an OTA leaves, so no correction is applied.
 */
import { captureRevFromFlags } from '../device/codec';

/** Where a crank's capture revision came from (crank_events.capture_rev_source). */
export type CaptureRevSource = 'record' | 'timeline';

/** One stretch of the timeline. */
export interface FirmwareSpan {
  /** The version string as observed, or an analysis label (possibly naming two versions). */
  version: string;
  /** First moment the version is known to be running; null = since before any evidence. */
  fromS: number | null;
  /** Last moment it is known to be running; null = still running at the newest evidence. */
  toS: number | null;
  /** The end of the previous span: the moments in (ambiguousBeforeS, fromS) are unplaced. null = no gap. */
  ambiguousBeforeS: number | null;
  source: 'analysis' | 'observed';
}

/**
 * Plan 4.3 with C17: the app-resistance segment of a capture revision. Rev 1
 * is segment A; revs 2 and 3 are segment B (the app's own dV/|I| did not move
 * at 0.31: +0.07 % CDR median, B2.2); rev 4 is its OWN segment C; rev 5 is its
 * OWN segment D (OPEN_WORK.md E10).
 *
 * ⚠️ REV 4 JOINS B ONLY BY A LATER CODE CHANGE THAT CITES A PASSING CHECK
 * (C17): the median R25 of the first 10 rested starts on 0.34 inside the rev-3
 * rank interval. Pooling it before that check would feed unverified data into
 * the headline and the wear trend.
 *
 * ⚠️ REV 5 JOINS C THE SAME WAY (E10): only by a later code change that cites a
 * passing check, the median R25 of the first 10 rested starts on 0.43.0 inside
 * segment C's rank interval. Rev 5 changed the ADC's sampling rate, a different
 * kind of step from rev 4's, and nothing has measured what it does to R.
 * Ratchet-pinned (soh.appRSegmentExact, the whole table; soh.appRSegmentMappings).
 *
 * Its own segment stops rev 5 pooling across the step. It does not stop a rev 5
 * offset reading as wear against a reference from before the step, so segment D
 * is also capped (UNCHECKED_APP_SEGMENTS).
 */
export const APP_R_SEGMENT: Readonly<Record<number, 'A' | 'B' | 'C' | 'D'>> = Object.freeze({ 1: 'A', 2: 'B', 3: 'B', 4: 'C', 5: 'D' });
/** The board's r_int: every revision is its own segment (rev 3 subtracts the pre-crank current). */
export const BOARD_R_SEGMENT: Readonly<Record<number, string>> = Object.freeze({ 1: 'r1', 2: 'r2', 3: 'r3', 4: 'r4', 5: 'r5' });

/**
 * ⚠️ SEGMENTS WHOSE CAPTURE NOTHING HAS CHECKED (OPEN_WORK.md E10). A health or
 * end-of-life figure from one is capped outside-validated-domain, Rough at best.
 * PR #45's bench checks were skipped, so nothing sizes the OSR 512 step and no
 * term can stand in for it. D leaves this list only by the same later code change
 * that cites the passing check. Ratchet-pinned (soh.uncheckedSegmentCaps).
 */
export const UNCHECKED_APP_SEGMENTS: readonly string[] = Object.freeze(['D']);

/** Whether a figure from this capture segment (crankSegmentKey) carries the cap above. */
export function isUncheckedSegment(segment: string | null | undefined): boolean {
  return segment != null && UNCHECKED_APP_SEGMENTS.includes(segment);
}

/** The app-R segment of a revision; null for an unknown revision or an ambiguity window (never pooled). */
export function appSegment(rev: number | null | undefined): 'A' | 'B' | 'C' | 'D' | null {
  return rev == null ? null : APP_R_SEGMENT[rev] ?? null;
}

/** "0.31.2" -> [0, 31, 2]; anything else null. */
function semver(s: string): [number, number, number] | null {
  const m = /^\s*(\d+)\.(\d+)\.(\d+)/.exec(s);
  return m ? [Number(m[1]), Number(m[2]), Number(m[3])] : null;
}

/**
 * The capture revision a version string implies (plan 4.3), or null.
 *   < 0.29.0 -> 1; 0.29.0-0.30.x -> 2; 0.31.0-0.33.x -> 3.
 *   '<=0.22.0 ...' -> 1 (every version at or below it is rev 1).
 *   A label naming two versions ('/', '->'), a USB-flash window, a version
 *   from 0.34.0 on (that board stamps every record, so an unstamped record in
 *   its span is not placed), a 1.x, or text that is not a version -> null.
 */
export function revForVersion(version: string | null | undefined): number | null {
  if (version == null) return null;
  const v = version.trim();
  if (v.includes('/') || v.includes('->') || /flash/i.test(v)) return null;
  const atMost = v.startsWith('<=');
  const sv = semver(atMost ? v.slice(2) : v);
  if (!sv) return null;
  const [maj, min] = sv;
  if (maj !== 0) return null;
  if (min < 29) return 1;
  if (atMost) return null; // "at most 0.30" spans revs 1 and 2
  if (min <= 30) return 2;
  if (min <= 33) return 3;
  return null;
}

/**
 * The analysis timeline for the two boards on record (dataset app_events.json
 * firmware_timeline, built 2026-10-20 from link_events boots, app_events and
 * OPEN_WORK; source 'analysis'). Before 10-02 no app event carried a firmware
 * version, so without these the phone could not place 733a #1-13 at all.
 * Trusted up to KNOWN_FIRMWARE_ASOF_S; observations decide after it.
 */
export const KNOWN_FIRMWARE_ASOF_S = 1792523069; // 2026-10-20T19:04:29Z, the dataset pull
const span = (version: string, fromS: number | null, toS: number | null): FirmwareSpan =>
  ({ version, fromS, toS, ambiguousBeforeS: null, source: 'analysis' });
export const KNOWN_FIRMWARE_SPANS: Readonly<Record<string, readonly FirmwareSpan[]>> = Object.freeze({
  '441d644f733a': Object.freeze([
    span('0.23.0', null, 1790733197),
    span('0.23.0->0.25.0 (USB flash window)', 1790733197, 1790733758),
    span('0.25.0', 1790733758, 1790895774),
    span('0.28.0/0.29.x', 1790895774, 1790912750),
    span('0.30.0', 1790912750, 1790915933),
    span('0.30.1', 1790915933, 1791218187),
    span('0.30.2', 1791218187, 1791749521),
    span('0.31.2', 1791749521, null),
  ]),
  '441d644f7402': Object.freeze([
    span('<=0.22.0 (0.14.0-0.22.0 era; not recorded per rest)', null, 1790886769),
    span('0.29.1 (bench, no battery)', 1790886769, 1790915786),
    span('0.30.1 (bench, no battery)', 1790915786, null),
  ]),
});

/** A version seen on the phone at a moment. */
export interface FirmwareObservation { atS: number; version: string }
/** A read carrying devices.firmware at write time (estimator_state, device_calibration). */
export interface FirmwareRead { read_at: number; firmware?: string | null }
/** An app_events row (the firmware the board reported when the event was logged). */
export interface FirmwareAppEvent { epoch_ms: number; device_id: string | null; firmware: string | null; code?: string }

/** Every (time, version) the phone recorded for this device, oldest first. */
export function firmwareObservations(
  deviceId: string,
  reads: readonly FirmwareRead[] = [],
  appEvents: readonly FirmwareAppEvent[] = [],
  otaOutcomes: readonly FirmwareAppEvent[] = [],
): FirmwareObservation[] {
  const out: FirmwareObservation[] = [];
  for (const r of reads) {
    if (r.firmware && Number.isFinite(r.read_at)) out.push({ atS: r.read_at, version: r.firmware.trim() });
  }
  for (const e of [...appEvents, ...otaOutcomes]) {
    if (e.device_id !== deviceId || !e.firmware || !Number.isFinite(e.epoch_ms)) continue;
    out.push({ atS: Math.floor(e.epoch_ms / 1000), version: e.firmware.trim() });
  }
  return out.sort((a, b) => a.atS - b.atS);
}

/**
 * The firmware timeline: the analysis spans (up to KNOWN_FIRMWARE_ASOF_S),
 * then runs of identical observed versions, each from its first observation
 * to its last, with the gap before it marked ambiguous. The newest span is
 * closed at its last observation: a record after the newest evidence is not
 * placed (it could follow an unlogged flash).
 *
 * `reads` are estimator_state / device_calibration rows with their firmware
 * column; `appEvents` and `otaOutcomes` are app_events rows (an OTA outcome
 * row carries the version that came up).
 */
export function firmwareTimeline(
  deviceId: string,
  reads: readonly FirmwareRead[] = [],
  appEvents: readonly FirmwareAppEvent[] = [],
  otaOutcomes: readonly FirmwareAppEvent[] = [],
): FirmwareSpan[] {
  const known = (KNOWN_FIRMWARE_SPANS[deviceId] ?? []).map((s) => ({ ...s }));
  const asOf = known.length ? KNOWN_FIRMWARE_ASOF_S : -Infinity;
  const obs = firmwareObservations(deviceId, reads, appEvents, otaOutcomes).filter((o) => o.atS > asOf);
  const out: FirmwareSpan[] = known;
  const last = out.length ? out[out.length - 1] : null;
  // The analysis span still open at the pull is known to the pull.
  if (last && last.toS == null) last.toS = asOf;
  for (const o of obs) {
    const tail = out.length ? out[out.length - 1] : null;
    if (tail && tail.version === o.version && (tail.toS == null || o.atS >= tail.toS)) {
      tail.toS = o.atS;
      continue;
    }
    out.push({ version: o.version, fromS: o.atS, toS: o.atS, ambiguousBeforeS: tail ? tail.toS : null, source: 'observed' });
  }
  return out;
}

/**
 * A crank's capture revision (plan 4.3): the record's own CAPTURE_REV bits
 * first (source 'record'); else the version in force at its epoch on the
 * timeline (source 'timeline'); else null - no epoch, an ambiguity window
 * between spans, or a span whose label cannot be mapped.
 */
export function captureRevFor(
  crank: { flags: number; epochS: number | null },
  timeline: readonly FirmwareSpan[],
): { rev: number | null; source: CaptureRevSource | null } {
  const stamped = captureRevFromFlags(crank.flags);
  if (stamped != null) return { rev: stamped, source: 'record' };
  const t = crank.epochS;
  if (t == null || !Number.isFinite(t) || t <= 0) return { rev: null, source: null };
  const s = timeline.find((x) => (x.fromS == null || x.fromS <= t) && (x.toS == null || t <= x.toS));
  if (!s) return { rev: null, source: null };
  const rev = revForVersion(s.version);
  return rev == null ? { rev: null, source: null } : { rev, source: 'timeline' };
}
