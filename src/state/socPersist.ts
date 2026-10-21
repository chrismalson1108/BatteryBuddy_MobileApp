/**
 * Persisting the phone's SoC state with its SOC-7 count (plan B3.2).
 *
 * soc_state keeps the legacy fields (DB.saveSocState, unchanged) and, since v22, the count's anchor
 * columns (DB.saveSocAnchor: kind, epoch, parked seconds, temperature and its validity, volts calibrated).
 * What the count's band needs beyond its anchor - the count itself, the anchor's volts and value, what it
 * counted since, the coldest and warmest measured temperature, the unobserved gap - and the moment the
 * state was saved (C5's gap) are kept per device in sync_state, the same per-install store B1.6 uses for
 * "temperature unavailable since" (SOC_TEMP_INVALID_SCOPE): db/index.ts belongs to B1.3/B4.6 and gains no
 * column here.
 *
 * ⚠️ ROUNDED IN THE WIDENING DIRECTION. Seconds at an unmeasured temperature, refused seconds, the gap and
 * the throughput round UP; measured seconds round DOWN, and the time no longer accounted for is read back
 * as unknownS (an interval at an invalid temperature). The per-1 °C bins are not persisted: a reloaded
 * count places its measured time at the wider of its coldest and warmest temperature (socCharge
 * phoneCountIntervals), never narrower than the bins would.
 *
 * ⚠️ AN UNKNOWN SAVE TIME REFUSES THE COUNT on reload (freshenLoadedSocState): the gap cannot be bounded.
 */
import * as DB from '../db';
import { emptyPhoneCount, type PhoneCount, type SocState } from '../domain/estimation';

/** sync_state scopes (per device). 0 means "not recorded" in every one of them. */
export const SOC_SAVED_AT_SCOPE = 'soc:saved_at';
export const SOC_COUNT_SCOPES = {
  soc: 'soc:count_soc_ppm',
  anchorSoc: 'soc:count_anchor_soc_ppm',
  anchorVolts: 'soc:count_anchor_uv',
  counted: 'soc:count_counted_s',
  valid: 'soc:count_valid_s',
  invalid: 'soc:count_invalid_s',
  refused: 'soc:count_refused_s',
  chg: 'soc:count_chg_mah',
  dsg: 'soc:count_dsg_mah',
  tMin: 'soc:count_tmin_mc',
  tMax: 'soc:count_tmax_mc',
  gap: 'soc:count_gap_s',
  since: 'soc:count_since_s',
} as const;

/**
 * ⚠️ THE COUNT'S INTEGERS NAME THE ANCHOR THEY BELONG TO (B3.2 review round 2). The anchor columns
 * (soc_state) and the integers (sync_state) are separate writes with no transaction between them, so a
 * crash after a new anchor's columns and before its integers reloaded the new anchor's kind, epoch and
 * temperature over the old count's value, anchor volts and intervals: a band mixing two anchors. The
 * anchor's epoch is stored with the integers, written after them; a reload whose anchor columns disagree
 * refuses the count.
 */
export const SOC_COUNT_ANCHOR_SCOPE = 'soc:count_anchor_epoch';

/** The mark stored in SOC_COUNT_ANCHOR_SCOPE: 0 for no count, epoch + 1 (1 when the epoch is unknown) for an anchored one. */
export function countAnchorMark(anchored: boolean, anchorEpochS: number | null | undefined): number {
  if (!anchored) return 0;
  return anchorEpochS != null && Number.isFinite(anchorEpochS) ? Math.round(anchorEpochS) + 1 : 1;
}

/** A temperature as a positive integer (milli-°C + 1e6), 0 for none. */
const encT = (t: number | null) => (t != null && Number.isFinite(t) ? Math.round(t * 1000) + 1_000_000 : 0);
const decT = (v: number) => (v > 0 ? (v - 1_000_000) / 1000 : null);
/** A 0..1 fraction as ppm + 1, 0 for none. */
const encF = (f: number | null) => (f != null && Number.isFinite(f) ? Math.round(f * 1e6) + 1 : 0);
const decF = (v: number) => (v > 0 ? (v - 1) / 1e6 : null);
const up = (x: number) => Math.max(0, Math.ceil(x));
const down = (x: number) => Math.max(0, Math.floor(x));

/** The integers a count is stored as (pure, for tests). */
export function encodeCount(c: PhoneCount): Record<keyof typeof SOC_COUNT_SCOPES, number> {
  if (!c.anchored) {
    return { soc: 0, anchorSoc: 0, anchorVolts: 0, counted: 0, valid: 0, invalid: 0, refused: 0, chg: 0, dsg: 0, tMin: 0, tMax: 0, gap: 0, since: 0 };
  }
  return {
    soc: encF(c.soc), anchorSoc: encF(c.anchorSoc),
    anchorVolts: c.anchorVolts != null && Number.isFinite(c.anchorVolts) ? Math.round(c.anchorVolts * 1e6) : 0,
    counted: up(c.countedS), valid: down(c.validS), invalid: up(c.invalidS + c.unknownS), refused: up(c.refusedS),
    chg: up(c.chargeAh * 1000), dsg: up(c.dischargeAh * 1000),
    tMin: encT(c.tMinC), tMax: encT(c.tMaxC), gap: up(c.gapS), since: up(c.sinceAnchorS),
  };
}

/** A count from its stored integers and its anchor columns, or an empty count when none was stored (pure, for tests). */
export function decodeCount(v: Record<keyof typeof SOC_COUNT_SCOPES, number>, a: DB.SocAnchor | null): PhoneCount {
  const soc = decF(v.soc);
  if (soc == null || !a || (a.kind !== 'rested12h' && a.kind !== 'seed12h')) return emptyPhoneCount();
  const counted = v.counted;
  const valid = Math.min(v.valid, counted);
  const invalid = Math.min(v.invalid, counted - valid);
  const refused = v.refused;
  return {
    ...emptyPhoneCount(),
    soc, anchored: true, anchorKind: a.kind, anchorEpochS: a.epochS, anchorParkedS: a.parkedS, anchorTempC: a.tempC,
    anchorTempValid: a.tempValid, anchorVoltsCalibrated: a.voltsCalibrated,
    anchorVolts: v.anchorVolts > 0 ? v.anchorVolts / 1e6 : null, anchorSoc: decF(v.anchorSoc),
    sinceAnchorS: Math.max(v.since, counted + v.gap), countedS: counted, validS: valid, invalidS: invalid, refusedS: refused,
    // What the integers no longer place (rounding, or a field missing) is unknown: an invalid temperature.
    unknownS: Math.max(0, counted - valid - invalid - refused),
    tempBins: {}, tMinC: decT(v.tMin), tMaxC: decT(v.tMax),
    chargeAh: v.chg / 1000, dischargeAh: v.dsg / 1000, gapS: v.gap,
  };
}

const written = new Map<string, Map<string, number>>();

async function put(scope: string, deviceId: string, value: number): Promise<void> {
  let m = written.get(deviceId);
  if (!m) { m = new Map(); written.set(deviceId, m); }
  if (m.get(scope) === value) return;
  m.set(scope, value);
  try { await DB.setSyncWatermark(scope, deviceId, value); } catch { m.delete(scope); throw new Error(`could not write ${scope}`); }
}

/**
 * Save `s` and its count: the legacy row, the anchor columns, the count's integers, then the save time.
 * The save time goes LAST, so a save cut off part-way leaves the previous save time standing and the
 * reload's gap is the longer (wider) one. Never throws.
 */
export async function persistSocState(deviceId: string, s: SocState, nowS = Math.floor(Date.now() / 1000)): Promise<void> {
  try {
    await DB.saveSocState(deviceId, s);
    const c = s.count ?? emptyPhoneCount();
    await DB.saveSocAnchor(deviceId, c.anchored
      ? { kind: c.anchorKind, epochS: c.anchorEpochS, parkedS: c.anchorParkedS, tempC: c.anchorTempC, tempValid: c.anchorTempValid, voltsCalibrated: c.anchorVoltsCalibrated }
      : { kind: null, epochS: null, parkedS: null, tempC: null, tempValid: null, voltsCalibrated: null });
    const enc = encodeCount(c);
    for (const k of Object.keys(SOC_COUNT_SCOPES) as (keyof typeof SOC_COUNT_SCOPES)[]) await put(SOC_COUNT_SCOPES[k], deviceId, enc[k]);
    // After the integers: a save cut off before this leaves the previous anchor's mark, which the reload
    // finds disagreeing with the new anchor columns and refuses (countAnchorMark).
    await put(SOC_COUNT_ANCHOR_SCOPE, deviceId, countAnchorMark(c.anchored, c.anchorEpochS));
    await DB.setSyncWatermark(SOC_SAVED_AT_SCOPE, deviceId, nowS);
  } catch { /* the live state is in memory; the next save tries again */ }
}

/**
 * The persisted state with its count, and when it was saved (null when not recorded: the reload then
 * refuses the count, freshenLoadedSocState). Never throws: an unreadable piece reads as absent.
 */
export async function loadPersistedSocState(deviceId: string): Promise<{ state: SocState | null; savedAtS: number | null; unverifiedFromS: number | null }> {
  let state: SocState | null = null;
  try { state = await DB.loadSocState(deviceId); } catch { return { state: null, savedAtS: null, unverifiedFromS: null }; }
  if (!state) return { state: null, savedAtS: null, unverifiedFromS: null };
  let savedAtS: number | null = null;
  try { const v = await DB.syncWatermark(SOC_SAVED_AT_SCOPE, deviceId); savedAtS = v > 0 ? v : null; } catch { savedAtS = null; }
  let count = emptyPhoneCount();
  try {
    const anchor = await DB.loadSocAnchor(deviceId);
    const v = {} as Record<keyof typeof SOC_COUNT_SCOPES, number>;
    for (const k of Object.keys(SOC_COUNT_SCOPES) as (keyof typeof SOC_COUNT_SCOPES)[]) v[k] = await DB.syncWatermark(SOC_COUNT_SCOPES[k], deviceId);
    count = decodeCount(v, anchor);
    if (count.anchored && (await DB.syncWatermark(SOC_COUNT_ANCHOR_SCOPE, deviceId)) !== countAnchorMark(true, count.anchorEpochS)) count = emptyPhoneCount();
  } catch { count = emptyPhoneCount(); }
  const unverifiedFromS = count.anchored ? await loadGapUnverified(deviceId, count.anchorEpochS) : null;
  return { state: { ...state, count }, savedAtS, unverifiedFromS };
}

/** Forget what was written (tests, and a reset that cleared sync_state). */
export function forgetPersistedWrites(deviceId?: string): void {
  if (deviceId) written.delete(deviceId); else written.clear();
}

/* ------------------------------------------------------------------ *
 * C5: a gap nobody checked survives the saves that follow it
 * ------------------------------------------------------------------ */

/**
 * ⚠️ A CONNECT THAT DROPS BEFORE ITS FIRST SYNC MUST NOT LOSE ITS GAP CHECK (B3.2 review). A count installed
 * at connect rests on the gap since its save; that gap is checked against the log only after the
 * connection's first sync (store.ts recheckCountGap). Meanwhile frames step and saves move soc:saved_at
 * forward, so a link that dropped before the sync (the ~13 s board resets) left the next connect checking
 * only from the NEW save, and a drive in the first gap was never seen. So the start of an unchecked gap is
 * kept here, with the anchor it belongs to, until a check clears it; every later check starts from it.
 */
export const SOC_GAP_UNVERIFIED_FROM_SCOPE = 'soc:gap_unverified_from';
export const SOC_GAP_UNVERIFIED_ANCHOR_SCOPE = 'soc:gap_unverified_anchor';

/** Record that the count anchored at `anchorEpochS` rests on a gap from `fromS` nobody has checked. Keeps an older start. Never throws. */
export async function markGapUnverified(deviceId: string, fromS: number, anchorEpochS: number | null): Promise<void> {
  try {
    const prevFrom = await DB.syncWatermark(SOC_GAP_UNVERIFIED_FROM_SCOPE, deviceId);
    const prevAnchor = await DB.syncWatermark(SOC_GAP_UNVERIFIED_ANCHOR_SCOPE, deviceId);
    const anchor = anchorEpochS != null && Number.isFinite(anchorEpochS) ? Math.round(anchorEpochS) : 0;
    const keep = prevFrom > 0 && prevAnchor === anchor && prevFrom < fromS;
    await DB.setSyncWatermark(SOC_GAP_UNVERIFIED_ANCHOR_SCOPE, deviceId, anchor);
    await DB.setSyncWatermark(SOC_GAP_UNVERIFIED_FROM_SCOPE, deviceId, keep ? prevFrom : Math.max(1, Math.floor(fromS)));
  } catch { /* the in-memory recheck still runs this connection */ }
}

/** The gap has been checked (clear or refused): forget it. Never throws. */
export async function clearGapUnverified(deviceId: string): Promise<void> {
  try {
    await DB.setSyncWatermark(SOC_GAP_UNVERIFIED_FROM_SCOPE, deviceId, 0);
    await DB.setSyncWatermark(SOC_GAP_UNVERIFIED_ANCHOR_SCOPE, deviceId, 0);
  } catch { /* the next connect checks from the older start: wider, never narrower */ }
}

/** The start of the persisted count's unchecked gap for this anchor, epoch s, or null. Never throws (an unreadable record reads as absent). */
export async function loadGapUnverified(deviceId: string, anchorEpochS: number | null): Promise<number | null> {
  try {
    const from = await DB.syncWatermark(SOC_GAP_UNVERIFIED_FROM_SCOPE, deviceId);
    const anchor = await DB.syncWatermark(SOC_GAP_UNVERIFIED_ANCHOR_SCOPE, deviceId);
    const want = anchorEpochS != null && Number.isFinite(anchorEpochS) ? Math.round(anchorEpochS) : 0;
    return from > 0 && anchor === want ? from : null;
  } catch { return null; }
}

/**
 * Where a persisted count's gap check must start: the earlier of its save and any unchecked gap recorded
 * for the same anchor (null when neither is known: the count is then refused).
 */
export function unverifiedGapFrom(p: { savedAtS: number | null; unverifiedFromS?: number | null }): number | null {
  const xs = [p.savedAtS, p.unverifiedFromS].filter((x): x is number => x != null && Number.isFinite(x) && x > 0);
  return xs.length ? Math.min(...xs) : null;
}
