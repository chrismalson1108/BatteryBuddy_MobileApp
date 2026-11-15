/**
 * Settings -> Problems & events: one timeline from two tables.
 *
 * app_events is what the APP saw go wrong (eventLog.ts). link_events is the
 * phone's record of the board coming and going, and from firmware 0.26 the
 * board's own reset reason, and from 0.29 its crash report.
 *
 * ⚠️ ONE ENTRY PER BOARD RESTART, NOT PER 'up' ROW. The crash report is fixed
 * for the life of a boot and is written on every 'up' inside it, and a board
 * that resets mid-sync often reconnects two or three times in its first two
 * minutes. Each such row implies the same boot INSTANT (epoch_s - uptime);
 * rows within BOOT_SAME_S of one are that boot - the rule countRecentBoots in
 * db/index.ts already uses for the "keeps restarting" alert, so the two
 * cannot disagree about how many restarts there were.
 *
 * Pure: no database, no clock, no React. Tested in __tests__/problems.test.ts.
 */
import type { AppEventRow, AppEventCategory, AppEventSeverity, LinkEventRow } from '../db';
import { describeLastReset, lastResetFromColumns } from './crashReport';
import { isRecentBoot, resetReasonLabel } from './resetReason';

export type ProblemCategory = AppEventCategory;
export type ProblemSeverity = AppEventSeverity;

export interface ProblemEntry {
  /** Stable across rebuilds of the list, for React keys and "expanded". */
  key: string;
  atMs: number;
  category: ProblemCategory;
  severity: ProblemSeverity;
  title: string;
  /** The detail lines shown when the entry is expanded, and in the share text. */
  detail: string[];
  deviceId: string | null;
  /** The device's name when known, else null. */
  deviceName: string | null;
  /**
   * An automatic attempt to reach a board that was not there - hidden unless
   * the user asks for them. See isRoutineAttempt.
   */
  routine?: boolean;
  /**
   * An ordinary loss of the link (the phone walked out of range) or the plain
   * reconnect after one - hidden unless "Show lost connections" is on. See
   * routineDrops.
   */
  routineDrop?: boolean;
}

/**
 * Is this the app trying to reach a board that simply was not in range?
 *
 * ⚠️ THE APP TRIES EVERY BOARD ON THE ACCOUNT WHEN IT OPENS. Away from the
 * car, every one of those attempts fails with "Operation timed out" (nothing
 * answered) or, in the first second after launch, "BluetoothLE is in unknown
 * state" (the phone's radio was not up yet). On 2026-10-02 those were all 28
 * connection failures recorded, and they buried the entries that mattered -
 * Chris: "I'm not even trying to connect to [Grandpa's car]". They are still
 * recorded and uploaded; the Problems page hides them unless asked.
 *
 * Deliberately narrow: a failure PARTWAY through connecting to a board that
 * did answer (service discovery, a GATT error, an app-timeout on a step) is
 * NOT routine, and a drop of a link that was up is a link event, not this.
 *
 * "Bluetooth is turned off" (16 of the 300 newest app_events, 2026-11-10) is
 * the phone's own radio being off: nothing about the board, so routine too.
 * Matched as that whole phrase: a bare "turned off" would also take any
 * future message about something else being turned off.
 */
export function isRoutineAttempt(code: string, message: string): boolean {
  if (code !== 'connect.failed') return false;
  // E43: 'gave way' - an automatic attempt that stood aside for the user's connect or a board in range.
  return /operation timed out|unknown state|powered ?off|bluetooth is turned off|unauthori[sz]ed|resetting|not found|could not find|gave way/i.test(message);
}

export const BOOT_SAME_S = 10;

/** The 'down' reason store.ts writes when the stack dropped the link and named no error. */
export const PLAIN_LINK_LOST = 'link lost; BLE stack gave no error';
/**
 * The 'down' reason store.ts writes when the APP let a parked link go (E43, the
 * battery bound: parked, app in the background). Not a fault, so always routine.
 */
export const APP_RESTED_PARKED = 'released by the app: the car is parked and the app is in the background (battery)';
/**
 * The 'down' reason when the app let go of a board that is not one of the
 * account's cars (a bench board) once the user was done with it, to wait for
 * the cars again (E43). Not a fault either, so always routine.
 */
export const APP_YIELDED = 'released by the app: the user was done with this board, so the app waits for the cars again';
/** A sync or firmware app_event this close to a drop says the drop interrupted it. */
export const DROP_NEAR_TRANSFER_S = 60;
/** A drop this soon after the board booted is part of a reset, not a walk-away. */
export const DROP_AFTER_BOOT_S = 300;
/** This many drops of one board inside RAPID_WINDOW_S is a fault pattern. */
export const RAPID_DROPS = 3;
export const RAPID_WINDOW_S = 600;
/** A failed reconnect this soon after a routine drop is the tail of the same walk-away. */
export const DROP_TAIL_S = 15;
/** A drop the phone reconnected from this soon is not a walk-away: the phone never left. */
export const DROP_BACK_WITHIN_S = 60;

/**
 * Is this app_event the automatic reconnect failing right after a routine
 * drop? On 2026-11-05..11-08 every connect.failed "...was disconnected" came
 * 5-9 s after a plain drop (22:35:15 -> 22:35:24, 23:43:55 -> 23:44:04,
 * 00:46:52 -> 00:46:57, 23:56:15 -> 23:56:22): the phone reached the board
 * once more on its way out of range. Hidden with the drop, under "Show lost
 * connections", only when it is that code and message, for the same board,
 * 0..DROP_TAIL_S after a 'down' routineDrops hid. After a visible drop, or
 * with no board named, it stays.
 */
export function isDropTail(e: AppEventRow, hiddenDowns: readonly LinkRowWithDevice[]): boolean {
  if (e.code !== 'connect.failed' || !/was disconnected/i.test(e.message) || !e.device_id) return false;
  const s = e.epoch_ms / 1000;
  return hiddenDowns.some((d) => d.device_id === e.device_id && s - d.epoch_s >= 0 && s - d.epoch_s <= DROP_TAIL_S);
}

/**
 * Which link rows are ORDINARY drops (and the plain reconnects after them),
 * hidden unless the user turns on "Show lost connections" (2026-11-10).
 *
 * ⚠️ EVERY WALK AWAY FROM THE CAR IS A DROP. On 1c8f5733cfae, 2026-11-05 to
 * 11-10, 89 'down' rows were all "link lost; BLE stack gave no error" - the
 * phone leaving range and the board resetting look identical on the 'down'
 * row itself. Chris: "anytime you walk away from the vehicle, it's going to
 * lose connection... so that we're actually seeing real problems". The rows
 * are still recorded, uploaded and shared when shown; only the page hides them.
 *
 * E43: a 'down' whose reason is APP_RESTED_PARKED or APP_YIELDED is always
 * routine - the app let the link go on purpose, which is not a fault.
 *
 * Any other 'down' is routine only when ALL of these hold; when unsure, it is shown:
 *  1. Its reason is exactly PLAIN_LINK_LOST. Any stack error text, or NULL
 *     (nobody said), is shown.
 *  2. No sync or firmware app_event for that board (or for no board) lies
 *     within DROP_NEAR_TRANSFER_S of it. A drop mid-download logs sync.failed
 *     "was disconnected" in the same second (11-06 20:42:54, 11-09 01:26:18,
 *     11-10 18:27:33); a drop mid-update logs ota.*. When `appEventsFromMs`
 *     says the app_events read was capped there, a drop whose window reaches
 *     back to it (epoch_s - DROP_NEAR_TRANSFER_S <= that time) cannot be
 *     checked, and is shown.
 *  3. The board was not freshly booted: the 'up' that began this connection
 *     has an uptime, and implies a boot more than DROP_AFTER_BOOT_S before
 *     the drop. No such 'up' in the window, or no uptime on it: shown.
 *  4. The board did not restart across the gap: the NEXT 'up' exists, has an
 *     uptime, and implies a boot before the drop. No reconnect yet (still
 *     away, or the board is down) or an unreadable status: shown, because
 *     whether it reset is not known yet. On 11-05 every BROWNOUT/WDT reset
 *     was a plain "link lost" here, and only the next 'up' told them apart.
 *     The phone stamps 'down' when it notices the loss, which can be after
 *     the board has already restarted, so a boot up to BOOT_SAME_S before
 *     the drop still counts as a restart across it.
 *  5. It is not one of RAPID_DROPS or more drops of that board within
 *     RAPID_WINDOW_S (connect, drop, connect, drop is a fault, not a walk).
 *     Every 'down' row counts, including two in a row with no 'up' between.
 *  6. The phone stayed away: the next 'up' came more than DROP_BACK_WITHIN_S
 *     after the drop. A drop the phone recovered from inside a minute is not
 *     a walk-away. 441d644f733a, 2026-10-07 16:39:30: the link dropped and
 *     was back 3 s later on the same boot, while the engine was charging
 *     (14.11 V, +6 to +8 A) and GPS read 15.4 m/s - mid-drive.
 *
 * At the same second an 'up' sorts BEFORE a 'down': connect, then drop. When
 * a board panics as the phone connects, the phone can write both rows in one
 * second; the other order put the drop before that connect, took the connect
 * as its long-uptime reconnect, and hid the drop. (No such pair in the
 * 2026-10-01..11-10 rows; the order is pinned by a test.)
 *
 * A non-boot 'up' ("Reconnected to the board") is routine only when the row
 * just before it, for that board, is a routine 'down' - so a kept drop keeps
 * its reconnect beside it. The one app event this switch hides is the failed
 * reconnect right after a hidden drop (isDropTail).
 *
 * Pure; returns the routine rows by identity.
 */
export function routineDrops(
  linkRows: readonly LinkRowWithDevice[],
  appEvents: readonly AppEventRow[] = [],
  appEventsFromMs: number | null = null,
): Set<LinkRowWithDevice> {
  const out = new Set<LinkRowWithDevice>();
  const transfers = appEvents
    .filter((e) => e.category === 'sync' || e.category === 'firmware')
    .map((e) => ({ dev: e.device_id, s: e.epoch_ms / 1000 }));
  // Where a capped app_events read stops. Before it, a transfer may exist
  // that was never read. `<=`: rows at that exact instant may have been cut.
  const unchecked = (r: LinkRowWithDevice) =>
    appEventsFromMs != null && r.epoch_s - DROP_NEAR_TRANSFER_S <= appEventsFromMs / 1000;
  const byDev = new Map<string, LinkRowWithDevice[]>();
  for (const r of linkRows) {
    if (r.event !== 'up' && r.event !== 'down') continue;
    (byDev.get(r.device_id) ?? byDev.set(r.device_id, []).get(r.device_id)!).push(r);
  }
  const bootOf = (r: LinkRowWithDevice) => (r.uptime_ms == null ? null : r.epoch_s - r.uptime_ms / 1000);
  for (const [dev, rowsIn] of byDev) {
    // Oldest first; at the same second an 'up' sorts before a 'down' (see above).
    const rows = rowsIn.slice().sort((a, b) => a.epoch_s - b.epoch_s
      || (a.event === b.event ? 0 : a.event === 'up' ? -1 : 1));
    const downs = rows.filter((r) => r.event === 'down');
    const rapid = new Set<LinkRowWithDevice>();
    for (let j = 0; j + RAPID_DROPS - 1 < downs.length; j++) {
      const k = j + RAPID_DROPS - 1;
      if (downs[k].epoch_s - downs[j].epoch_s <= RAPID_WINDOW_S) {
        for (let i = j; i <= k; i++) rapid.add(downs[i]);
      }
    }
    for (let i = 0; i < rows.length; i++) {
      const r = rows[i];
      if (r.event === 'up') {
        const prev = rows[i - 1];
        if (prev && prev.event === 'down' && out.has(prev) && !isRecentBoot(r.uptime_ms ?? null)
          && lastResetFromColumns(r) == null) out.add(r);
        continue;
      }
      // E43: a link the app let go on purpose is routine whatever the board was doing.
      if (r.reason === APP_RESTED_PARKED || r.reason === APP_YIELDED) { out.add(r); continue; }
      if (r.reason !== PLAIN_LINK_LOST) continue;                       // 1
      if (unchecked(r)) continue;                                       // 2, cannot check
      if (transfers.some((t) => (t.dev == null || t.dev === dev)
        && Math.abs(t.s - r.epoch_s) <= DROP_NEAR_TRANSFER_S)) continue; // 2
      let before: LinkRowWithDevice | undefined;
      for (let j = i - 1; j >= 0 && !before; j--) if (rows[j].event === 'up') before = rows[j];
      const bootBefore = before ? bootOf(before) : null;
      if (bootBefore == null || r.epoch_s - bootBefore <= DROP_AFTER_BOOT_S) continue; // 3
      const after = rows.slice(i + 1).find((x) => x.event === 'up');
      const bootAfter = after ? bootOf(after) : null;
      if (bootAfter == null || bootAfter >= r.epoch_s - BOOT_SAME_S) continue; // 4
      if (rapid.has(r)) continue;                                       // 5
      if (after!.epoch_s - r.epoch_s <= DROP_BACK_WITHIN_S) continue;   // 6
      out.add(r);
    }
  }
  return out;
}

export const CATEGORY_LABELS: Readonly<Record<ProblemCategory, string>> = {
  board: 'Board',
  connection: 'Connection',
  sync: 'Sync',
  cloud: 'Cloud',
  firmware: 'Firmware',
  app: 'App',
  trip: 'Trips',
};

export type LinkRowWithDevice = LinkEventRow & { device_id: string };

function appEntry(e: AppEventRow, names: ReadonlyMap<string, string>, dropTail = false): ProblemEntry {
  const detail: string[] = [];
  if (e.detail) detail.push(...e.detail.split('\n').filter((l) => l.trim() !== ''));
  const ctx = [`code ${e.code}`];
  if (e.js_build != null) ctx.push(`app build ${e.js_build}`);
  if (e.firmware) ctx.push(`firmware ${e.firmware}`);
  // The board id is not repeated here: the screen and the share text both
  // name the board from deviceId already.
  detail.push(ctx.join(' · '));
  return {
    key: `app:${e.id}`,
    atMs: e.epoch_ms,
    category: e.category,
    severity: e.severity,
    title: e.message,
    detail,
    deviceId: e.device_id,
    deviceName: e.device_id ? names.get(e.device_id) ?? null : null,
    ...(isRoutineAttempt(e.code, e.message) ? { routine: true } : {}),
    ...(dropTail ? { routineDrop: true } : {}),
  };
}

/** A restart entry from the FIRST 'up' row of a boot. */
function restartEntry(r: LinkRowWithDevice, bootS: number, names: ReadonlyMap<string, string>,
  firmware: string | null): ProblemEntry {
  const report = lastResetFromColumns(r);
  let title: string;
  let severity: ProblemSeverity;
  const detail: string[] = [];
  if (report) {
    const d = describeLastReset(report);
    title = `Board restarted: ${d.title}`;
    severity = d.fault ? 'error' : 'info';
    detail.push(...d.lines);
    if (d.instruction) detail.push(d.instruction);
  } else if (r.reset_reason != null && r.reset_reason > 0) {
    const l = resetReasonLabel(r.reset_reason, firmware);
    title = `Board restarted: ${l.label}`;
    severity = l.fault ? 'error' : 'info';
    detail.push('This firmware reports why it reset but not what it was doing; 0.29.0 and later say which task stalled.');
  } else {
    title = 'Board restarted';
    severity = 'info';
    detail.push('The board did not say why (firmware before 0.26 sends no reason).');
  }
  detail.push(`Up ${Math.round((r.uptime_ms ?? 0) / 1000)} s when the phone reconnected.`);
  if (r.reason) detail.push(r.reason);
  return {
    key: `boot:${r.device_id}:${Math.round(bootS)}`,
    atMs: Math.round(bootS * 1000),
    category: 'board',
    severity,
    title,
    detail,
    deviceId: r.device_id,
    deviceName: names.get(r.device_id) ?? null,
  };
}

function linkEntry(r: LinkRowWithDevice, names: ReadonlyMap<string, string>, routine: boolean): ProblemEntry {
  const down = r.event === 'down';
  return {
    key: `link:${r.device_id}:${r.epoch_s}:${r.event}`,
    atMs: r.epoch_s * 1000,
    category: 'connection',
    severity: down ? 'warning' : 'info',
    title: down ? 'Lost the connection to the board' : 'Reconnected to the board',
    detail: r.reason ? [r.reason] : [],
    deviceId: r.device_id,
    deviceName: names.get(r.device_id) ?? null,
    ...(routine ? { routineDrop: true } : {}),
  };
}

/**
 * The whole timeline, newest first.
 *
 * `names` maps device_id -> vehicle or device name; `firmware` maps
 * device_id -> the firmware it last reported (for pre-0.29 reset labels).
 * `appEventsFromMs` is where a capped app_events read stopped, or null when
 * the read was complete (see routineDrops, rule 2).
 */
export function buildTimeline(
  appEvents: readonly AppEventRow[],
  linkRows: readonly LinkRowWithDevice[],
  names: ReadonlyMap<string, string> = new Map(),
  firmware: ReadonlyMap<string, string | null> = new Map(),
  rebootRows: readonly RebootReading[] = [],
  appEventsFromMs: number | null = null,
): ProblemEntry[] {
  const routine = routineDrops(linkRows, appEvents, appEventsFromMs);
  const hiddenDowns = [...routine].filter((r) => r.event === 'down');
  const out: ProblemEntry[] = appEvents.map((e) => appEntry(e, names, isDropTail(e, hiddenDowns)));

  // Boots are found oldest-first per device, so the first row of a boot is
  // the one that carries it.
  //
  // ⚠️ A CRASH REPORT IS A RESTART HOWEVER LONG AGO THE BOARD BOOTED (build 41).
  // Only an 'up' within two minutes of the boot used to count, so on
  // 2026-10-01 a PANIC the board reported 383 s after it came back read as
  // "Reconnected to the board". The report is fixed for the life of a boot, so
  // any 'up' carrying one dates a boot: epoch_s - uptime.
  const ups = linkRows
    .filter((r) => r.event === 'up' && (isRecentBoot(r.uptime_ms ?? null) || lastResetFromColumns(r) != null))
    .slice()
    .sort((a, b) => a.epoch_s - b.epoch_s);
  const lastBoot = new Map<string, number>();
  const bootRows = new Set<LinkRowWithDevice>();
  for (const r of ups) {
    const bootS = r.epoch_s - (r.uptime_ms ?? 0) / 1000;
    const prev = lastBoot.get(r.device_id);
    bootRows.add(r);
    if (prev != null && bootS - prev <= BOOT_SAME_S) continue;
    lastBoot.set(r.device_id, bootS);
    out.push(restartEntry(r, bootS, names, firmware.get(r.device_id) ?? null));
  }

  // Every 'down', and every 'up' that is NOT a fresh boot (a radio drop and
  // recovery). An 'up' that is part of a boot is already said by the restart.
  for (const r of linkRows) {
    if (r.event === 'up' && bootRows.has(r)) continue;
    out.push(linkEntry(r, names, routine.has(r)));
  }

  out.push(...missedRestarts(rebootRows, ups, names));

  return out.sort((a, b) => b.atMs - a.atMs || a.key.localeCompare(b.key));
}

export interface RebootReading { device_id: string; read_at: number; reboots: number }

/**
 * Restarts no phone saw (build 41).
 *
 * ⚠️ THE BOARD COUNTS EVERY BOOT; A PHONE ONLY SEES THE ONES IT IS CONNECTED
 * FOR. On 2026-10-01 Luke's board's counter went from 424 to 437 while his
 * phone was disconnected and nothing anywhere said so. Between two readings
 * of the counter, every rise the 'up' rows do not account for becomes one
 * entry. A counter that goes DOWN (a board whose NVS was erased) says nothing.
 */
export function missedRestarts(
  readings: readonly RebootReading[],
  bootRows: readonly LinkRowWithDevice[],
  names: ReadonlyMap<string, string> = new Map(),
): ProblemEntry[] {
  const out: ProblemEntry[] = [];
  const byDev = new Map<string, RebootReading[]>();
  for (const r of readings) (byDev.get(r.device_id) ?? byDev.set(r.device_id, []).get(r.device_id)!).push(r);
  for (const [dev, rows] of byDev) {
    rows.sort((a, b) => a.read_at - b.read_at);
    const boots: number[] = [];
    let anchor = -Infinity;
    for (const r of bootRows.filter((b) => b.device_id === dev).slice().sort((a, b) => a.epoch_s - b.epoch_s)) {
      const t = r.epoch_s - (r.uptime_ms ?? 0) / 1000;
      if (t - anchor > BOOT_SAME_S) { boots.push(t); anchor = t; }
    }
    for (let i = 1; i < rows.length; i++) {
      const prev = rows[i - 1], cur = rows[i];
      const rise = cur.reboots - prev.reboots;
      if (rise <= 0) continue;
      const seen = boots.filter((t) => t > prev.read_at && t <= cur.read_at).length;
      const missed = rise - seen;
      if (missed <= 0) continue;
      out.push({
        key: `missed:${dev}:${cur.read_at}`,
        atMs: cur.read_at * 1000,
        category: 'board',
        severity: 'warning',
        title: missed === 1
          ? 'Board restarted once while no phone was connected'
          : `Board restarted ${missed} times while no phone was connected`,
        detail: [
          `The board's restart counter went from ${prev.reboots} to ${cur.reboots} between these two readings; the phone saw ${seen} of those restarts.`,
          'The reasons were not recorded: the board keeps only the last restart\'s report, and the next one replaces it.',
        ],
        deviceId: dev,
        deviceName: names.get(dev) ?? null,
      });
    }
  }
  return out;
}

/** The entries the page shows: routine attempts and routine drops only when asked for. */
export function visibleEntries(entries: readonly ProblemEntry[], showRoutine = false,
  showDrops = false): ProblemEntry[] {
  return entries.filter((e) => (showRoutine || !e.routine) && (showDrops || !e.routineDrop));
}

export function filterTimeline(entries: readonly ProblemEntry[], category: ProblemCategory | 'all',
  showRoutine = false, showDrops = false): ProblemEntry[] {
  const v = visibleEntries(entries, showRoutine, showDrops);
  return category === 'all' ? v : v.filter((e) => e.category === category);
}

/**
 * How many entries are newer than the last time the screen was opened. Info
 * rows do not count, and neither do routine attempts or routine drops - a
 * phone opened away from the car, or carried away from it, must not light
 * the Settings badge.
 */
export function countNew(entries: readonly ProblemEntry[], seenMs: number): number {
  return entries.filter((e) => e.atMs > seenMs && e.severity !== 'info' && !e.routine && !e.routineDrop).length;
}

/**
 * What "Show lost connections" is hiding, said out loud so nothing vanishes
 * silently: "12 routine disconnects and 11 reconnects hidden", or null when
 * there are none.
 */
export function routineDropSummary(entries: readonly ProblemEntry[]): string | null {
  const hidden = entries.filter((e) => e.routineDrop);
  const drops = hidden.filter((e) => e.key.startsWith('link:') && e.key.endsWith(':down')).length;
  const ups = hidden.filter((e) => e.key.startsWith('link:') && e.key.endsWith(':up')).length;
  const tails = hidden.length - drops - ups;
  const n = (k: number, one: string) => `${k} ${one}${k === 1 ? '' : 's'}`;
  const parts = [
    ...(drops ? [n(drops, 'routine disconnect')] : []),
    ...(ups ? [n(ups, 'reconnect')] : []),
    ...(tails ? [n(tails, 'failed reconnect')] : []),
  ];
  if (!parts.length) return null;
  const list = parts.length === 1 ? parts[0] : `${parts.slice(0, -1).join(', ')} and ${parts[parts.length - 1]}`;
  return `${list} hidden`;
}

/**
 * What the two switches are hiding from `entries`, one line per switch that
 * hides anything, for the share text and the empty list - so a shared or
 * empty list says rows were left out rather than reading as "nothing
 * happened". Pass the entries of the category on screen. An entry both
 * switches would hide is counted once, under lost connections. Empty when
 * nothing is hidden.
 */
export function hiddenNotes(entries: readonly ProblemEntry[], showRoutine = false, showDrops = false): string[] {
  const out: string[] = [];
  const drops = showDrops ? null : routineDropSummary(entries);
  if (drops) out.push(`${drops} ("Show lost connections" is off)`);
  const attempts = showRoutine ? 0 : entries.filter((e) => e.routine && (showDrops || !e.routineDrop)).length;
  if (attempts) out.push(`${attempts} connection attempt${attempts === 1 ? '' : 's'} hidden ("Show connection attempts" is off)`);
  return out;
}

/**
 * The empty list's title and body. "Nothing recorded" only when nothing is;
 * when the switches hid every entry in view, it says how many and how to see
 * them.
 */
export function emptyListCopy(entries: readonly ProblemEntry[], category: ProblemCategory | 'all',
  showRoutine = false, showDrops = false): { title: string; body: string } {
  const inView = category === 'all' ? entries : entries.filter((e) => e.category === category);
  const what = category === 'all' ? '' : `${CATEGORY_LABELS[category].toLowerCase()} `;
  const notes = hiddenNotes(inView, showRoutine, showDrops);
  if (!notes.length) {
    return {
      title: category === 'all' ? 'Nothing recorded' : `No ${what}entries`,
      body: 'When something goes wrong with the board, the connection, a sync or the app, it will be listed here.',
    };
  }
  const n = inView.length - visibleEntries(inView, showRoutine, showDrops).length;
  return {
    title: `${n} ${what}${n === 1 ? 'entry is' : 'entries are'} hidden`,
    body: `${notes.join('. ')}. Turn ${notes.length > 1 ? 'those switches' : 'that switch'} on above to see ${n === 1 ? 'it' : 'them'}.`,
  };
}

/**
 * Plain text for Share: newest first, one block per entry. `notes`
 * (hiddenNotes) go under the heading, so a shared list says what it left out.
 */
export function timelineText(entries: readonly ProblemEntry[], fmt: (ms: number) => string,
  notes: readonly string[] = [], max = 200): string {
  const shown = entries.slice(0, max);
  const blocks = shown.map((e) => {
    const head = `${fmt(e.atMs)}  [${CATEGORY_LABELS[e.category]} · ${e.severity}]  ${e.title}`;
    const who = e.deviceName ?? e.deviceId;
    return [head, ...(who ? [`  board: ${who}`] : []), ...e.detail.map((l) => `  ${l}`)].join('\n');
  });
  const more = entries.length > shown.length ? `\n\n(${entries.length - shown.length} older entries not included)` : '';
  const left = notes.length ? `\n${notes.join('\n')}` : '';
  return `BatteryBuddy problems & events${left}\n\n${blocks.join('\n\n')}${more}`;
}
