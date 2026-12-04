/**
 * How a drive ended, decided from the evidence (OPEN_WORK E47).
 *
 * Chris, 2026-12-02, on the Drive screen's "The rest of this drive is not here yet" card: "I see the entire drive.
 * Fix this for all and make sure if the drive is there it's not showing this false warning", then "Can you just
 * remove the warnings period". So the Drive screen and the Drives list show NO warning card. Each drive gets one of
 * three end states, and the figures carry their own plain labels instead:
 *
 *  - 'ended': the evidence shows the engine stopped at the last reading, or within one sample interval of it. No
 *    label - unless the log does not yet reach five minutes past it (`provisional`): a restart inside that window is
 *    the same drive (deriveTrips MAX_GAP_S), so the totals read "so far" until the log rules it out.
 *  - 'in-progress': nothing shows the drive ended and the evidence says it is still going (this phone hears the
 *    engine now, or the last reading was minutes old when this phone last checked for data). A neutral
 *    "In progress"; the totals read "so far".
 *  - 'cut-short': nothing shows the drive ended and nothing says it is still going. The duration reads "at least",
 *    the end reads "last reading", the totals read "so far", and the reason is one tap away.
 *
 * ⚠️ THE HONESTY RULE DECIDES WHICH EVIDENCE MAY SAY 'ended' (CLAUDE.md: "A wrong number that looks right is the
 * worst thing this project can produce"). Only the BOARD may say the engine stopped, and only a stop that HELD:
 *  1. the log's next TWO rows after the last charging row are engine-off rows, each within END_ROW_MAX_S of the one
 *     before (one row under 13.2 V is a load transient as often as a stop: 1c8f5733cfae 11-21 22:58:23 read 13.178 V
 *     with the alternator back 10 s later);
 *  2. a phone heard the board's frames show the engine off and saw it stay off for 30 s (lib/engineEvents.ts), within
 *     one sample interval of the last reading - the parked-after-download case: the phone downloaded the log, the
 *     engine stopped before the board wrote its next row, and the phone left before it could fetch that row;
 *  3. the board's park accumulator opened within one sample interval of the last reading and had stayed open
 *     PARK_HELD_S by its read (a park opens on any Resting pass, so a fresh one can be a dip).
 * And none of them while an engine heard running after the last reading, inside the join window and past what the log
 * holds, says the drive went on - this phone's live frames, or another phone's trip.started_engine row.
 * ⚠️ NEVER THE PHONE'S GPS, A LINK DROP, THE ROUTE DIARY'S "ENDED" ROWS, A ONE-FRAME FLAG DROP, OR THE SAMPLE CADENCE.
 * The board's ENGINE_RUNNING has no debounce, and 13 of 117 diary "engine stopped" rows fell mid-drive (1c8f5733cfae
 * 11-16 19:37:53: the car drove on 38 min). On the 30-day replay (E47 investigation B) the route on screen looked
 * finished on drives the car drove on for 16 minutes, a stationary fix was a traffic light, one board's route held
 * another car's fixes (E45), and 74 of 75 cut-short ends had a link drop just after the last reading - exactly like
 * the complete ones. GPS may only ADD a reason to a cut-short end ("the car kept moving").
 *
 * ⚠️ NOR "A PHONE IS LINKED", AND NOT FOR 'in-progress' EITHER. A link's 'down' reaches the cloud only when the phone
 * that walked away next syncs, so on the replay every end-of-drive state looked linked to the other phone for up to
 * an hour. And a CLOSED park accumulator is not a running engine: the park opens only once the car is Resting or
 * ParkedActive (firmware main.cpp), so it stays closed through KeyOn after the engine stops.
 *
 * Pure: no clock, no database. __tests__/driveEnd.test.ts checks each rule on synthetic fixtures.
 */
import { CHARGING_VOLTS } from '../device/contract';
import { MAX_GAP_S } from './trips';

/** The board logs a row every 10 s while the engine runs (firmware cadence; E47 investigation B, 141 drives). */
export const DRIVE_SAMPLE_S = 10;
/**
 * An engine-off row this soon after the row before it. 128 of 141 real drives had the first 10 s after the last
 * charging row, 8 at 11-13 s and 2 at 21 s and 34 s (one row dropped); 60 s is the board's parked cadence. A longer
 * silence is a gap in the log: the engine may have run through it.
 */
export const END_ROW_MAX_S = 60;
/** A held engine stop or a park opening this close to the last reading is the drive's end: one sample interval. */
export const HEARD_STOP_S = DRIVE_SAMPLE_S;
/** A park read counts only once the park has stayed open this long: it opens on any single Resting pass. */
export const PARK_HELD_S = 30;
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
export type CutShortBy = 'log-gap' | 'restart' | 'engine-ran-on' | 'kept-moving' | 'not-downloaded';

type LogRow = { epoch_s: number; volts: number };

/** What the board's log holds after a drive's last charging reading (rowsAfter). */
export interface RowsAfter {
  /** The first two rows after it, oldest first; fewer when the log ends sooner. */
  nextRows: readonly LogRow[];
  /** The log's newest row (epoch s), or null for an empty log. */
  logEndS: number | null;
}

export interface DriveEndEvidence extends RowsAfter {
  /** When a phone heard the board's engine stop and stay stopped (lib/engineEvents.ts board.engine_off_heard). */
  heardStopsS?: readonly number[];
  /** When a phone heard the board's engine running (trip.started_engine rows), any order. */
  enginesHeardS?: readonly number[];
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
  /**
   * 'ended', but the log does not reach MAX_GAP_S past the last reading: a restart inside that window would be the
   * same drive (deriveTrips), and only the board's log can rule it out. The totals read "so far"; no pill, no card.
   */
  provisional: boolean;
  inProgressBy: InProgressBy | null;
  cutShortBy: CutShortBy[];
  /** The log's silence after the last reading, when it has one ('log-gap'). */
  gapS: number | null;
  /** When the monitor restarted after the last reading ('restart'). */
  restartS: number | null;
  /** When a phone heard the engine running after the last reading ('engine-ran-on'). */
  ranOnS: number | null;
}

const truthy = (v: number | boolean | null | undefined) => v === true || v === 1;
const finite = (v: number | null | undefined): v is number => v != null && Number.isFinite(v);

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
  const base = {
    lastReadingS: E, endedBy: null, provisional: false, inProgressBy: null, cutShortBy: [] as CutShortBy[],
    gapS: null, restartS: null, ranOnS: null,
  };
  const live = finite(ev.liveEngineS) ? ev.liveEngineS : null;

  /* ---- this phone hears the engine now, inside the join window: the same drive goes on ------------------------ */
  // First: an engine running now within MAX_GAP_S of the last reading is a drive deriveTrips will extend, whatever
  // the rows or a heard stop say about a moment before it.
  if (live != null && live >= E && live - E <= MAX_GAP_S && ev.nowS - live <= LIVE_ENGINE_S) {
    return { ...base, state: 'in-progress', inProgressBy: 'engine-heard' };
  }

  const rows = (ev.nextRows ?? []).filter((r) => finite(r.epoch_s) && r.epoch_s > E).slice(0, 2);
  const [r1, r2] = rows;
  const logEndS = finite(ev.logEndS) ? Math.max(ev.logEndS, E) : rows.length ? rows[rows.length - 1].epoch_s : E;
  // An engine a phone heard running after the last reading, inside the join window and past what the log holds.
  let ranOnS: number | null = null;
  for (const t of [...(ev.enginesHeardS ?? []), ...(live != null ? [live] : [])]) {
    if (finite(t) && t > E && t - E <= MAX_GAP_S && t > logEndS && (ranOnS == null || t < ranOnS)) ranOnS = t;
  }

  /* ---- 'ended': only the board may say so, and only a stop that held ------------------------------------------ */
  if (ranOnS == null) {
    const provisional = logEndS < E + MAX_GAP_S;
    const off = (r: LogRow | undefined, after: number) => r != null && finite(r.volts) && r.volts < CHARGING_VOLTS && r.epoch_s - after <= END_ROW_MAX_S;
    if (r1 && off(r1, E) && off(r2, r1.epoch_s)) return { ...base, state: 'ended', endedBy: 'engine-off-row', provisional };
    if ((ev.heardStopsS ?? []).some((h) => finite(h) && h > E - HEARD_STOP_S && h <= E + HEARD_STOP_S)) {
      return { ...base, state: 'ended', endedBy: 'engine-off-heard', provisional };
    }
    if ((ev.parkReads ?? []).some((r) => {
      if (!finite(r.read_at) || !truthy(r.park_open) || !finite(r.park_seconds) || r.park_seconds < PARK_HELD_S) return false;
      const opened = r.read_at - r.park_seconds;
      return opened > E - HEARD_STOP_S && opened <= E + HEARD_STOP_S;
    })) {
      return { ...base, state: 'ended', endedBy: 'park-opened', provisional };
    }
  }

  /* ---- what shows the end is not known ------------------------------------------------------------------------ */
  const cut: CutShortBy[] = [];
  let gapS: number | null = null, restartS: number | null = null;
  // The board's log has more after this drive, past a silence - so the drive is over, but its end fell in that silence.
  // (One engine-off row and then nothing is not a gap: the log ends there.)
  if (r1 && r1.epoch_s - E > END_ROW_MAX_S) gapS = r1.epoch_s - E;
  else if (r1 && r2 && r2.epoch_s - r1.epoch_s > END_ROW_MAX_S) gapS = r2.epoch_s - E;
  if (gapS != null) cut.push('log-gap');
  for (const l of ev.links ?? []) {
    if (l.event !== 'up' || !finite(l.uptime_ms) || !finite(l.epoch_s)) continue;
    const boot = l.epoch_s - l.uptime_ms / 1000;
    if (boot > E && boot <= E + RESTART_AFTER_S && boot <= ev.nowS) restartS = restartS == null ? boot : Math.min(restartS, boot);
  }
  if (restartS != null) cut.push('restart');
  if (ranOnS != null) cut.push('engine-ran-on');
  if (keptMoving(ev.fixes, E)) cut.push('kept-moving');

  /* ---- 'in-progress': only while the log ends at the drive and nothing after it says otherwise ---------------- */
  if (gapS == null && restartS == null) {
    const checked = finite(ev.checkedAtS) ? Math.min(ev.checkedAtS, ev.nowS) : ev.nowS;
    if (checked - E < IN_PROGRESS_S && ev.nowS - checked <= STALE_CHECK_S) {
      return { ...base, state: 'in-progress', inProgressBy: 'fresh', cutShortBy: cut, ranOnS };
    }
  }

  if (!cut.length) cut.push('not-downloaded');
  return { ...base, state: 'cut-short', cutShortBy: cut, gapS, restartS, ranOnS };
}

/** What the log (ascending by epoch_s) holds after `endedAt`, as driveEnd's nextRows and logEndS. */
export function rowsAfter(log: readonly LogRow[], endedAt: number): RowsAfter {
  let lo = 0, hi = log.length;
  while (lo < hi) { const m = (lo + hi) >> 1; if (log[m].epoch_s <= endedAt) lo = m + 1; else hi = m; }
  const nextRows = log.slice(lo, lo + 2).map((r) => ({ epoch_s: r.epoch_s, volts: r.volts }));
  const last = log.length ? log[log.length - 1].epoch_s : null;
  return { nextRows, logEndS: last != null && Number.isFinite(last) ? last : null };
}

/** Two ends that say the same thing, so a screen can keep the object it has (React.memo on the Drives list's cards). */
export function sameDriveEnd(a: DriveEnd | undefined, b: DriveEnd): boolean {
  return a != null && a.state === b.state && a.lastReadingS === b.lastReadingS && a.endedBy === b.endedBy
    && a.provisional === b.provisional && a.inProgressBy === b.inProgressBy && a.gapS === b.gapS
    && a.restartS === b.restartS && a.ranOnS === b.ranOnS
    && a.cutShortBy.length === b.cutShortBy.length && a.cutShortBy.every((c, i) => c === b.cutShortBy[i]);
}

/* ---- the words --------------------------------------------------------------------------------------------- */

/**
 * What a drive's figures say about its end, in the app's plain words. No "warning", no "partial": an ended drive
 * has no label at all; an open one says "so far", "at least" and "last reading", and its reason is in Details. A
 * provisional end keeps "Engine off" and its totals read "so far".
 */
export interface DriveEndWords {
  /** A neutral status for the summary: "In progress", or null. */
  status: 'In progress' | null;
  /** The Duration figure's prefix ("at least") and hint ("so far"). */
  durationPrefix: 'at least' | undefined;
  durationHint: 'so far' | undefined;
  /** The list's duration: "13 min", "13 min so far", "at least 13 min". */
  duration: (text: string) => string;
  /**
   * Appended to every total that the rest of the drive would add to - the charge figures, the battery words, the
   * distance and the starts: '' or ' so far'.
   */
  soFar: '' | ' so far';
  /** The end's name: "Engine off" when the board showed it, else "Last reading". */
  endName: 'Engine off' | 'Last reading';
  /** The map's end pin. */
  pinLabel: (clock: string) => string;
  /** The end, in a line: "Last reading 2:19 PM", "In progress · last reading 2:19 PM", "Engine off 2:19 PM". */
  endLine: (when: string) => string;
  /** The reason, one tap away (Details > the end's row); null for an ended drive that is not provisional. */
  explain: (clock: (epochS: number) => string) => string | null;
}

function minutesText(s: number): string {
  const m = Math.round(s / 60);
  return m < 90 ? `${m} min` : `${Math.floor(m / 60)} h ${m % 60} min`;
}

export function driveEndWords(end: DriveEnd): DriveEndWords {
  const open = end.state !== 'ended';
  const partial = open || end.provisional;
  return {
    status: end.state === 'in-progress' ? 'In progress' : null,
    durationPrefix: end.state === 'cut-short' ? 'at least' : undefined,
    durationHint: end.state === 'cut-short' ? undefined : partial ? 'so far' : undefined,
    duration: (text) => (end.state === 'cut-short' ? `at least ${text}` : partial ? `${text} so far` : text),
    soFar: partial ? ' so far' : '',
    endName: open ? 'Last reading' : 'Engine off',
    pinLabel: (clock) => `${open ? 'Last reading' : 'Parked'} · ${clock}`,
    endLine: (when) => (end.state === 'in-progress' ? `In progress · last reading ${when}`
      : open ? `Last reading ${when}` : `Engine off ${when}`),
    explain: (clock) => {
      const at = clock(end.lastReadingS);
      if (!open) {
        if (!end.provisional) return null;
        return `The monitor showed the engine off at ${at}. A restart within five minutes would be the same drive, and the monitor's log does not reach that far yet, so the duration and the totals are so far.`;
      }
      if (end.state === 'in-progress') {
        const how = end.inProgressBy === 'engine-heard' ? 'This phone hears the engine running'
          : 'The newest reading was only minutes old when this phone last checked';
        return `This drive is still going. ${how}, so the rest arrives with the next download. The latest reading here is at ${at}; the duration and the totals are so far.`;
      }
      const why: string[] = [];
      if (end.cutShortBy.includes('restart') && end.restartS != null) why.push(`The monitor restarted at ${clock(end.restartS)}, so it did not record the end of this drive.`);
      if (end.cutShortBy.includes('log-gap') && end.gapS != null) why.push(`The monitor's log has a ${minutesText(end.gapS)} gap after this reading, so the end of this drive was not recorded.`);
      if (end.cutShortBy.includes('engine-ran-on') && end.ranOnS != null) why.push(`A phone heard the engine running at ${clock(end.ranOnS)}, after this reading.`);
      if (end.cutShortBy.includes('kept-moving')) why.push('The phone\'s location shows the car still moving after it.');
      const stillMissing = !end.cutShortBy.includes('log-gap') && !end.cutShortBy.includes('restart');
      return [
        `The monitor's readings here stop at ${at} with the engine still running, and nothing shows the drive ended there.`,
        ...why,
        ...(stillMissing ? ['Either the rest has not been downloaded yet - it appears once a phone next connects to the monitor - or the monitor stopped recording here.'] : []),
        'Until then the drive lasted at least the time shown, and the totals are so far.',
      ].join(' ');
    },
  };
}
