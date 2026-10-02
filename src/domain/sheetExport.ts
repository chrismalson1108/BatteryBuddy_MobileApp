/**
 * The team's data as spreadsheet pages: every crank, every rest, every
 * prediction, the coulomb counter hour by hour, each beside the raw numbers it
 * came from (docs/PLAN_SHEET_EXPORT_2026-10-02.md).
 *
 * ⚠️ NOTHING HERE DOES ITS OWN MATHS. Every derived column is a call into the
 * app's domain code - buildRests, ocvEstimates, sohMethods, computeSoh,
 * socFromOcv, the two temperature curves - so the sheet and the phone cannot
 * disagree about a number. A second copy of a curve is how this project has
 * drifted before (methods.ts says so twice).
 *
 * ⚠️ IT RUNS ON THE SERVER TOO. supabase/functions/sheet-export serves these
 * pages to Google Sheets' IMPORTDATA from a Deno bundle of this file, built by
 * scripts/build-sheet-export.sh; __tests__/sheetExport.test.ts fails when the
 * bundle is older than the code it was built from. So: pure, no React Native,
 * no SQLite, no clock - `nowS` comes in.
 *
 * ⚠️ RAW BESIDE DERIVED, AND UNITS IN EVERY HEADER. A third-party tester
 * reports CCA, internal resistance, health and charge; the columns are named so
 * a person can line them up without a key, and the headers are the contract
 * the Tester log's lookups use - rename one and say so in the sheet.
 */
import { CFlag, CHARGING_VOLTS, Chemistry, CHEMISTRY_LABEL, type CrankEvent } from '../device/contract';
import { isChemistry, OCV_TEMPCO_V_PER_C, socFromOcv, socFromOcvCdrLine } from './chemistry';
import {
  ccaFromResistance, computeSoh, internalResistance, measurementRefusal, resistanceAt25C, resistanceAt25C_Cdr,
  type MeasurementRefusal,
} from './estimation';
import { sohMethods } from './methods';
import { ocvEstimates, type RestPoint } from './ocvFit';
import {
  buildRests, latestBest, REFUSAL_TEXT, type BoardOcv, type BoardRead, type DirectReading, type Reading65, type Rest,
  type StoredOcv,
} from './restReadings';

/* ---------------------------------------------------------------- inputs */

/** The cloud rows, as PostgREST / SQL hands them back (snake_case). */
export interface SheetVehicle {
  id: string; name: string; make?: string | null; model?: string | null; year?: number | null;
  archived_at?: number | null;
}
export interface SheetBattery {
  id: string; vehicle_id: string; device_id?: string | null; chemistry: number;
  rated_cca: number | null; rated_ah?: number | null; brand?: string | null; group_size?: string | null;
  installed_at?: number | null; removed_at?: number | null; baseline_resistance?: number | null;
}
export interface SheetDevice {
  device_id: string; vehicle_id: string | null; firmware?: string | null; last_seen_at?: number | null;
}
export interface SheetCrank {
  device_id: string; seq: number; battery_id?: string | null; epoch_s: number | null; uptime_ms?: number | null;
  v_rest: number; v_min: number; i_peak: number; duration_ms: number; r_int: number; cca_est: number;
  temp_c: number | null; sample_count?: number | null; flags: number; bucket_ms?: number | null;
  pre_points?: number | null; v_max?: number | null; i_max?: number | null; i_at_vmin?: number | null;
  t_vmin_ms?: number | null; t_ipeak_ms?: number | null; t_recover_ms?: number | null; t_catch_ms?: number | null;
}
export interface SheetEstimator {
  device_id: string; read_at: number; reboots: number | null;
  last_ocv_epoch: number | null; last_ocv_volts: number | null; last_ocv_temp_c: number | null;
  last_ocv_rested_s: number | null; ocv_method: number | null;
  ocv_v0: number | null; ocv_v1: number | null; ocv_v2: number | null; ocv_extrapolated: number | null;
}
export interface SheetOcv { device_id: string; epoch_s: number; volts: number; temp_c: number | null; rested_s: number }
export interface SheetSample {
  device_id: string; epoch_s: number; volts: number; amps: number; temp_c: number | null; soc: number | null;
}

export interface SheetInput {
  nowS: number;
  /** IANA zone every time is written in, e.g. America/Chicago - the sheet's own. */
  tz: string;
  vehicles: SheetVehicle[];
  batteries: SheetBattery[];
  devices: SheetDevice[];
  cranks: SheetCrank[];
  estimator: SheetEstimator[];
  ocv: SheetOcv[];
  /** The log, any order. Usually bounded to the Settings day window by the caller. */
  samples: SheetSample[];
}

/* --------------------------------------------------------------- output */

export type Cell = string | number | null;
export const TAB_IDS = ['vehicles', 'cranking', 'ocv', 'ocv-methods', 'coulomb'] as const;
export type TabId = typeof TAB_IDS[number];
export interface Table { id: TabId; columns: string[]; rows: Cell[][] }

export function isTabId(s: string): s is TabId {
  return (TAB_IDS as readonly string[]).includes(s);
}

/** RFC 4180: a field with a comma, quote or line break is quoted, quotes doubled. */
export function toCsv(t: Table): string {
  const esc = (c: Cell): string => {
    if (c == null) return '';
    const s = typeof c === 'number' ? (Number.isFinite(c) ? String(c) : '') : c;
    return /[",\r\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
  };
  return [t.columns, ...t.rows].map((r) => r.map(esc).join(',')).join('\n') + '\n';
}

/* -------------------------------------------------------------- helpers */

/**
 * "2026-10-02 10:38:20" in `tz` - the one shape Google Sheets reads as a date
 * in every locale, so the Tester log can compare times as numbers.
 */
export function localTime(epochS: number | null | undefined, tz: string, withSeconds = true): string | null {
  const w = wallClock(epochS, tz);
  if (!w) return null;
  const p2 = (n: number) => String(n).padStart(2, '0');
  return `${w.y}-${p2(w.mo)}-${p2(w.d)} ${p2(w.h)}:${p2(w.mi)}${withSeconds ? `:${p2(w.s)}` : ''}`;
}

/** The local wall-clock fields of a moment in `tz`. */
function wallClock(epochS: number | null | undefined, tz: string) {
  if (epochS == null || !Number.isFinite(epochS) || epochS <= 0) return null;
  const parts = new Intl.DateTimeFormat('en-US', {
    timeZone: tz, year: 'numeric', month: '2-digit', day: '2-digit',
    hour: '2-digit', minute: '2-digit', second: '2-digit', hourCycle: 'h23',
  }).formatToParts(new Date(epochS * 1000));
  const n = (t: string) => Number(parts.find((x) => x.type === t)?.value ?? 0);
  return { y: n('year'), mo: n('month'), d: n('day'), h: n('hour'), mi: n('minute'), s: n('second') };
}

/**
 * The same moment as a spreadsheet date number in `tz`: days since 1899-12-30
 * on the local wall clock, which is exactly what Google Sheets stores when a
 * person types a date and time into a cell.
 *
 * ⚠️ THE TESTER LOG MATCHES ON THIS, NOT ON THE TEXT. Whether IMPORTDATA turns
 * "2026-10-02 10:38:20" into a date depends on the sheet's locale; a number is
 * a number everywhere, so "our last crank before the tester's reading" is a
 * plain <= on two numbers.
 */
export function sheetSerial(epochS: number | null | undefined, tz: string): number | null {
  const w = wallClock(epochS, tz);
  if (!w) return null;
  return r(Date.UTC(w.y, w.mo - 1, w.d, w.h, w.mi, w.s) / 86400000 + 25569, 6);
}

/** Is `tz` a zone this runtime knows? The Settings cell is typed by a person. */
export function isTimeZone(tz: string): boolean {
  try { new Intl.DateTimeFormat('en-US', { timeZone: tz }); return true; } catch { return false; }
}

const r = (n: number | null | undefined, d: number): number | null =>
  n == null || !Number.isFinite(n) ? null : Math.round(n * 10 ** d) / 10 ** d;
const mohm = (ohm: number | null | undefined) => r(ohm == null ? null : ohm * 1000, 2);
const pct1 = (frac: number | null | undefined) => r(frac == null ? null : frac * 100, 1);
const yesNo = (b: boolean | null | undefined) => (b == null ? null : b ? 'Yes' : 'No');

function chemOf(b: SheetBattery | null | undefined): Chemistry | null {
  const c = b?.chemistry ?? Chemistry.Flooded;
  return isChemistry(c) ? (c as Chemistry) : null;
}

/** Charge from a resting voltage on the battery's own BCI curve, temperature-corrected. */
function socPct(volts: number | null | undefined, chem: Chemistry | null, tempC: number | null | undefined): number | null {
  if (volts == null || !Number.isFinite(volts) || chem == null) return null;
  return pct1(socFromOcv(volts, chem, tempC ?? 25));
}

const REFUSAL_WORDS: Record<MeasurementRefusal['reason'], string> = {
  'chemistry-unknown': 'battery chemistry unknown',
  'no-start': 'engine did not start (repeated crank)',
  'rest-uncertain': 'rest voltage taken too soon after the last load',
  'rest-too-low': 'battery too flat before the crank',
  'no-temperature': 'no temperature recorded',
  'below-soc-gate': 'battery under 70% charge at the crank',
};

function flagWords(f: number): string {
  const out: string[] = [];
  if (f & CFlag.WAVEFORM_STORED) out.push('waveform');
  if (f & CFlag.TEMP_VALID) out.push('temp');
  if (f & CFlag.SAMPLES_LOST) out.push('samples lost');
  if (f & CFlag.REST_UNCERTAIN) out.push('rest uncertain');
  if (f & CFlag.NO_START) out.push('no start');
  if (f & CFlag.CURRENT_CLIPPED) out.push('current clipped');
  if (f & CFlag.PRE_SIGN_FIX) out.push('pre sign fix');
  return out.join(', ');
}

export function toCrankEvent(c: SheetCrank): CrankEvent {
  return {
    seq: c.seq, uptimeMs: c.uptime_ms ?? 0, epochS: c.epoch_s, vRest: c.v_rest, vMin: c.v_min, iPeak: c.i_peak,
    durationMs: c.duration_ms, rInt: c.r_int, ccaEst: c.cca_est, tempC: c.temp_c, sampleCount: c.sample_count ?? 0,
    bucketMs: c.bucket_ms ?? null, vMax: c.v_max ?? null, iMax: c.i_max ?? null, iAtVmin: c.i_at_vmin ?? null,
    tVminMs: c.t_vmin_ms ?? null, tIpeakMs: c.t_ipeak_ms ?? null, tRecoverMs: c.t_recover_ms ?? null,
    tCatchMs: c.t_catch_ms ?? null, prePoints: c.pre_points ?? 0, flags: c.flags,
  };
}

/* ------------------------------------------------------- shared context */

interface Ctx {
  input: SheetInput;
  vehicleById: Map<string, SheetVehicle>;
  deviceById: Map<string, SheetDevice>;
  batteryById: Map<string, SheetBattery>;
  /** The battery in a vehicle now: not removed, newest installed. */
  currentBattery: (vehicleId: string | null | undefined) => SheetBattery | null;
  vehicleName: (deviceId: string) => string;
  /** Rests per board, built once. */
  rests: () => Map<string, Rest[]>;
  samplesByDevice: () => Map<string, SheetSample[]>;
}

function context(input: SheetInput): Ctx {
  const vehicleById = new Map(input.vehicles.map((v) => [v.id, v]));
  const deviceById = new Map(input.devices.map((d) => [d.device_id, d]));
  const batteryById = new Map(input.batteries.map((b) => [b.id, b]));
  const currentBattery = (vehicleId: string | null | undefined): SheetBattery | null => {
    if (!vehicleId) return null;
    const mine = input.batteries.filter((b) => b.vehicle_id === vehicleId && b.removed_at == null);
    return mine.sort((a, b) => (b.installed_at ?? 0) - (a.installed_at ?? 0))[0] ?? null;
  };
  const vehicleName = (deviceId: string) => {
    const v = vehicleById.get(deviceById.get(deviceId)?.vehicle_id ?? '');
    return v?.name ?? `Board ${deviceId}`;
  };
  let samplesMemo: Map<string, SheetSample[]> | null = null;
  const samplesByDevice = () => {
    if (samplesMemo) return samplesMemo;
    samplesMemo = new Map();
    for (const s of input.samples) {
      const a = samplesMemo.get(s.device_id) ?? [];
      a.push(s);
      samplesMemo.set(s.device_id, a);
    }
    for (const a of samplesMemo.values()) a.sort((x, y) => x.epoch_s - y.epoch_s);
    return samplesMemo;
  };
  let restsMemo: Map<string, Rest[]> | null = null;
  const rests = () => {
    if (restsMemo) return restsMemo;
    restsMemo = new Map();
    const ids = new Set<string>([
      ...input.samples.map((s) => s.device_id), ...input.estimator.map((e) => e.device_id),
      ...input.ocv.map((o) => o.device_id),
    ]);
    for (const id of ids) {
      const est = input.estimator.filter((e) => e.device_id === id);
      restsMemo.set(id, buildRests({
        log: samplesByDevice().get(id) ?? [],
        board: boardReadings(est),
        stored: input.ocv.filter((o) => o.device_id === id) as StoredOcv[],
        reads: boardReads(est),
      }));
    }
    return restsMemo;
  };
  return { input, vehicleById, deviceById, batteryById, currentBattery, vehicleName, rests, samplesByDevice };
}

/** estimator_state rows -> the distinct readings the board published (DB.listBoardOcv's rule). */
export function boardReadings(rows: SheetEstimator[]): BoardOcv[] {
  const seen = new Map<string, BoardOcv>();
  for (const e of rows) {
    if (!(e.last_ocv_epoch && e.last_ocv_epoch > 0) || e.last_ocv_volts == null) continue;
    const k = `${e.last_ocv_epoch}:${e.ocv_method ?? 'x'}`;
    if (seen.has(k)) continue;
    seen.set(k, {
      epoch_s: e.last_ocv_epoch, method: e.ocv_method, volts: e.last_ocv_volts, temp_c: e.last_ocv_temp_c,
      rested_s: e.last_ocv_rested_s ?? 0, v0: e.ocv_v0, v1: e.ocv_v1, v2: e.ocv_v2, extrapolated: e.ocv_extrapolated,
    });
  }
  return [...seen.values()];
}

/** estimator_state rows -> what the board held at each read, per uptime (DB.listBoardOcvReads's rule). */
export function boardReads(rows: SheetEstimator[]): BoardRead[] {
  const g = new Map<string, BoardRead>();
  for (const e of rows) {
    const k = `${e.reboots ?? 'x'}:${e.last_ocv_epoch ?? 0}`;
    const cur = g.get(k);
    if (!cur) g.set(k, { reboots: e.reboots, ocv_epoch: e.last_ocv_epoch ?? 0, first_read: e.read_at, last_read: e.read_at });
    else { cur.first_read = Math.min(cur.first_read, e.read_at); cur.last_read = Math.max(cur.last_read, e.read_at); }
  }
  return [...g.values()];
}

/** The board's logged counter at a moment: the nearest sample with a SoC within 10 minutes. */
function counterAt(samples: SheetSample[] | undefined, t: number): number | null {
  if (!samples?.length) return null;
  let best: SheetSample | null = null;
  for (const s of samples) {
    if (s.soc == null || !Number.isFinite(s.soc)) continue;
    if (Math.abs(s.epoch_s - t) > 600) continue;
    if (!best || Math.abs(s.epoch_s - t) < Math.abs(best.epoch_s - t)) best = s;
  }
  return best ? pct1(best.soc) : null;
}

/* ================================================================ pages */

export function buildSheetTab(id: TabId, input: SheetInput): Table {
  const ctx = context(input);
  switch (id) {
    case 'vehicles': return vehiclesTab(ctx);
    case 'cranking': return crankingTab(ctx);
    case 'ocv': return ocvTab(ctx);
    case 'ocv-methods': return ocvMethodsTab(ctx);
    case 'coulomb': return coulombTab(ctx);
  }
}

/* ---- Cranking --------------------------------------------------------- */

export const CRANKING_COLUMNS = [
  'Time', 'Vehicle', 'Crank #', 'Board', 'Battery rated CCA', 'Chemistry', 'Temp (°C)',
  'Rest V before crank', 'Lowest V', 'Peak current (A)', 'Current at lowest V (A)', 'Crank length (ms)',
  'R measured (mΩ)', 'R board (mΩ)', 'R @25°C, CDR curve (mΩ)', 'R @25°C, Arrhenius (mΩ)',
  'CCA implied (app)', 'Board current to 7.2 V (A)',
  'Health % · R ratio vs 2.268/CCA (headline method)', 'Health % · same, Arrhenius curve',
  'Health % · R ratio vs 2160/CCA (CDR slide)', 'Health % · 5.4/CCA linear (superseded)',
  'Health % · CCA implied ÷ rating', 'Health % · board 7.2 V current ÷ rating',
  'Counts toward health', 'Why not', 'Charge at crank % (from rest V)', 'Flags', 'Epoch (s)',
  'Time (sheet serial)',
] as const;

function crankingTab(ctx: Ctx): Table {
  const rows: Cell[][] = [];
  const cranks = [...ctx.input.cranks].sort((a, b) => (b.epoch_s ?? 0) - (a.epoch_s ?? 0));
  for (const row of cranks) {
    const c = toCrankEvent(row);
    const dev = ctx.deviceById.get(row.device_id);
    const bat = (row.battery_id ? ctx.batteryById.get(row.battery_id) : null) ?? ctx.currentBattery(dev?.vehicle_id);
    const chem = chemOf(bat);
    const rApp = internalResistance(c);
    const t = c.tempC != null && Number.isFinite(c.tempC) ? c.tempC : null;
    const r25cdr = rApp != null && rApp > 0 && t != null ? resistanceAt25C_Cdr(rApp, t) : null;
    const r25arr = rApp != null && rApp > 0 && t != null ? resistanceAt25C(rApp, t) : null;
    const cca = rApp != null && rApp > 0 && t != null ? ccaFromResistance(rApp, t, chem ?? Chemistry.Flooded) : null;
    const methods = sohMethods({
      r0At25: r25arr, ratedCca: bat?.rated_cca ?? null, measuredCca: c.ccaEst, r0At25Cdr: r25cdr,
      baselineResistance: bat?.baseline_resistance ?? null, r0Raw: rApp, tempC: t, chemistry: chem ?? undefined,
    });
    const m = (mid: string) => r(methods.find((x) => x.id === mid)?.value ?? null, 1);
    const refusal = measurementRefusal(c, chem ?? -1);
    rows.push([
      localTime(c.epochS, ctx.input.tz), ctx.vehicleName(row.device_id), c.seq, row.device_id,
      bat?.rated_cca ?? null, chem != null ? CHEMISTRY_LABEL[chem] : 'unknown', r(t, 1),
      r(c.vRest, 3), r(c.vMin, 3), r(Math.abs(c.iPeak), 0), c.iAtVmin != null ? r(Math.abs(c.iAtVmin), 0) : null,
      c.durationMs,
      mohm(rApp), mohm(c.rInt > 0 ? c.rInt : null), mohm(r25cdr), mohm(r25arr),
      cca, r(c.ccaEst, 0),
      m('r0-endpoint'), m('r0-endpoint-arrhenius'), m('r0-cdr-slide'), m('r0-sae-endpoint'),
      m('cca-ratio'), m('cca-device'),
      yesNo(refusal == null), refusal ? REFUSAL_WORDS[refusal.reason] : null,
      socPct(c.vRest, chem, t), flagWords(c.flags), c.epochS, sheetSerial(c.epochS, ctx.input.tz),
    ]);
  }
  return { id: 'cranking', columns: [...CRANKING_COLUMNS], rows };
}

/* ---- OCV (one row per rest) ------------------------------------------ */

export const OCV_COLUMNS = [
  'Rest start', 'Vehicle', 'Board', 'Parked (h)', 'Ended by', 'Times it drew current',
  'Reading that counts (V)', 'Which reading', 'Taken at', 'Rested then (h)', 'Temp then (°C)',
  'Charge % · BCI curve, temp-corrected', 'Charge % · CDR line (superseded)',
  'Board counter % at that moment', 'Counter − OCV (points)',
  '65-min reading (V)', '65-min source', '65-min method', '65-min at',
  'V0 · 5–25 min (V)', 'V1 · 25–45 min (V)', 'V2 · 45–65 min (V)', 'Step 1 (mV)', 'Step 2 (mV)', 'Step 2 ÷ step 1',
  "Today's firmware rules", 'Log windows agree with board',
  'Board measured and refused', 'Board readings lost (rebuilt)',
  'Latest settled (V)', 'Latest settled at', 'Latest: parked (h)',
  '12 h reading (V)', '12 h source',
  '65-min vs later (mV)', '65-min vs later (charge points)', 'Later reading used',
  'Notes', 'Rest id', 'Taken at (sheet serial)',
] as const;

const KIND_WORDS = (r: Rest): string | null => {
  const b = r.best;
  if (!b) return null;
  if (b.kind === 'direct') return b.fromLog ? 'latest from the log, parked 4 h+' : 'measured after 4 h+ (board or phone)';
  if (b.kind === 'settling') return 'still settling (under 4 h)';
  return b.fromLog ? '65-min, rebuilt from the log' : "board's 65-min reading";
};

function verdictWords(r65: Reading65 | null): string | null {
  const v = r65?.todayVerdict ?? (r65?.source === 'log' ? r65.verdict : null);
  if (!v) return null;
  if (v.kind === 'refused') return `refuse: ${REFUSAL_TEXT[v.why]}`;
  return `${v.kind === 'settled' ? 'settled' : 'fitted'} ${v.volts.toFixed(4)} V`;
}

function ocvTab(ctx: Ctx): Table {
  const rows: Cell[][] = [];
  const all: { deviceId: string; rest: Rest }[] = [];
  for (const [deviceId, rests] of ctx.rests()) for (const rest of rests) all.push({ deviceId, rest });
  all.sort((a, b) => b.rest.startS - a.rest.startS);
  for (const { deviceId, rest } of all) {
    const bat = ctx.currentBattery(ctx.deviceById.get(deviceId)?.vehicle_id);
    const chem = chemOf(bat);
    const best = rest.best;
    const main = rest.check?.predicted
      ?? rest.readings65.find((x) => x.volts != null && x.aligned !== false)
      ?? rest.readings65.find((x) => x.windows != null) ?? null;
    const w = main?.windows ?? null;
    const d1 = w ? (w[1] - w[0]) * 1000 : null;
    const d2 = w ? (w[2] - w[1]) * 1000 : null;
    const latest = rest.direct.filter((d) => d.kind === 'latest').pop() ?? null;
    const twelve = rest.direct.find((d) => d.kind === 'board-12h') ?? rest.direct.find((d) => d.kind === 'at-12h') ?? null;
    const counter = best ? counterAt(ctx.samplesByDevice().get(deviceId), best.atS) : null;
    const ocvPct = best ? socPct(best.volts, chem, best.tempC) : null;
    const checkPts = rest.check && chem != null
      ? r(socFromOcv(rest.check.against.volts, chem, rest.check.against.tempC ?? 25) * 100
          - socFromOcv(rest.check.predicted.volts!, chem, rest.check.predicted.tempC ?? 25) * 100, 1)
      : null;
    rows.push([
      localTime(rest.startS, ctx.input.tz), ctx.vehicleName(deviceId), deviceId,
      rest.lastLogS != null ? r((rest.lastLogS - rest.startS) / 3600, 1) : null,
      rest.endedByEngine ? 'engine' : rest.ongoing ? 'still parked' : rest.hasLog ? 'log stops' : 'no log',
      rest.hasLog ? rest.loads.length : null,
      best ? r(best.volts, 3) : null, KIND_WORDS(rest), best ? localTime(best.atS, ctx.input.tz) : null,
      best?.restedS != null ? r(best.restedS / 3600, 1) : null, best ? r(best.tempC, 1) : null,
      ocvPct, best && best.kind !== 'settling' ? pct1(socFromOcvCdrLine(best.volts)) : null,
      counter, counter != null && ocvPct != null ? r(counter - ocvPct, 1) : null,
      main?.volts != null ? r(main.volts, 4) : null, main ? (main.source === 'board' ? 'board' : 'rebuilt from log') : null,
      main?.verdict && main.verdict.kind !== 'refused' ? main.verdict.kind : main?.verdict ? 'refused' : null,
      main ? localTime(main.atS, ctx.input.tz) : null,
      w ? r(w[0], 4) : null, w ? r(w[1], 4) : null, w ? r(w[2], 4) : null,
      r(d1, 1), r(d2, 1), d1 != null && d2 != null && Math.abs(d1) > 1e-9 ? r(Math.abs(d2) / Math.abs(d1), 2) : null,
      verdictWords(main), main?.windowsAgree == null ? null : yesNo(main.windowsAgree),
      rest.readings65.filter((x) => x.boardFate === 'refused').length,
      rest.readings65.filter((x) => x.source === 'log' && x.boardFate !== 'refused').length,
      latest ? r(latest.volts, 3) : null, latest ? localTime(latest.atS, ctx.input.tz) : null,
      latest?.parkedS != null ? r(latest.parkedS / 3600, 1) : null,
      twelve ? r(twelve.volts, 3) : null, twelve ? (twelve.kind === 'board-12h' ? 'board' : 'log') : null,
      rest.check ? r(rest.check.deltaMv, 1) : null, checkPts,
      rest.check ? directWords(rest.check.against) : null,
      rest.notes.join(' | ') || null, rest.id, best ? sheetSerial(best.atS, ctx.input.tz) : null,
    ]);
  }
  return { id: 'ocv', columns: [...OCV_COLUMNS], rows };
}

function directWords(d: DirectReading): string {
  const h = d.parkedS != null ? `${(d.parkedS / 3600).toFixed(1)} h parked` : `${((d.quietS ?? 0) / 3600).toFixed(1)} h at rest`;
  switch (d.kind) {
    case 'board-12h': return `board 12 h reading (${h})`;
    case 'at-12h': return `log at 12 h (${h})`;
    case 'latest': return `latest settled (${h})`;
    case 'phone': return `phone reading (${h})`;
  }
}

/* ---- OCV methods (all predictions per rest) --------------------------- */

const METHOD_IDS = ['cdr-aitken-raw', 'cdr-aitken-25c', 'power-25c', 'stretched-25c', 'exp-25c', 'measured-12h'] as const;
export const OCV_METHOD_COLUMNS = [
  'Rest start', 'Vehicle', 'Stretch start', 'Minutes of data', 'Readings',
  'CDR 3 windows, raw (V)', 'CDR 3 windows @25°C (V)', 'Power law @12 h, 25°C (V)', 'Stretched exp @12 h, 25°C (V)',
  'Single exp @12 h, 25°C (V)', 'Measured @12 h, 25°C (V)',
  'Power law fit error (mV RMS)', 'Stretched exp fit error (mV RMS)', 'Single exp fit error (mV RMS)',
  'Later reading @25°C (V)', 'Later reading',
  'CDR raw − later (mV)', 'CDR @25°C − later (mV)', 'Power law − later (mV)', 'Stretched − later (mV)',
  'Single exp − later (mV)', 'Board 65-min reading (V)', 'Rest id',
] as const;

/**
 * ⚠️ A CAP, BECAUSE THE FITS ARE THE EXPENSIVE PART. Three grid-searched curve
 * fits per rest; a Supabase function has about two seconds of CPU per request.
 * The newest rests are the ones being compared against a tester.
 */
export const OCV_METHODS_MAX_RESTS = 15;

function ocvMethodsTab(ctx: Ctx): Table {
  const rows: Cell[][] = [];
  const all: { deviceId: string; rest: Rest }[] = [];
  for (const [deviceId, rests] of ctx.rests()) for (const rest of rests) if (rest.hasLog) all.push({ deviceId, rest });
  all.sort((a, b) => b.rest.startS - a.rest.startS);
  for (const { deviceId, rest } of all.slice(0, OCV_METHODS_MAX_RESTS)) {
    const main = rest.check?.predicted
      ?? rest.readings65.find((x) => x.volts != null && x.aligned !== false)
      ?? rest.readings65.find((x) => x.aligned !== false && x.windows != null) ?? null;
    // The quiet stretch the 65-minute reading came from, to the first load after it.
    const from = main?.startS ?? rest.startS;
    const until = rest.loads.find((l) => l.atS > from)?.atS ?? Infinity;
    const pts: RestPoint[] = rest.rows
      .filter((x) => x.epoch_s >= from && x.epoch_s < until)
      .map((x) => ({ t: (x.epoch_s - from) / 60, volts: x.volts, tempC: x.temp_c }));
    if (pts.length < 20) continue;
    const est = ocvEstimates(pts);
    const v = (id: string) => est.find((e) => e.id === id)?.volts ?? null;
    const rms = (id: string) => r(est.find((e) => e.id === id)?.fitRmsMv ?? null, 2);
    // What the battery read later, normalised to 25 C the same way the fits are.
    const later = rest.check?.against
      ?? [...rest.direct].reverse().find((d) => (d.parkedS ?? d.quietS ?? 0) >= 4 * 3600) ?? null;
    const later25 = later ? later.volts - OCV_TEMPCO_V_PER_C * ((later.tempC ?? 25) - 25) : null;
    const diff = (id: string) => (v(id) != null && later25 != null ? r((v(id)! - later25) * 1000, 1) : null);
    rows.push([
      localTime(rest.startS, ctx.input.tz), ctx.vehicleName(deviceId), localTime(from, ctx.input.tz),
      r(pts[pts.length - 1].t, 0), pts.length,
      ...METHOD_IDS.map((id) => r(v(id), 4)),
      rms('power-25c'), rms('stretched-25c'), rms('exp-25c'),
      r(later25, 4), later ? directWords(later) : null,
      diff('cdr-aitken-raw'), diff('cdr-aitken-25c'), diff('power-25c'), diff('stretched-25c'), diff('exp-25c'),
      main?.source === 'board' && main.volts != null ? r(main.volts, 4) : null, rest.id,
    ]);
  }
  return { id: 'ocv-methods', columns: [...OCV_METHOD_COLUMNS], rows };
}

/* ---- Coulomb counting (hour by hour) ---------------------------------- */

export const COULOMB_COLUMNS = [
  'Hour', 'Vehicle', 'State', 'Board counter % (average)', 'Board counter % (end of hour)',
  'Charge in (Ah, from log)', 'Charge out (Ah, from log)', 'Net (Ah)',
  'Charge % · terminal V while parked (BCI, not rested)', 'Charge % · last rested reading (BCI)',
  'Charge % · CDR line on terminal V (superseded)',
  'Average V', 'Lowest V', 'Highest V', 'Average A', 'Average temp (°C)', 'Readings', 'Hour (sheet serial)',
] as const;

/** A gap longer than this is not integrated across: the board was off or the log is missing. */
const INTEGRATE_MAX_DT_S = 180;
const PARKED_A = 1.0;

function coulombTab(ctx: Ctx): Table {
  const rows: Cell[][] = [];
  const restsBy = ctx.rests();
  const devices = [...ctx.samplesByDevice().keys()].sort((a, b) => ctx.vehicleName(a).localeCompare(ctx.vehicleName(b)));
  for (const deviceId of devices) {
    const samples = ctx.samplesByDevice().get(deviceId)!.filter((s) => Number.isFinite(s.volts) && s.volts >= 6);
    if (!samples.length) continue;
    const chem = chemOf(ctx.currentBattery(ctx.deviceById.get(deviceId)?.vehicle_id));
    // The reading that counted, by time, for the "last rested reading" column.
    const counted = (restsBy.get(deviceId) ?? []).filter((x) => x.best).map((x) => x.best!)
      .sort((a, b) => a.atS - b.atS);
    let hour = -1;
    let bucket: SheetSample[] = [];
    let inAh = 0;
    let outAh = 0;
    let prev: SheetSample | null = null;
    const flush = () => {
      if (!bucket.length) return;
      const end = hour + 3600;
      const n = bucket.length;
      const avg = (f: (s: SheetSample) => number | null) => {
        const xs = bucket.map(f).filter((x): x is number => x != null && Number.isFinite(x));
        return xs.length ? xs.reduce((a, b) => a + b, 0) / xs.length : null;
      };
      const socs = bucket.filter((s) => s.soc != null && Number.isFinite(s.soc));
      const charging = bucket.filter((s) => s.volts >= CHARGING_VOLTS).length;
      const parked = bucket.filter((s) => s.volts < CHARGING_VOLTS && Math.abs(s.amps) < PARKED_A);
      const termSoc = chem != null && parked.length
        ? parked.reduce((a, s) => a + socFromOcv(s.volts, chem, s.temp_c ?? 25), 0) / parked.length : null;
      const termCdr = parked.length
        ? parked.reduce((a, s) => a + socFromOcvCdrLine(s.volts), 0) / parked.length : null;
      const lastCounted = [...counted].reverse().find((b) => b.atS <= end) ?? null;
      rows.push([
        localTime(hour, ctx.input.tz, false), ctx.vehicleName(deviceId),
        charging === n ? 'driving' : charging === 0 ? 'parked' : 'mixed',
        socs.length ? pct1(socs.reduce((a, s) => a + s.soc!, 0) / socs.length) : null,
        socs.length ? pct1(socs[socs.length - 1].soc) : null,
        r(inAh, 3), r(outAh, 3), r(inAh - outAh, 3),
        pct1(termSoc), lastCounted && chem != null ? socPct(lastCounted.volts, chem, lastCounted.tempC) : null,
        pct1(termCdr),
        r(avg((s) => s.volts), 3), r(Math.min(...bucket.map((s) => s.volts)), 3),
        r(Math.max(...bucket.map((s) => s.volts)), 3), r(avg((s) => s.amps), 2), r(avg((s) => s.temp_c), 1), n,
        sheetSerial(hour, ctx.input.tz),
      ]);
    };
    for (const s of samples) {
      const h = Math.floor(s.epoch_s / 3600) * 3600;
      if (h !== hour) { flush(); hour = h; bucket = []; inAh = 0; outAh = 0; }
      bucket.push(s);
      // Trapezoid on the log's own readings; + is into the battery.
      if (prev) {
        const dt = s.epoch_s - prev.epoch_s;
        if (dt > 0 && dt <= INTEGRATE_MAX_DT_S && Number.isFinite(s.amps) && Number.isFinite(prev.amps)) {
          const ah = ((s.amps + prev.amps) / 2) * (dt / 3600);
          if (ah >= 0) inAh += ah; else outAh += -ah;
        }
      }
      prev = s;
    }
    flush();
  }
  return { id: 'coulomb', columns: [...COULOMB_COLUMNS], rows };
}

/* ---- Vehicles (one row each) ------------------------------------------ */

export const VEHICLE_COLUMNS = [
  'Vehicle', 'Make', 'Model', 'Year', 'Board(s)', 'Firmware', 'Board last seen',
  'Battery', 'Chemistry', 'Rated CCA', 'Rated Ah', 'Installed',
  'Health % (headline)', 'Health % (Arrhenius curve)', 'Health band', 'Cranks that count / recorded',
  'Median R @25°C, CDR (mΩ)', 'CCA implied (median)', 'Latest crank', 'Latest crank R (mΩ)',
  'Resting voltage that counts (V)', 'Its charge % (BCI)', 'Which reading', 'Taken at',
  'Board counter % (latest)', 'Counter logged at', 'Rests recorded',
] as const;

function vehiclesTab(ctx: Ctx): Table {
  const rows: Cell[][] = [];
  const restsBy = ctx.rests();
  const vehicles = [...ctx.input.vehicles].filter((v) => v.archived_at == null)
    .sort((a, b) => a.name.localeCompare(b.name));
  for (const v of vehicles) {
    const devs = ctx.input.devices.filter((d) => d.vehicle_id === v.id);
    const bat = ctx.currentBattery(v.id);
    const chem = chemOf(bat);
    const devIds = new Set(devs.map((d) => d.device_id));
    const cranks = ctx.input.cranks.filter((c) => devIds.has(c.device_id)
      && (!bat || c.battery_id == null || c.battery_id === bat.id))
      .sort((a, b) => (b.epoch_s ?? 0) - (a.epoch_s ?? 0)).map(toCrankEvent);
    const soh = bat?.rated_cca && chem != null
      ? computeSoh({ cranks, ratedCca: bat.rated_cca, chemistry: chem, baselineResistance: bat.baseline_resistance ?? null,
          installedAt: bat.installed_at ?? null, now: ctx.input.nowS })
      : null;
    const latestCrank = cranks[0] ?? null;
    const rests = devs.flatMap((d) => restsBy.get(d.device_id) ?? []).sort((a, b) => b.startS - a.startS);
    const lb = latestBest(rests);
    const samples = devs.flatMap((d) => ctx.samplesByDevice().get(d.device_id) ?? []);
    let lastSoc: SheetSample | null = null;
    for (const s of samples) if (s.soc != null && Number.isFinite(s.soc) && (!lastSoc || s.epoch_s > lastSoc.epoch_s)) lastSoc = s;
    const seen = Math.max(0, ...devs.map((d) => d.last_seen_at ?? 0));
    rows.push([
      v.name, v.make ?? null, v.model ?? null, v.year ?? null, devs.map((d) => d.device_id).join(', ') || null,
      devs.map((d) => d.firmware).filter(Boolean).join(', ') || null, seen ? localTime(seen, ctx.input.tz) : null,
      bat ? [bat.brand, bat.group_size].filter(Boolean).join(' ') || 'battery' : null,
      chem != null ? CHEMISTRY_LABEL[chem] : bat ? 'unknown' : null, bat?.rated_cca ?? null, bat?.rated_ah ?? null,
      bat?.installed_at ? localTime(bat.installed_at, ctx.input.tz, false)?.slice(0, 10) ?? null : null,
      soh && soh.basis !== 'insufficient-data' ? pct1(soh.soh) : null,
      soh?.sohByArrhenius != null ? pct1(soh.sohByArrhenius) : null,
      soh ? soh.band : null, soh ? `${soh.cranksUsable} / ${soh.cranksSeen}` : null,
      mohm(soh?.resistance ?? null), soh?.estimatedCca ?? null,
      latestCrank ? localTime(latestCrank.epochS, ctx.input.tz) : null,
      latestCrank ? mohm(internalResistance(latestCrank)) : null,
      lb ? r(lb.best.volts, 3) : null, lb ? socPct(lb.best.volts, chem, lb.best.tempC) : null,
      lb ? KIND_WORDS(lb.rest) : null, lb ? localTime(lb.best.atS, ctx.input.tz) : null,
      lastSoc ? pct1(lastSoc.soc) : null, lastSoc ? localTime(lastSoc.epoch_s, ctx.input.tz) : null,
      rests.length,
    ]);
  }
  return { id: 'vehicles', columns: [...VEHICLE_COLUMNS], rows };
}

/** Every page at once - for tests and for a one-shot export. */
export function buildSheet(input: SheetInput): Record<TabId, Table> {
  return Object.fromEntries(TAB_IDS.map((id) => [id, buildSheetTab(id, input)])) as Record<TabId, Table>;
}

/** Which tables a page needs from the database, so the server reads no more than that. */
const NEEDS: Record<TabId, { samples: boolean; estimator: boolean; ocv: boolean; cranks: boolean }> = {
  'cranking': { samples: false, estimator: false, ocv: false, cranks: true },
  'coulomb': { samples: true, estimator: true, ocv: true, cranks: false },
  'ocv': { samples: true, estimator: true, ocv: true, cranks: false },
  'ocv-methods': { samples: true, estimator: true, ocv: true, cranks: false },
  'vehicles': { samples: true, estimator: true, ocv: true, cranks: true },
};
export function needs(tab: TabId): { samples: boolean; estimator: boolean; ocv: boolean; cranks: boolean } {
  return NEEDS[tab];
}
