/**
 * BOOT_BURST: the first DQ_BOOT_BURST_S after a fault reset (WDT, PANIC or
 * BROWNOUT - resetReason.RESET_FAULT_CODES), when the board's temperatures,
 * counter and current are not to be trusted (plan B1.3). The one observed
 * burst (733a, 10-18) lasted 5.6 minutes: temperatures of 36-69 C, an
 * unphysical fall, counter jumps and the two rail rows.
 *
 * ⚠️ EVERY 'up' REPEATS THE LAST RESET. A board reports the reason for its LAST
 * boot on every reconnect, so one boot appears on many rows, each with a
 * larger uptime. The boot is phone time minus uptime, and rows within
 * BOOT_SAME_S of one another are the same boot; the row with the smallest
 * uptime times it best.
 *
 * ⚠️ AND PHONE TIME MINUS UPTIME DRIFTS. The board's crystal is not the phone's
 * clock: on 733a one boot's computed time spread 6.1 s over 147.5 h of uptime
 * (link_events, 2026-10-20), so after about ten days a report would fall
 * outside BOOT_SAME_S and be counted as a second boot. A report is therefore
 * also the same boot when its computed time is more than BOOT_SAME_S before
 * the latest report of that boot already seen: the board was demonstrably
 * still up in that boot then, so a new boot cannot have started earlier.
 * A crystal that runs the other way moves the computed time EARLIER; a report
 * of the same reason whose computed time is before the boot's own, but by no
 * more than BOOT_SAME_S plus BOOT_DRIFT_PPM of the uptime between them, is the
 * same boot too (a boot that started before one the board was seen up in
 * cannot still be running unless the clocks drifted). Beyond that bound it is
 * counted as another boot - more exclusion, never less. (Within BOOT_SAME_S
 * the rule is unchanged, so this only ever joins reports that cannot be a new
 * boot.)
 *
 * ⚠️ AND THE PHONE TIMED IT, THE BOARD DID NOT. The burst is written in board
 * time (boardEpoch, through the CLOCK_SHIFTED annotations): on 10-18 the boot
 * at phone 02:56:44Z is the board's 02:52:23Z, where its rows actually are.
 */
import { DQ_BOOT_BURST_S, boardEpoch } from '../../domain/dataQuality';
import { RESET_FAULT_CODES } from '../../domain/resetReason';
import type { DetectorInput, DqCandidate, DqLinkEvent } from './types';

export const BOOT_BURST_DETECTOR_VERSION = 1;
/** Two computed boot times this close are one boot (db/index.ts BOOT_SAME_S, the same rule). */
export const BOOT_SAME_S = 10;
/**
 * The most the board's uptime clock may drift against the phone's, either
 * way, in parts per million, for a report computed EARLIER than its boot to
 * still join it. 733a measured 11.5 ppm (6.12 s over 147.5 h, link_events
 * 2026-10-20); 50 ppm is over four times that and covers an ordinary crystal's
 * tolerance plus ageing. Pinned in the guard ratchet ('higher' is looser: it
 * joins reports that might be a separate boot).
 */
export const BOOT_DRIFT_PPM = 50;

export interface FaultBoot { bootTrueS: number; resetReason: number; uptimeMs: number }

/** Fault boots from 'up' rows, one per boot, ascending. */
export function faultBoots(links: readonly DqLinkEvent[]): FaultBoot[] {
  // In the order the phone saw them, so "the latest report of a boot" is known
  // when each row is judged.
  const reports = links
    .filter((l) => l.event === 'up' && l.reset_reason != null && RESET_FAULT_CODES.includes(l.reset_reason)
      && l.uptime_ms != null && Number.isFinite(l.uptime_ms) && l.uptime_ms >= 0 && Number.isFinite(l.epoch_s))
    .map((l) => ({ seenS: l.epoch_s, bootS: Math.round(l.epoch_s - l.uptime_ms! / 1000), resetReason: l.reset_reason!, uptimeMs: l.uptime_ms! }))
    .sort((a, b) => a.seenS - b.seenS || a.uptimeMs - b.uptimeMs);
  const boots: { best: FaultBoot; lastSeenS: number }[] = [];
  for (const r of reports) {
    const same = boots
      .filter((g) => Math.abs(r.bootS - g.best.bootTrueS) <= BOOT_SAME_S
        || (r.resetReason === g.best.resetReason
          && r.bootS >= g.best.bootTrueS - BOOT_SAME_S - BOOT_DRIFT_PPM * 1e-6 * Math.max(0, r.seenS - g.best.bootTrueS)
          && r.bootS <= g.lastSeenS - BOOT_SAME_S))
      .sort((a, b) => Math.abs(r.bootS - a.best.bootTrueS) - Math.abs(r.bootS - b.best.bootTrueS))[0];
    const b: FaultBoot = { bootTrueS: r.bootS, resetReason: r.resetReason, uptimeMs: r.uptimeMs };
    if (!same) { boots.push({ best: b, lastSeenS: r.seenS }); continue; }
    same.lastSeenS = Math.max(same.lastSeenS, r.seenS);
    if (r.uptimeMs < same.best.uptimeMs) same.best = b;
  }
  return boots.map((g) => g.best).sort((a, b) => a.bootTrueS - b.bootTrueS || a.uptimeMs - b.uptimeMs);
}

export function detectBootBurst(input: DetectorInput): DqCandidate[] {
  return faultBoots(input.linkEvents).map((b) => {
    const from = boardEpoch(input.annotations, input.deviceId, b.bootTrueS);
    return {
      kind: 'BOOT_BURST' as const, from_s: from, to_s: from + DQ_BOOT_BURST_S,
      detector: 'detectBootBurst', detector_version: BOOT_BURST_DETECTOR_VERSION,
      params: { reset_reason: b.resetReason, boot_true_s: b.bootTrueS, uptime_ms: b.uptimeMs },
      snapS: BOOT_SAME_S,
    };
  });
}
