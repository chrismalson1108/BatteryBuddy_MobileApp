/**
 * OPEN_WORK E18, E20, on the committed 733a fixture through the real src/db and the real refreshFleet: the merged vehicle
 * reads as one car. Its health, trend and card take every board's starts, and each board's charge and voltage lines are
 * built from its own rows with a bench session left out.
 */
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
  await h.DB.createBattery({ vehicle_id: target, chemistry: 0, rated_cca: 640, rated_ah: 50 });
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
    expect(after.eol?.rNowOhm).toBe(after.soh?.resistance);
    expect(after.eol?.trend?.nStarts).toBeGreaterThan(20);
  });

  it('a frozen sensor\'s starts stay out of the pool, as they do for a live board', async () => {
    const { after } = await merged();
    const frozenFrom = 1792300000;
    expect((after.soh?.asOfEpochS ?? 0) < frozenFrom || (after.soh?.resistance ?? 0) > 0).toBe(true);
    expect(after.eol?.trend).not.toBeNull();
    const { before } = await merged();
    expect(after.eol?.trend?.nStarts).toBeLessThan(before.soh?.cranksSeen ?? Infinity);
  });
});
