/**
 * The connect-time Config write-back (store.ts connectInner). Firmware 0.31.1
 * reads a new install date as a battery swap and drops the old battery's Rin
 * baseline and RIN_JUMP latch, so a same-rating swap recorded while the board
 * was out of range must still reach it on the next connect.
 */
import { commissionInstalledAt, configWriteBack, type CommissionedBattery } from '../src/domain/configWriteBack';
import { encodeConfig } from '../src/device/codec';
import { fakeConfig } from '../test-utils/fakeTransport';

const OLD = 1_700_000_000;
const NEW = 1_790_000_000;
const battery = (over: Partial<CommissionedBattery> = {}): CommissionedBattery => ({
  chemistry: 0, rated_cca: 625, rated_ah: 50, installed_at: OLD, ...over,
});
const board = (over = {}) => fakeConfig({ ratedCca: 625, ratedAh: 50, installedAt: OLD, ...over });

describe('configWriteBack', () => {
  it('writes nothing when the board already agrees - the usual connect', () => {
    expect(configWriteBack(board(), battery())).toBeNull();
  });

  it('writes nothing with no battery or no rating (as before)', () => {
    expect(configWriteBack(board(), null)).toBeNull();
    expect(configWriteBack(board({ installedAt: null }), battery({ rated_cca: null, installed_at: NEW }))).toBeNull();
  });

  it('a same-rating swap recorded away from the board: the new install date goes out', () => {
    const next = configWriteBack(board(), battery({ installed_at: NEW }));
    expect(next).not.toBeNull();
    expect(next!.installedAt).toBe(NEW);
    expect(next!.ratedCca).toBe(625);
    // The bytes the board stores (Config offset 8, u32 LE).
    const b = encodeConfig(next!);
    expect(new DataView(b.buffer).getUint32(8, true)).toBe(NEW);
  });

  it('a rating change still goes out, and keeps the board\'s date when the phone has none', () => {
    const next = configWriteBack(board(), battery({ rated_cca: 700, installed_at: null }));
    expect(next).toMatchObject({ ratedCca: 700, installedAt: OLD });
  });

  it('a phone with no install date never sends one - 0/null is "unknown", not a swap', () => {
    expect(configWriteBack(board(), battery({ installed_at: null }))).toBeNull();
    expect(configWriteBack(board(), battery({ installed_at: 0 }))).toBeNull();
  });

  it('an uncommissioned board learns the date along with the rating', () => {
    const next = configWriteBack(board({ ratedCca: 0, ratedAh: 0, installedAt: null }), battery());
    expect(next).toMatchObject({ ratedCca: 625, ratedAh: 50, installedAt: OLD });
  });

  it('leaves the calibration half of the frame exactly as read', () => {
    const cfg = board({ zeroed: true, zeroTempC: 19 });
    const next = configWriteBack(cfg, battery({ installed_at: NEW }))!;
    expect({ ...next, installedAt: cfg.installedAt }).toEqual(cfg);
  });
});

describe('commissionInstalledAt - the date the board reads as "a different battery"', () => {
  const local = (y: number, m: number, d = 1, h = 12) => Math.floor(new Date(y, m, d, h, 0, 0).getTime() / 1000);
  const storedNow = local(2026, 3, 17, 9) + 37;   // a first commission stores "now", to the second

  it('editing: re-picking the month already shown keeps the stored date (no false swap)', () => {
    expect(commissionInstalledAt(local(2026, 3), { storedForThisBattery: storedNow, outgoingBattery: null })).toBe(storedNow);
  });

  it('editing: a label re-scan from the same month (local midnight on the 1st) keeps it too', () => {
    expect(commissionInstalledAt(local(2026, 3, 1, 0), { storedForThisBattery: storedNow, outgoingBattery: null })).toBe(storedNow);
  });

  it('editing: a different month is a real correction and goes through', () => {
    expect(commissionInstalledAt(local(2026, 2), { storedForThisBattery: storedNow, outgoingBattery: null })).toBe(local(2026, 2));
  });

  it('replacing in the same month as the outgoing battery: one second later, so the board sees a swap', () => {
    const outgoing = local(2026, 9);
    expect(commissionInstalledAt(local(2026, 9), { storedForThisBattery: null, outgoingBattery: outgoing })).toBe(outgoing + 1);
  });

  it('replacing with any other date: unchanged', () => {
    expect(commissionInstalledAt(storedNow + 100, { storedForThisBattery: null, outgoingBattery: local(2024, 0) })).toBe(storedNow + 100);
  });

  it('a first commission: whatever was picked', () => {
    expect(commissionInstalledAt(storedNow, { storedForThisBattery: null, outgoingBattery: null })).toBe(storedNow);
  });
});

describe('configWriteBack - a phone that has not pulled the replacement yet', () => {
  const OLD_ = 1_700_000_000;
  const NEW_ = 1_790_000_000;
  const oldBattery = { chemistry: 0, rated_cca: 625, rated_ah: 50, installed_at: OLD_ };
  it('writes NOTHING when the board holds a later date that no battery on this phone carries', () => {
    // Another phone re-commissioned the board for the new battery (700 CCA, NEW_);
    // this phone has not pulled it and still holds the old battery.
    const boardNew = fakeConfig({ ratedCca: 700, ratedAh: 60, installedAt: NEW_ });
    expect(configWriteBack(boardNew, oldBattery, false)).toBeNull();
  });
  it('DOES write when that later date is one this phone knows (a replacement dated earlier than the old battery)', () => {
    // This phone recorded a replacement away from the board; the new battery's
    // picked/scanned date is EARLIER than the retired battery's to-the-second date,
    // which the board still holds. The phone knows that date: it is not stale.
    const boardHoldsRetired = fakeConfig({ ratedCca: 625, ratedAh: 50, installedAt: NEW_ });
    const replacement = { chemistry: 0, rated_cca: 700, rated_ah: 60, installed_at: NEW_ - 5 * 86400 };
    expect(configWriteBack(boardHoldsRetired, replacement, true))
      .toMatchObject({ ratedCca: 700, ratedAh: 60, installedAt: NEW_ - 5 * 86400 });
  });
  it('still writes when the phone is ahead (the board missed the swap)', () => {
    const boardOld = fakeConfig({ ratedCca: 625, ratedAh: 50, installedAt: OLD_ });
    expect(configWriteBack(boardOld, { chemistry: 0, rated_cca: 700, rated_ah: 60, installed_at: NEW_ }, true))
      .toMatchObject({ ratedCca: 700, installedAt: NEW_ });
  });
  it('a phone with no date never blocks on the board\'s (rating write-back as before)', () => {
    const board = fakeConfig({ ratedCca: 0, ratedAh: 0, installedAt: NEW_ });
    expect(configWriteBack(board, { chemistry: 0, rated_cca: 625, rated_ah: 50, installed_at: null }, false))
      .toMatchObject({ ratedCca: 625, installedAt: NEW_ });
  });
});
