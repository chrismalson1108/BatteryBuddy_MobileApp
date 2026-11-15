/**
 * E43: the pure decisions behind the background link (src/domain/backgroundLink.ts):
 * which boards get a standing connection request, how an advertisement is
 * matched to a household board this phone has never connected to, and when a
 * parked link is let go.
 */
import {
  FLAP_MAX_LINKS, FLAP_WINDOW_MS, PARKED_REST_AFTER_MS, PARKED_REST_CAP_MS, STANDING_CAP, YIELD_AFTER_MS,
  boardForAdvert, chooseWatchTargets, flapping, parkedFrame, shouldRest, type WatchCandidate,
} from '../src/domain/backgroundLink';
import { TFlag } from '../src/device/contract';

const cand = (over: Partial<WatchCandidate> & { deviceId: string }): WatchCandidate => ({
  peripheralId: `P-${over.deviceId}`, vehicleId: `v-${over.deviceId}`, name: over.deviceId, transport: 'ble',
  retiredAt: null, vehicleDeleted: false, lastSeenAtS: null, parkedEpochS: null, ...over,
});

describe('chooseWatchTargets: every household car this phone can address', () => {
  it('every active board with a CoreBluetooth id here - driven by this phone or not - newest-used first', () => {
    const t = chooseWatchTargets([
      cand({ deviceId: 'a', lastSeenAtS: 100 }),
      cand({ deviceId: 'b', parkedEpochS: 300 }),
      cand({ deviceId: 'c', lastSeenAtS: 200 }),
    ], null);
    expect(t.map((x) => x.deviceId)).toEqual(['b', 'c', 'a']);
  });

  it('the board of the route being recorded first of all', () => {
    const t = chooseWatchTargets([cand({ deviceId: 'a', lastSeenAtS: 900 }), cand({ deviceId: 'b', lastSeenAtS: 1 })], 'b');
    expect(t[0].deviceId).toBe('b');
  });

  it('never a board with no id here, a simulated, retired or deleted one', () => {
    const t = chooseWatchTargets([
      cand({ deviceId: 'noid', peripheralId: null }),
      cand({ deviceId: 'sim', transport: 'sim' }),
      cand({ deviceId: 'old', retiredAt: 5 }),
      cand({ deviceId: 'gone', vehicleDeleted: true }),
      cand({ deviceId: 'ok' }),
    ], null);
    expect(t.map((x) => x.deviceId)).toEqual(['ok']);
  });

  it('capped at STANDING_CAP (8), the oldest-used dropped', () => {
    const many = Array.from({ length: 11 }, (_, i) => cand({ deviceId: `d${i}`, lastSeenAtS: i }));
    const t = chooseWatchTargets(many, null);
    expect(STANDING_CAP).toBe(8);
    expect(t).toHaveLength(8);
    expect(t.map((x) => x.deviceId)).not.toContain('d0');
    expect(t.map((x) => x.deviceId)).not.toContain('d2');
  });
});

describe('boardForAdvert: a household board learned from its advertised name', () => {
  const cands = [
    cand({ deviceId: '1c8f5733ce4a', peripheralId: null }),
    cand({ deviceId: '441d644f733a', peripheralId: 'known' }),
  ];
  it('BBUD-XXXX matches the one board with no id here whose device id ends in it', () => {
    expect(boardForAdvert('BBUD-CE4A', cands)?.deviceId).toBe('1c8f5733ce4a');
  });
  it('not a board this phone already has an id for, not a name that is not ours, not an ambiguous suffix', () => {
    expect(boardForAdvert('BBUD-733A', cands)).toBeNull();
    expect(boardForAdvert('Galaxy Buds', cands)).toBeNull();
    expect(boardForAdvert(null, cands)).toBeNull();
    expect(boardForAdvert('BBUD-CE4A', [...cands, cand({ deviceId: 'aaaaaaaace4a', peripheralId: null })])).toBeNull();
  });
});

describe('the battery bound', () => {
  const base = { background: true, parkedForMs: PARKED_REST_AFTER_MS, linkedForMs: 0, tracking: false, syncSettled: true, geofenceSettled: true };
  it('parked, in the background, work done, ten minutes: let go', () => {
    expect(PARKED_REST_AFTER_MS).toBe(10 * 60_000);
    expect(shouldRest(base)).toBe(true);
  });
  it('never in the foreground, never while a route records', () => {
    expect(shouldRest({ ...base, background: false, parkedForMs: 10 * PARKED_REST_CAP_MS })).toBe(false);
    expect(shouldRest({ ...base, tracking: true, parkedForMs: 10 * PARKED_REST_CAP_MS })).toBe(false);
  });
  it('not before ten minutes, not with the sync or the geofence unanswered - until the cap', () => {
    expect(shouldRest({ ...base, parkedForMs: PARKED_REST_AFTER_MS - 1 })).toBe(false);
    expect(shouldRest({ ...base, syncSettled: false })).toBe(false);
    expect(shouldRest({ ...base, geofenceSettled: false })).toBe(false);
    expect(shouldRest({ ...base, syncSettled: false, geofenceSettled: false, parkedForMs: PARKED_REST_CAP_MS })).toBe(true);
  });
  it('the cap runs on background link time since the last engine run, whatever the parked clock says (review R3)', () => {
    expect(shouldRest({ ...base, parkedForMs: 0, syncSettled: false, linkedForMs: PARKED_REST_CAP_MS })).toBe(true);
    expect(shouldRest({ ...base, parkedForMs: 0, linkedForMs: PARKED_REST_CAP_MS - 1 })).toBe(false);
    expect(shouldRest({ ...base, background: false, linkedForMs: 10 * PARKED_REST_CAP_MS })).toBe(false);
  });
  it('a parked frame: at rest, engine not running, not cranking', () => {
    expect(parkedFrame(TFlag.AT_REST)).toBe(true);
    expect(parkedFrame(TFlag.AT_REST | TFlag.CRANK_IN_PROGRESS)).toBe(false);
    expect(parkedFrame(TFlag.ENGINE_RUNNING)).toBe(false);
    expect(parkedFrame(0)).toBe(false);          // key on
  });
  it('flapping: three parked links inside half an hour', () => {
    const now = 10 * FLAP_WINDOW_MS;
    expect(FLAP_MAX_LINKS).toBe(3);
    expect(flapping([now - 1000, now - 500], now)).toBe(false);
    expect(flapping([now - 1000, now - 500, now], now)).toBe(true);
    expect(flapping([now - FLAP_WINDOW_MS - 1, now - 500, now], now)).toBe(false);
  });
  it('a bench board is let go a minute into the background', () => {
    expect(YIELD_AFTER_MS).toBe(60_000);
  });
});
