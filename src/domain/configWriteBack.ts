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
): DeviceConfig | null {
  if (!battery?.rated_cca) return null;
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
