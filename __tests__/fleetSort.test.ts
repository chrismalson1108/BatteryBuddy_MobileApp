/**
 * sortFleet puts the most recently updated vehicle first (Chris, 2026-10-22) - the fleet tab used to
 * lead with worst health instead. It reads the same timestamp the card's "Updated …" caption shows
 * (syncHealth.okAt, else device.last_seen_at), so the list order always agrees with what's printed.
 */
import { sortFleet } from '../src/state/fleetSort';

type Row = { id: string; syncHealth?: { okAt: number | null } | null; device?: { last_seen_at: number | null } | null };

function row(id: string, okAt?: number | null, lastSeenAt?: number | null): Row {
  return {
    id,
    syncHealth: okAt === undefined ? null : { okAt },
    device: lastSeenAt === undefined ? null : { last_seen_at: lastSeenAt },
  };
}

test('most recently synced vehicle sorts first', () => {
  const a = row('a', 100);
  const b = row('b', 300);
  const c = row('c', 200);
  expect(sortFleet([a, b, c]).map((r) => r.id)).toEqual(['b', 'c', 'a']);
});

test('falls back to device.last_seen_at when there is no syncHealth at all', () => {
  const a = row('a', undefined, 500);
  const b = row('b', undefined, 100);
  expect(sortFleet([a, b]).map((r) => r.id)).toEqual(['a', 'b']);
});

test('syncHealth.okAt takes priority over device.last_seen_at, matching the card caption', () => {
  // b's last_seen_at is bigger, but its okAt is what the card actually prints - and it is smaller.
  const a = row('a', undefined, 500);
  const b = row('b', 100, 999);
  expect(sortFleet([a, b]).map((r) => r.id)).toEqual(['a', 'b']);
});

test('a vehicle that has never synced sorts last, not first', () => {
  const never = row('never');
  const seen = row('seen', undefined, 1);
  expect(sortFleet([never, seen]).map((r) => r.id)).toEqual(['seen', 'never']);
  expect(sortFleet([seen, never]).map((r) => r.id)).toEqual(['seen', 'never']);
});

test('ties keep their original relative order (stable sort)', () => {
  const a = row('a', 100);
  const b = row('b', 100);
  expect(sortFleet([a, b]).map((r) => r.id)).toEqual(['a', 'b']);
  expect(sortFleet([b, a]).map((r) => r.id)).toEqual(['b', 'a']);
});
