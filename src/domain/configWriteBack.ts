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

export function configWriteBack(cfg: DeviceConfig, battery: CommissionedBattery | null): DeviceConfig | null {
  if (!battery?.rated_cca) return null;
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
