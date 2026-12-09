/**
 * Is a board's current channel zeroed, and since when? ONE answer, whichever phone asks (OPEN_WORK E38).
 *
 * ⚠️ devices.zeroed IS THIS PHONE'S LAST LOOK, NOT THE BOARD'S STATE. The column is local-only (sync.ts: "zeroed has
 * no cloud column") and is written only when THIS phone reads the board's Config on a connect (store.ts, beside
 * DB.recordDeviceCalibration). A second phone, a reinstall, or a phone that last connected before the zero holds NULL
 * or a stale 0, while the device_calibration snapshots - the board's own Config frames, synced both ways - record
 * the zero and when each was read. tripBands.tripCalAt took the column as a veto, so the Corolla's 2026-11-10 19:36
 * drive read "never been zeroed ... 992 mA", "± 0.14 Ah" on a phone built from the cloud and "Zeroed at 27 °C ...
 * 405 mA", "+0.10 Ah ± 0.07 Ah" on the phone that had connected. Every surface now asks here.
 *
 * THE RULE
 *  1. The snapshots decide when there are any (socCharge.chargeCalFromSnapshots): the newest says whether, and
 *     zeroedAtS is the LATEST the zero can have taken effect, so calForWindow / tripCalAt band a window as zeroed
 *     only when it starts after that.
 *  2. The local flag decides only when there are no snapshots, and a zero it reports has no time: zeroedAtS is null,
 *     or `nowS` (the latest it can have been) when the caller passes one. No past window is banded zeroed by it.
 *  3. NULL - this phone never read the board's Config - is no evidence. It vetoes nothing.
 *  4. Snapshots that say unzeroed are never overridden by a local 1: the flag has no time, and a zero needs one
 *     before it can narrow a band. The wider side.
 *  5. ⚠️ A LOCAL 0 BESIDE SNAPSHOTS THAT SAY ZEROED. The flag has no time of its own, but the Config read that writes
 *     it records a snapshot of the same frame (store.ts, every connect since schema v16), and that snapshot is in
 *     every phone's series. So the flag is placed in time by the snapshot that recorded it:
 *       - some snapshot reports unzeroed: the flag is accounted for by a read OLDER than the zero (every snapshot
 *         after the newest unzeroed one says zeroed), so the snapshots are the more recent evidence: zeroed, from
 *         zeroedAtS. This is a phone that read the board before the zero and has not connected since.
 *       - none does: no recorded read can have set the flag (its snapshot write failed - store.ts swallows that, so a
 *         provenance row never costs the CCA write-back - or the flag predates the snapshot table). It cannot be
 *         placed in time, so it may be newer than every snapshot (a zero since cleared). The wider side: unzeroed.
 *     What this cannot see: a read that set the flag, lost its snapshot, and saw a zero cleared after the newest
 *     snapshot, on a board whose series also holds an older unzeroed read. That takes a lost write AND a cleared zero;
 *     the next connect that records a snapshot settles it.
 *
 *  6. ⚠️ A FORCED ZERO IS NOT A ZERO (ship-gate review 119-1; socCharge.snapshotZeroed is the one predicate). A snapshot
 *     whose `zero_forced` is 1 does not report a zero the app can credit: the board says the stored zero was forced past
 *     the amplifier-offset band, with no usable temperature, or by the Developer Mode bench override, so it "may hold real
 *     current" (Diagnostics' "Zero forced" row, tone bad). Luke's v2.2 board 1c8f5733cfae has held one at 16 C since
 *     2026-11-08 13:00 CST and reads about +125 mA parked. So:
 *       - the NEWEST snapshot is a forced zero: not zeroed, from every phone, whatever the local flag says (basis
 *         'forced'). Every drive and park after that read is banded unzeroed - the wider side;
 *       - a forced snapshot ends a run: a real (unforced) zero after it is zeroed from THAT zero's first read, or its
 *         calibrated_at when later, never from the forced zero's;
 *       - a real zero followed by a forced one is unzeroed again: the board's current zero is the forced one;
 *       - NULL `zero_forced` (firmware before 0.34, a mirror row without the column) is "not reported", not "forced":
 *         judged as before the bit existed.
 *       - the calibration carries `zeroForced` (and `zeroForcedAtS`, when the forced zero can have taken effect) so every caveat
 *         SAYS it as it was - "zeroed with the force option, the zero is not trusted", never "has never been zeroed" - for a
 *         window that began under it (socCharge.calForWindow);
 *       - the live Config gets the same rule (socCharge.configZeroed / configZeroForced: zeroed and not forced) wherever a
 *         screen holds it while connected (Diagnostics, zeroCoversWindow); the alerts' point rule asked pointRuleZeroed until E52.
 *     What this does not see: the local flag with NO snapshot (rule 2) cannot say whether the zero it read was forced.
 *     The Config read that writes the flag records a snapshot of the same frame (store.ts), so that is only a lost write.
 *     Rule 5 reads the RAW `zeroed` of each snapshot on purpose: the local flag is written from the raw cfg.zeroed,
 *     so the snapshot that accounts for a local 0 is one whose `zeroed` is 0, forced or not.
 *
 * The local flag is never written from the snapshots (a pull does not touch devices.zeroed): it stays this phone's own
 * observation, which is what rule 5 places in time.
 *
 * Pure.
 */
import { chargeCalFromSnapshots, snapshotZeroForced, type CalSnapshot, type ChargeCal } from './socCharge';

/** Where the answer came from. */
export type ZeroBasis =
  /** The board's Config snapshots (rules 1, 3, 4, and 5 when an older unzeroed read accounts for a local 0). */
  | 'snapshots'
  /** No snapshots: this phone's own read (rule 2). */
  | 'local'
  /** Snapshots say zeroed, this phone says not, and no recorded read accounts for it (rule 5): unzeroed. */
  | 'local-unplaced'
  /** The newest snapshot's zero was forced (rule 6): unzeroed, from every phone. */
  | 'forced'
  /** No snapshots and no local read: nothing is known, so unzeroed. */
  | 'unknown';

export interface ZeroState {
  /** Is the channel zeroed now, as far as this phone can establish? Unknown is false. */
  zeroed: boolean;
  /**
   * The LATEST the zero can have taken effect, epoch s (calForWindow's zeroedAtS): null when not zeroed, or when
   * zeroed at a time nothing records (no snapshot, no `nowS`) - then no window is banded zeroed.
   */
  zeroedAtS: number | null;
  basis: ZeroBasis;
}

const yes = (v: number | boolean | null | undefined) => v === 1 || v === true;
const no = (v: number | boolean | null | undefined) => v === 0 || v === false;

/**
 * The zero decision for one board, from its Config snapshots (any order; a forced zero is not one, rule 6) and this
 * phone's devices.zeroed (0 / 1 / NULL, or a boolean; undefined = not passed, the same as NULL). `nowS`: with no
 * snapshot, the latest a locally read zero can have taken effect (fleetCharge passes it; absent, such a zero has no time).
 */
export function boardZeroState(
  snaps: readonly CalSnapshot[] | null | undefined,
  localZeroed: number | boolean | null | undefined,
  opts: { nowS?: number | null } = {},
): ZeroState {
  const s = snaps ?? [];
  if (!s.length) {
    if (yes(localZeroed)) {
      const at = opts.nowS;
      return { zeroed: true, zeroedAtS: at != null && Number.isFinite(at) ? at : null, basis: 'local' };
    }
    return { zeroed: false, zeroedAtS: null, basis: no(localZeroed) ? 'local' : 'unknown' };
  }
  const c = chargeCalFromSnapshots(s, null);
  if (c.zeroed !== true) {
    // Rule 6: the newest read is a zero the board says it forced - unzeroed, and said so (the README names it).
    const newest = s.reduce((a, r) => (r.read_at >= a.read_at ? r : a));
    return { zeroed: false, zeroedAtS: null, basis: snapshotZeroForced(newest) ? 'forced' : 'snapshots' };
  }
  if (no(localZeroed) && !s.some((r) => no(r.zeroed))) return { zeroed: false, zeroedAtS: null, basis: 'local-unplaced' };
  return { zeroed: true, zeroedAtS: c.zeroedAtS ?? null, basis: 'snapshots' };
}

/**
 * The board's calibration as chargeFigure and the offset band take it: chargeCalFromSnapshots' fields, with the zero
 * (zeroed, zeroedAtS) decided by boardZeroState. With no snapshot, only the device id and the zero.
 */
export function boardChargeCal(
  snaps: readonly CalSnapshot[] | null | undefined,
  localZeroed: number | boolean | null | undefined,
  deviceId: string | null,
  opts: { nowS?: number | null } = {},
): ChargeCal {
  const s = snaps ?? [];
  const z = boardZeroState(s, localZeroed, opts);
  if (!s.length) return { deviceId, zeroed: z.zeroed, zeroedAtS: z.zeroedAtS };
  return { ...chargeCalFromSnapshots(s, deviceId), zeroed: z.zeroed, zeroedAtS: z.zeroedAtS };
}

/**
 * ⚠️ E52 (2026-12-05): NO CALLER IN THE APP. The alert pass stopped passing AlertContext.zeroed when parasitic_drain was
 * retired (the parked current cannot be measured); kept with parasitic.ts, which is kept unused. What it did:
 *
 * THE ALERTS' POINT RULE (store.ts runAlertPass -> AlertContext.zeroed -> parasitic.pointRuleSeverity): `true` lets
 * parasitic_drain accuse the car from ONE telemetry reading, on a board whose zero is credited. It has always read this
 * phone's devices.zeroed (a live pass runs after this connect's Config read wrote the flag and a snapshot together), and a
 * forced zero is a zero in that flag (written from the raw cfg.zeroed). It must not accuse a car from a zero the board
 * says was forced - one that "may hold real current" (OPEN_WORK E38, review 119-1) - so the flag is refused when the fleet's
 * calibration for the board (boardChargeCal) says its newest zero is forced. Otherwise unchanged: NULL stays null (never
 * read), a 0 stays false, a 1 stays true. The wider side.
 */
export function pointRuleZeroed(
  localZeroed: number | boolean | null | undefined, cal: { zeroForced?: boolean | null } | null | undefined,
): boolean | null {
  if (localZeroed == null) return null;
  return yes(localZeroed) && cal?.zeroForced !== true;
}
