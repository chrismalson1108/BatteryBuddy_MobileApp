/**
 * How a drive ended, decided from the evidence (OPEN_WORK E47).
 *
 * Chris, 2026-12-02, on the Drive screen's "The rest of this drive is not here yet" card: "I see the entire drive.
 * Fix this for all and make sure if the drive is there it's not showing this false warning", then "Can you just
 * remove the warnings period". So the Drive screen and the Drives list show NO warning card. Each drive gets one of
 * three end states, and the figures carry their own plain labels instead:
 *
 *  - 'ended': the evidence shows the engine stopped at the last reading, or within one sample interval of it. No
 *    label at all.
 *  - 'in-progress': nothing shows the drive ended and the evidence says it is still going (this phone hears the
 *    engine now, or the last reading was minutes old when this phone last checked for data). A neutral
 *    "In progress"; the totals read "so far".
 *  - 'cut-short': nothing shows the drive ended and nothing says it is still going. The duration reads "at least",
 *    the end reads "last reading", the charge reads "so far", and the reason is one tap away.
 *
 * ⚠️ THE HONESTY RULE DECIDES WHICH EVIDENCE MAY SAY 'ended' (CLAUDE.md: "A wrong number that looks right is the
 * worst thing this project can produce"). Only the BOARD may say the engine stopped:
 *  1. the log's next row after the last charging row is an engine-off row, within END_ROW_MAX_S;
 *  2. a phone heard the board say the engine had stopped (its live frames dropped ENGINE_RUNNING) within one sample
 *     interval of the last reading - the parked-after-download case: the phone downloaded the log, the engine
 *     stopped before the board wrote its next row, and the phone left before it could fetch that row;
 *  3. the board's park accumulator opened within one sample interval of the last reading (a park opens only after
 *     the engine stops, so it bounds the stop from above).
 * ⚠️ NEVER THE PHONE'S GPS, A LINK DROP, ROUTE-DIARY TEXT OTHER THAN (2), OR THE SAMPLE CADENCE. On the 30-day replay
 * (E47 investigation B) the route on screen looked finished on drives the car drove on for 16 minutes, a stationary
 * fix was a traffic light, one board's route held another car's fixes (E45), and 74 of 75 cut-short ends had a link
 * drop just after the last reading - exactly like the complete ones. Each of those would have made a partial drive
 * look complete. GPS may only ADD a reason to a cut-short end ("the car kept moving").
 *
 * ⚠️ NOR "A PHONE IS LINKED", AND NOT FOR 'in-progress' EITHER. A link's 'down' reaches the cloud only when the phone
 * that walked away next syncs, so on the replay every end-of-drive state looked linked to the other phone for up to
 * an hour. And a CLOSED park accumulator is not a running engine: the park opens only once the car is Resting or
 * ParkedActive (firmware main.cpp), so it stays closed through KeyOn after the engine stops - the parked-after-
 * download drives all had a closed read seconds after their last reading.
 *
 * Pure: no clock, no database. __tests__/driveEnd.test.ts checks each rule on synthetic fixtures.
 */
import { CHARGING_VOLTS } from '../device/contract';

/** The board logs a row every 10 s while the engine runs (firmware cadence; E47 investigation B, 141 drives). */
export const DRIVE_SAMPLE_S = 10;
/**
 * An engine-off row this soon after the last charging row ends the drive there. 128 of 141 real drives had it 10 s
 * later, 8 at 11-13 s and 2 at 21 s and 34 s (one row dropped); 60 s is the board's parked cadence. A first row
 * after a longer silence is a gap in the log: the engine may have run through it.
 */
export const END_ROW_MAX_S = 60;
/** A heard engine stop or a park opening this close to the last reading is the drive's end: one sample interval. */
export const HEARD_STOP_S = DRIVE_SAMPLE_S;
/**
 * The last reading was this fresh when this phone last checked for the board's data: the drive is still going
 * (longer than the 120 s autosync, so a live drive never flips to cut short between downloads).
 */
export const IN_PROGRESS_S = 300;
/** A check for new data older than this says nothing about now: past it a fresh-looking end is cut short. */
export const STALE_CHECK_S = 30 * 60;
/** This phone heard the engine running this recently: it is running now. */
export const LIVE_ENGINE_S = 60;
/** A monitor restart this soon after the last reading is why the log stops there. */
export const RESTART_AFTER_S = 300;
/** GPS after the last reading shows the car moving: a fix faster than this, or this far from where it was. */
export const MOVING_MPS = 3;
export const MOVING_M = 150;
/** Fixes looked at after the last reading, and the accuracy one needs to count. */
export const MOVING_LOOK_S = 15 * 60;
export const FIX_ACCURACY_M = 50;

export type DriveEndState = 'ended' | 'in-progress' | 'cut-short';
/** What showed the engine stopped. */
export type EndedBy = 'engine-off-row' | 'engine-off-heard' | 'park-opened';
/** What shows the drive is still going. */
export type InProgressBy = 'engine-heard' | 'fresh';
/** Why the end is not known; more than one can apply. */
export type CutShortBy = 'log-gap' | 'restart' | 'kept-moving' | 'not-downloaded';

export interface DriveEndEvidence {
  /** The first row of the board's log after the drive's last charging row, or null when the log ends there. */
  nextRow: { epoch_s: number; volts: number } | null;
  /** When a phone heard the board say the engine had stopped (seconds; the diary's trip.ended rows, live frames). */
  heardStopsS?: readonly number[];
  /** The board's estimator reads (park accumulator), any order. */
  parkReads?: readonly { read_at: number; park_open: number | boolean | null; park_seconds: number | null }[];
  /** The board's link events (any phone), any order: an 'up' whose uptime_ms is short dates a restart. */
  links?: readonly { epoch_s: number; event: string; uptime_ms?: number | null }[];
  /** The newest time THIS phone heard the board's engine running in its live frames, or null. */
  liveEngineS?: number | null;
  /** The phone's fixes after the drive (only a reason, never the state). */
  fixes?: readonly { epoch_s: number; lat: number; lng: number; speed_mps?: number | null; accuracy_m?: number | null }[];
  nowS: number;
  /** When this phone last checked for the board's data (a download or a cloud pull); null = unknown, read as now. */
  checkedAtS?: number | null;
}

export interface DriveEnd {
  state: DriveEndState;
  /** The drive's last charging reading (Trip.endedAt). */
  lastReadingS: number;
  endedBy: EndedBy | null;
  inProgressBy: InProgressBy | null;
  cutShortBy: CutShortBy[];
  /** The log's silence after the last reading, when it has one ('log-gap'). */
  gapS: number | null;
  /** When the monitor restarted after the last reading ('restart'). */
  restartS: number | null;
}

const truthy = (v: number | boolean | null | undefined) => v === true || v === 1;

function metres(a: { lat: number; lng: number }, b: { lat: number; lng: number }): number {
  const R = 6371000, r = Math.PI / 180;
  const dLat = (b.lat - a.lat) * r, dLng = (b.lng - a.lng) * r;
  const h = Math.sin(dLat / 2) ** 2 + Math.cos(a.lat * r) * Math.cos(b.lat * r) * Math.sin(dLng / 2) ** 2;
  return 2 * R * Math.asin(Math.min(1, Math.sqrt(h)));
}

/** Did the phone's GPS see the car moving after `lastS`? */
function keptMoving(fixes: DriveEndEvidence['fixes'], lastS: number): boolean {
  const ok = (fixes ?? []).filter((f) => Number.isFinite(f.lat) && Number.isFinite(f.lng)
    && (f.accuracy_m == null || f.accuracy_m <= FIX_ACCURACY_M));
  let anchor: (typeof ok)[number] | null = null;
  for (const f of ok) if (f.epoch_s <= lastS && f.epoch_s >= lastS - 120 && (!anchor || f.epoch_s > anchor.epoch_s)) anchor = f;
  for (const f of ok) {
    if (f.epoch_s <= lastS || f.epoch_s > lastS + MOVING_LOOK_S) continue;
    if (f.speed_mps != null && Number.isFinite(f.speed_mps) && f.speed_mps > MOVING_MPS) return true;
    if (anchor && metres(anchor, f) > MOVING_M) return true;
  }
  return false;
}

/**
 * The drive's end state, from its last charging reading (Trip.endedAt) and the evidence.
 *
 * @param trip  the drive as deriveTrips gives it; only endedAt is read
 */
export function driveEnd(trip: { endedAt: number }, ev: DriveEndEvidence): DriveEnd {
  const E = trip.endedAt;
  const base = { lastReadingS: E, endedBy: null, inProgressBy: null, cutShortBy: [] as CutShortBy[], gapS: null, restartS: null };
  const next = ev.nextRow && Number.isFinite(ev.nextRow.epoch_s) && ev.nextRow.epoch_s > E ? ev.nextRow : null;

  /* ---- 'ended': only the board may say so --------------------------------- */
  if (next && Number.isFinite(next.volts) && next.volts < CHARGING_VOLTS && next.epoch_s - E <= END_ROW_MAX_S) {
    return { ...base, state: 'ended', endedBy: 'engine-off-row' };
  }
  if ((ev.heardStopsS ?? []).some((h) => Number.isFinite(h) && h > E - HEARD_STOP_S && h <= E + HEARD_STOP_S)) {
    return { ...base, state: 'ended', endedBy: 'engine-off-heard' };
  }
  const reads = (ev.parkReads ?? []).filter((r) => Number.isFinite(r.read_at));
  if (reads.some((r) => {
    if (!truthy(r.park_open) || r.park_seconds == null || !Number.isFinite(r.park_seconds)) return false;
    const opened = r.read_at - r.park_seconds;
    return opened > E - HEARD_STOP_S && opened <= E + HEARD_STOP_S;
  })) {
    return { ...base, state: 'ended', endedBy: 'park-opened' };
  }

  /* ---- what shows the end is not known ------------------------------------ */
  const cut: CutShortBy[] = [];
  let gapS: number | null = null, restartS: number | null = null;
  // The board's log has more after this drive, so the drive is over - but its end fell in a silence.
  if (next) { cut.push('log-gap'); gapS = next.epoch_s - E; }
  for (const l of ev.links ?? []) {
    if (l.event !== 'up' || l.uptime_ms == null || !Number.isFinite(l.uptime_ms) || !Number.isFinite(l.epoch_s)) continue;
    const boot = l.epoch_s - l.uptime_ms / 1000;
    if (boot > E && boot <= E + RESTART_AFTER_S && boot <= ev.nowS) restartS = restartS == null ? boot : Math.min(restartS, boot);
  }
  if (restartS != null) cut.push('restart');
  if (keptMoving(ev.fixes, E)) cut.push('kept-moving');

  /* ---- 'in-progress': only while nothing after it says otherwise ---------- */
  if (!next && restartS == null) {
    let by: InProgressBy | null = null;
    if (ev.liveEngineS != null && Number.isFinite(ev.liveEngineS) && ev.liveEngineS >= E
        && ev.nowS - ev.liveEngineS <= LIVE_ENGINE_S) by = 'engine-heard';
    if (!by) {
      const checked = ev.checkedAtS != null && Number.isFinite(ev.checkedAtS) ? Math.min(ev.checkedAtS, ev.nowS) : ev.nowS;
      if (checked - E < IN_PROGRESS_S && ev.nowS - checked <= STALE_CHECK_S) by = 'fresh';
    }
    if (by) return { ...base, state: 'in-progress', inProgressBy: by, cutShortBy: cut, gapS, restartS };
  }

  if (!cut.length) cut.push('not-downloaded');
  return { ...base, state: 'cut-short', cutShortBy: cut, gapS, restartS };
}

/** The first log row after `endedAt` (log ascending), as driveEnd's nextRow. */
export function nextRowAfter(log: readonly { epoch_s: number; volts: number }[], endedAt: number): DriveEndEvidence['nextRow'] {
  let lo = 0, hi = log.length;
  while (lo < hi) { const m = (lo + hi) >> 1; if (log[m].epoch_s <= endedAt) lo = m + 1; else hi = m; }
  const r = log[lo];
  return r ? { epoch_s: r.epoch_s, volts: r.volts } : null;
}

/* ---- the words --------------------------------------------------------------------------------------------- */

/**
 * What a drive's figures say about its end, in the app's plain words. No "warning", no "partial": an ended drive
 * has no label at all; an open one says "so far", "at least" and "last reading", and its reason is in Details.
 */
export interface DriveEndWords {
  /** A neutral status for the summary: "In progress", or null. */
  status: 'In progress' | null;
  /** The Duration figure's prefix ("at least") and hint ("so far"). */
  durationPrefix: 'at least' | undefined;
  durationHint: 'so far' | undefined;
  /** The list's duration: "13 min", "13 min so far", "at least 13 min". */
  duration: (text: string) => string;
  /** Appended to a charge figure's label and the battery words: '' or ' so far'. */
  soFar: '' | ' so far';
  /** The end's name: "Engine off" when the board showed it, else "Last reading". */
  endName: 'Engine off' | 'Last reading';
  /** The map's end pin. */
  pinLabel: (clock: string) => string;
  /** The end, in a line: "Last reading 2:19 PM", "In progress · last reading 2:19 PM", "Engine off 2:19 PM". */
  endLine: (when: string) => string;
  /** The reason, one tap away (Details > the end's row); null for an ended drive. */
  explain: (clock: (epochS: number) => string) => string | null;
}

function minutesText(s: number): string {
  const m = Math.round(s / 60);
  return m < 90 ? `${m} min` : `${Math.floor(m / 60)} h ${m % 60} min`;
}

export function driveEndWords(end: DriveEnd): DriveEndWords {
  const open = end.state !== 'ended';
  return {
    status: end.state === 'in-progress' ? 'In progress' : null,
    durationPrefix: end.state === 'cut-short' ? 'at least' : undefined,
    durationHint: end.state === 'in-progress' ? 'so far' : undefined,
    duration: (text) => (end.state === 'cut-short' ? `at least ${text}` : end.state === 'in-progress' ? `${text} so far` : text),
    soFar: open ? ' so far' : '',
    endName: open ? 'Last reading' : 'Engine off',
    pinLabel: (clock) => `${open ? 'Last reading' : 'Parked'} · ${clock}`,
    endLine: (when) => (end.state === 'in-progress' ? `In progress · last reading ${when}`
      : open ? `Last reading ${when}` : `Engine off ${when}`),
    explain: (clock) => {
      if (!open) return null;
      const at = clock(end.lastReadingS);
      if (end.state === 'in-progress') {
        const how = end.inProgressBy === 'engine-heard' ? 'This phone hears the engine running'
          : 'The newest reading was only minutes old when this phone last checked';
        return `This drive is still going. ${how}, so the rest arrives with the next download. The latest reading here is at ${at}; the duration and the charge figures are so far.`;
      }
      const why: string[] = [];
      if (end.cutShortBy.includes('restart') && end.restartS != null) why.push(`The monitor restarted at ${clock(end.restartS)}, so it did not record the end of this drive.`);
      if (end.cutShortBy.includes('log-gap') && end.gapS != null) why.push(`The monitor's log has a ${minutesText(end.gapS)} gap after this reading, so the end of this drive was not recorded.`);
      if (end.cutShortBy.includes('kept-moving')) why.push('The phone\'s location shows the car still moving after it.');
      const stillMissing = !end.cutShortBy.includes('log-gap') && !end.cutShortBy.includes('restart');
      return [
        `The monitor's readings here stop at ${at} with the engine still running, and nothing shows the drive ended there.`,
        ...why,
        ...(stillMissing ? ['The rest appears once a phone next connects to the monitor and downloads it.'] : []),
        'Until then the drive lasted at least the time shown, and the charge figures are so far.',
      ].join(' ');
    },
  };
}
