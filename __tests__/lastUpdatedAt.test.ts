/**
 * "Updated 6d ago" on a car that was running (Chris, 2026-11-04). A family has several phones and several vehicles:
 * the newest reading on this phone, from whichever phone took it, is when the car was last heard from.
 */
import { lastSyncFailed, lastUpdatedAt, staleSyncLine, staleSyncShort, type FreshnessInput } from '../src/domain/syncHealth';
import { sortFleet } from '../src/state/fleetSort';

const NOW = 1_793_842_000;
const D = 86400;
type Named = FreshnessInput & { name: string };

describe('lastUpdatedAt', () => {
  it('another phone\'s reading beats this phone\'s own days-old sync', () => {
    expect(lastUpdatedAt({
      syncHealth: { okAt: NOW - 6 * D }, lastSample: { epoch_s: NOW - 900 }, device: { last_seen_at: NOW - 6 * D },
    }, NOW)).toBe(NOW - 900);
  });
  // E46 (was: "this phone's sync wins when it is the newer"). okAt is this device's own story: the phone that synced
  // over Bluetooth said "just now" while an iPad holding the same rows said "15m ago". The newest synced reading is
  // the same on every device that holds it.
  it('E46: this phone\'s own newer sync does not move "Updated": two devices holding the same rows show the same age', () => {
    const phone = { syncHealth: { okAt: NOW - 60 }, lastSample: { epoch_s: NOW - 900 }, device: { last_seen_at: NOW - 60 } };
    const ipad = { syncHealth: null, lastSample: { epoch_s: NOW - 900 }, device: { last_seen_at: NOW - 60 } };
    expect(lastUpdatedAt(phone, NOW)).toBe(NOW - 900);
    expect(lastUpdatedAt(ipad, NOW)).toBe(lastUpdatedAt(phone, NOW));
  });
  it('E46: a failed sync is still this device\'s own warning', () => {
    const h = { okAt: NOW - 3 * D, failedAt: NOW - 60 };
    expect(staleSyncShort(h, NOW, NOW - 3 * D)).toBe('Last sync failed just now');
    expect(staleSyncShort(null, NOW, NOW - 3 * D)).toBeNull();
  });
  it('last_seen_at alone is not data: a connect that then failed cannot read as fresh (audit #26)', () => {
    expect(lastUpdatedAt({ syncHealth: { okAt: NOW - 3 * D }, device: { last_seen_at: NOW - 5 } }, NOW)).toBe(NOW - 3 * D);
  });
  it('last_seen_at is the last resort for a board with nothing else', () => {
    expect(lastUpdatedAt({ syncHealth: null, lastSample: null, device: { last_seen_at: NOW - D } }, NOW)).toBe(NOW - D);
  });
  it('a board clock in the future is not evidence of anything newer', () => {
    expect(lastUpdatedAt({ syncHealth: { okAt: NOW - D }, lastSample: { epoch_s: NOW + 40 * D } }, NOW)).toBe(NOW - D);
  });
  it('nothing at all is null, and zero is nothing', () => {
    expect(lastUpdatedAt({}, NOW)).toBeNull();
    expect(lastUpdatedAt({ syncHealth: { okAt: 0 }, lastSample: { epoch_s: 0 }, device: { last_seen_at: 0 } }, NOW)).toBeNull();
  });
});

describe('a failed sync that newer data has overtaken', () => {
  const failedLongAgo = { okAt: NOW - 7 * D, failedAt: NOW - 6 * D };
  it('says nothing once another phone\'s readings are newer than the failure', () => {
    expect(lastSyncFailed(failedLongAgo, NOW - 900)).toBe(false);
    expect(staleSyncShort(failedLongAgo, NOW, NOW - 900)).toBeNull();
    expect(staleSyncLine(failedLongAgo, NOW, NOW - 900)).toBeNull();
  });
  it('still says so when nothing newer arrived', () => {
    expect(staleSyncShort(failedLongAgo, NOW)).toBe('Last sync failed 6d ago');
    expect(staleSyncLine(failedLongAgo, NOW)).toBe('Last sync failed 6d ago - data shown is from the last good sync, 7d ago.');
  });
  it('names the newest data when it is older than the failure but newer than the last good sync', () => {
    expect(staleSyncLine(failedLongAgo, NOW, NOW - 6.5 * D)).toBe('Last sync failed 6d ago - the newest data on this phone is from 6d ago.');
  });
});

describe('sortFleet', () => {
  it('orders by the same timestamp the card prints', () => {
    const quiet: Named = { name: 'quiet', syncHealth: { okAt: NOW - D } };
    const fedByAnotherPhone: Named = { name: 'fed', syncHealth: { okAt: NOW - 6 * D }, lastSample: { epoch_s: NOW - 900 } };
    const never: Named = { name: 'never', device: null };
    expect(sortFleet([quiet, never, fedByAnotherPhone], NOW).map((s) => s.name)).toEqual(['fed', 'quiet', 'never']);
  });
});
