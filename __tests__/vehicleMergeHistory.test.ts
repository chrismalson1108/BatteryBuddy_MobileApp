/**
 * OPEN_WORK E18, E20, on the committed 733a fixture through the real src/db and the real refreshFleet: the merged vehicle
 * reads as one car. Its health, trend and card take every board's starts, and each board's charge and voltage lines are
 * built from its own rows with a bench session left out.
 */
import { EOL_WITHHELD_HEALTH } from '../src/state/fleetHealth';
import { loadStore, type StoreHarness } from '../test-utils/storeHarness';
import { fixtureClockS, seedFixture } from '../test-utils/fixtureDb';

jest.setTimeout(180_000);

const NAME = '441d644f733a_20260929_20261020';
const BOARD = '441d644f733a';

let h: StoreHarness | null = null;
afterEach(async () => { await h?.dispose(); h = null; jest.restoreAllMocks(); });

// Plain require: loadStore resets the module registry, so this is the same src/db the harness seeded.
const loader = () => require('../src/lib/earlierBoardHistory') as typeof import('../src/lib/earlierBoardHistory');

async function merged() {
  const nowS = fixtureClockS(NAME);
  jest.spyOn(Date, 'now').mockReturnValue(nowS * 1000);
  h = loadStore();
  const s = await seedFixture(h, NAME);
  const target = await h.DB.createVehicle({ name: 'New car' });
  await h.DB.createBattery({ vehicle_id: target, chemistry: 0, rated_cca: 640, rated_ah: 50, installed_at: nowS - 400 * 86400 });
  await h.DB.upsertDevice({ device_id: 'cccccccccccc', vehicle_id: target, transport: 'ble', last_seen_at: nowS });
  await h.useApp.getState().refreshFleet();
  const before = h.useApp.getState().fleet.find((f) => f.vehicle.id === s.vehicleId)!;
  await h.DB.setVehicleMergedInto(s.vehicleId, target);
  await h.useApp.getState().refreshFleet();
  const after = h.useApp.getState().fleet.find((f) => f.vehicle.id === target)!;
  const [board] = await h.DB.earlierBoardsForVehicle(target);
  return { s, target, nowS, before, after, board, DB: h.DB };
}

describe('an earlier monitor\'s charts', () => {
  it('reach the fleet, and the old vehicle leaves it', async () => {
    const { after, board, s } = await merged();
    expect(board.deviceId).toBe(BOARD);
    expect(after.earlierBoards?.map((b) => b.deviceId)).toEqual([BOARD]);
    expect(h!.useApp.getState().fleet.some((f) => f.vehicle.id === s.vehicleId)).toBe(false);
  });

  it('charge and voltage are built over its whole span from its own rows', async () => {
    const { board, nowS } = await merged();
    const out = await loader().loadEarlierHistory(board, nowS);
    expect(out.deviceId).toBe(BOARD);
    expect(out.terminal.length).toBeGreaterThan(100);
    expect(out.soc.counted.length).toBeGreaterThan(50);
    expect(Math.min(...out.terminal.map((p) => p.t))).toBeLessThan(board.firstCrankS + 2 * 86400);
  });

  it('a bench session leaves the voltage chart, and is built once for the same rows', async () => {
    const { board, nowS, DB } = await merged();
    const m = loader();
    const first = await m.loadEarlierHistory(board, nowS);
    expect(await m.loadEarlierHistory(board, nowS)).toBe(first);
    const mid = first.terminal[Math.floor(first.terminal.length / 2)].t;
    await DB.upsertAnnotation({
      id: `${BOARD}:BENCH:${mid}`, device_id: BOARD, kind: 'BENCH', from_s: mid, to_s: mid + 3599, source: 'owner', detector: null,
      detector_version: null, params: null, note: 'test', retracted_at: null, created_at: nowS, updated_at: nowS,
    } as any);
    const out = await m.loadEarlierHistory(board, nowS);
    expect(out).not.toBe(first);
    expect(out.terminal.some((p) => p.t === mid)).toBe(false);
    expect(out.terminal.length).toBeLessThan(first.terminal.length);
  });

  it('stops at its last start here when the board is on another car now', async () => {
    const { target, nowS, DB } = await merged();
    const elsewhere = await DB.createVehicle({ name: 'Elsewhere' });
    await DB.upsertDevice({ device_id: BOARD, vehicle_id: elsewhere, transport: 'ble' });
    const [moved] = await DB.earlierBoardsForVehicle(target);
    expect(moved.untilS).toBe(moved.lastCrankS);
    const cut = { ...moved, untilS: moved.firstCrankS + 5 * 86400 };
    const out = await loader().loadEarlierHistory(cut, nowS);
    expect(Math.max(...out.terminal.map((p) => p.t))).toBeLessThanOrEqual(cut.untilS);
    expect(Math.max(...out.soc.counted.map((p) => p.t))).toBeLessThanOrEqual(cut.untilS);
  });

  it('its starts join the live vehicle\'s health and card, with every start kept distinct', async () => {
    const { after, before } = await merged();
    expect(after.soh?.cranksSeen).toBe(before.soh?.cranksSeen);
    expect(after.soh?.resistance).toBe(before.soh?.resistance);
    const seqs = after.soh?.subsets?.all.seqs ?? [];
    expect(seqs.length).toBeGreaterThan(0);
    expect(new Set(seqs).size).toBe(seqs.length);
    expect(seqs.every((q) => q > 10_000_000)).toBe(true);
    expect(after.crankAnchors?.length).toBeGreaterThan(0);
    // E46 (PR #149, question 2): this fixture's health figure is WITHHELD (its range is wider than the Rough bar), so
    // the end-of-life card gives no verdict and says why. Before, it read "at the replace line" beside the withheld
    // figure. The pool it read is the health figure's own: every admitted start, the earlier monitor's included.
    expect(after.soh?.q?.tier).toBe('withheld');
    expect(after.eol ?? null).toBeNull();
    expect(after.eolWithheld).toBe(EOL_WITHHELD_HEALTH);
    expect(after.soh?.cranksUsable).toBeGreaterThan(20);
  });

  it('a frozen sensor\'s starts are marked and refused in the pool, as they are for a live board', async () => {
    const { after, board } = await merged();
    const { earlierBoardsMarked } = require('../src/state/fleetHealth') as typeof import('../src/state/fleetHealth');
    const { measurementRefusal, restedAnchorBefore } = require('../src/domain/sohEstimation') as typeof import('../src/domain/sohEstimation');
    const { cranks, anchors } = await earlierBoardsMarked([board]);
    const frozen = cranks.filter((c) => c.tempFrozen);
    expect(frozen.length).toBeGreaterThan(5);
    for (const c of frozen) expect(measurementRefusal(c, 0 as any, restedAnchorBefore(anchors, c.epochS))?.reason).toMatch(/temp-frozen|dq-temperature/);
    const admitted = cranks.filter((c) => measurementRefusal(c, 0 as any, restedAnchorBefore(anchors, c.epochS)) == null);
    // The pool the health figure grades (cranksUsable); the end-of-life card is withheld for this fixture (above).
    expect(after.soh?.cranksUsable).toBe(admitted.length);
    expect(admitted.some((c) => c.tempFrozen)).toBe(false);
  });

  it('a new battery on the merged car starts clean: the old battery\'s starts leave its health and card', async () => {
    const { target, DB } = await merged();
    const nowS = fixtureClockS(NAME);
    await DB.replaceBattery(target, { chemistry: 0, rated_cca: 640, rated_ah: 50, installed_at: nowS - 60 } as any);
    await h!.useApp.getState().refreshFleet();
    const f = h!.useApp.getState().fleet.find((v) => v.vehicle.id === target)!;
    expect(f.soh?.subsets?.all.seqs ?? []).toEqual([]);
    expect(f.eol ?? null).toBeNull();
  });

  it('a mark taken before a board\'s log landed does not stand once it has', async () => {
    const { board, nowS, DB } = await merged();
    const th = require('../src/lib/tempHealth');
    const { earlierBoardsMarked } = require('../src/state/fleetHealth') as typeof import('../src/state/fleetHealth');
    await earlierBoardsMarked([board]);
    const spy = jest.spyOn(th, 'markCrankContext');
    await earlierBoardsMarked([board]);
    expect(spy).not.toHaveBeenCalled();
    await DB.insertSamples(BOARD, [{ epochS: nowS - 100, volts: 12.6, amps: -0.02, tempC: 25, soc: null }] as any);
    await earlierBoardsMarked([board]);
    expect(spy).toHaveBeenCalled();
  });
});
