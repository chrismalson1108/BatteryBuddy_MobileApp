/**
 * The Config write the app sends on connect so the board knows what battery
 * it is on - or null when the board already agrees (the usual case: one read,
 * no write). See the "make sure the board knows what battery it is on" block
 * in store.ts connectInner for why this runs on every connect.
 */
import type { DeviceConfig, Chemistry } from '../device/contract';

export interface CommissionedBattery {
  chemistry: number | null;
  rated_cca: number | null;
  rated_ah: number | null;
  installed_at: number | null;
}

export function configWriteBack(
  cfg: DeviceConfig,
  battery: CommissionedBattery | null,
  boardDateKnown = true,
  opts: { newest?: boolean } = {},
): DeviceConfig | null {
  if (!battery?.rated_cca) return null;
  // ⚠️ E45 (e): ONLY THE VEHICLE'S NEWEST BATTERY RECORD IS WRITTEN (newestBatteryRecord). A phone holding a battery
  // row recorded after the one it calls current - a replacement whose retirement of this one has not reached it, an
  // edit racing a pull - does not know which battery is on the car, and a wrong date makes firmware 0.31.1+ clear the
  // right battery's Rin baseline. Absent: not judged (the pre-E45 behaviour).
  if (opts.newest === false) return null;
  // ⚠️ A PHONE THAT HAS NOT SEEN THE BOARD'S BATTERY WRITES NOTHING. This runs
  // on connect, BEFORE that sync's cloud pull, so a second phone that has not
  // yet pulled a replacement recorded on the first would write the OLD
  // battery's rating and date back over the new one - and firmware 0.31.1+
  // reads that as another swap and clears the new battery's Rin baseline (then
  // again when the first phone reconnects). The tell is the board holding a
  // LATER install date that NO battery on this phone carries. A later date this
  // phone does know (a retired battery's: a replacement recorded with an
  // earlier date than the battery it replaced) is not stale - the phone knows
  // better, and writes.
  if (battery.installed_at != null && battery.installed_at > 0
      && cfg.installedAt != null && cfg.installedAt > battery.installed_at
      && !boardDateKnown) return null;
  // ⚠️ THE INSTALL DATE TOO, NOT ONLY THE RATING. Firmware 0.31.1 takes a new
  // install date as "a different battery" and drops the old battery's Rin
  // baseline and RIN_JUMP latch (rintrend::recommission). A same-rating swap
  // recorded while the board was out of range changed nothing this compared,
  // so the board went on warning about the battery in the bin. Older firmware
  // stores the date and does nothing else with it.
  const dateDiffers = battery.installed_at != null && battery.installed_at > 0
    && cfg.installedAt !== battery.installed_at;
  if (cfg.ratedCca === battery.rated_cca
      && !(battery.rated_ah && cfg.ratedAh !== battery.rated_ah)
      && !dateDiffers) return null;
  return {
    ...cfg,
    chemistry: (battery.chemistry ?? cfg.chemistry) as Chemistry,
    ratedCca: battery.rated_cca,
    ratedAh: battery.rated_ah ?? cfg.ratedAh,
    installedAt: dateDiffers ? battery.installed_at : cfg.installedAt,
  };
}

/**
 * E45 (e): is `battery` the newest battery RECORD of its vehicle - no other battery of the vehicle was created after
 * it? By created_at (the moment a phone recorded it), not installed_at: a replacement may be recorded with an earlier
 * picked date than the battery it replaced, and it is still the one on the car (configWriteBack's "the phone knows
 * better" case). Since E45 a pulled battery keeps the created_at of the phone that recorded it (db createBattery), so
 * this compares the recording moments on every phone. Pure.
 */
export function newestBatteryRecord(
  battery: { id: string; created_at: number | null | undefined } | null,
  history: readonly { id: string; created_at: number | null | undefined }[],
): boolean {
  if (!battery) return false;
  const mine = battery.created_at;
  if (mine == null || !Number.isFinite(mine)) return !history.some((b) => b.id !== battery.id);
  return !history.some((b) => b.id !== battery.id && b.created_at != null && Number.isFinite(b.created_at) && b.created_at > mine);
}

/**
 * The install date a commission save records and sends to the board.
 *
 * ⚠️ FIRMWARE 0.31.1 READS A CHANGED DATE AS A BATTERY SWAP: it clears the
 * board's Rin baseline and its RIN_JUMP latch (rintrend::recommission). So the
 * date has to change exactly when the battery does:
 *  - editing the same battery: the pickers are month-granular (the 1st at
 *    midday) and a scan writes the label's month, while the stored value may
 *    be a to-the-second "now" - so re-picking the month already shown, or
 *    re-scanning a label from the same month, would move the date and wipe a
 *    real "sharp rise" warning. Same month and year as stored: keep stored.
 *  - replacing it: a warranty swap in the same month picks the same 1st-of-
 *    month date as the battery going out, and the board would carry the dud's
 *    verdict over to its replacement. Equal to the outgoing date: one second
 *    later (invisible at the pickers' month granularity).
 * Months compare in LOCAL time, as the pickers build them.
 */
export function commissionInstalledAt(
  picked: number,
  opts: { storedForThisBattery: number | null; outgoingBattery: number | null },
): number {
  const { storedForThisBattery: stored, outgoingBattery: outgoing } = opts;
  let t = picked;
  if (stored != null && stored > 0 && t !== stored) {
    const a = new Date(t * 1000), b = new Date(stored * 1000);
    if (a.getFullYear() === b.getFullYear() && a.getMonth() === b.getMonth()) t = stored;
  }
  if (outgoing != null && outgoing > 0 && t === outgoing) t += 1;
  return t;
}

/**
 * E45 (f): does a replacement typed on the form carry EXACTLY the outgoing battery's rating - CCA, Ah and group all
 * equal, and the CCA typed as the user's own figure ('user', not read off the label)? Then it is likely copied from the
 * old entry rather than read off the new battery: 1c8f5733cfae's new battery (2026-11-16) was entered 640 CCA / 50 Ah /
 * group 35 / 'user', byte-identical to the battery it replaced, and on the rated basis read 67.4 % the next day (E44).
 * The replace flow says so beside the field and does not block the save. Pure.
 */
export function sameRatingAsOutgoing(
  next: { rated_cca: number | null; rated_ah: number | null; group_size: string | null; rated_cca_source: string | null },
  outgoing: { rated_cca: number | null; rated_ah: number | null; group_size: string | null } | null | undefined,
): boolean {
  if (!outgoing || next.rated_cca_source !== 'user') return false;
  if (next.rated_cca == null || next.rated_cca !== outgoing.rated_cca) return false;
  return next.rated_ah === outgoing.rated_ah && (next.group_size ?? null) === (outgoing.group_size ?? null);
}

/** E45 (f): the replace flow's wording for sameRatingAsOutgoing. */
export const SAME_RATING_TEXT = "Same rating as the battery you're replacing - check the new label";
