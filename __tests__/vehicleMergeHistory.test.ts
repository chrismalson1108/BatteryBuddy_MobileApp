/**
 * OPEN_WORK E18, on the committed 733a fixture through the real src/db and the real refreshFleet: an earlier monitor's
 * charts are built from its own rows, a bench session stays out of them, and the live vehicle's figures do not move.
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

  it('are built over its whole span from its own rows', async () => {
    const { board, nowS, DB } = await merged();
    const out = await loader().loadEarlierHistory(board, nowS);
    expect(out.deviceId).toBe(BOARD);
    expect(out.terminal.length).toBeGreaterThan(100);
    expect(out.soc.counted.length).toBeGreaterThan(50);
    expect(out.soh.length).toBeGreaterThan(5);
    expect(out.resistance.length).toBeGreaterThan(20);
    expect(out.resistance.every((p) => p.segment.startsWith(`${BOARD}:`))).toBe(true);
    expect(out.restedDays).toBeGreaterThan(3);
    expect(out.restedSpanDays).toBeGreaterThan(3);
    // Its first starts are on the charts: the window opens at the board's first start, not 30 days back.
    const first = Math.min(...out.resistance.map((p) => p.t));
    expect(first).toBeLessThan(board.firstCrankS + 7 * 86400);
    expect((await DB.listCranks(BOARD, 1000)).length).toBeGreaterThan(50);
  });

  it('a frozen sensor\'s starts are counted out, not corrected with it', async () => {
    const { board, nowS } = await merged();
    const out = await loader().loadEarlierHistory(board, nowS);
    expect(out.frozenLeftOut).toBeGreaterThan(0);
    const frozenFrom = 1792300000;
    expect(out.resistance.filter((p) => p.t > frozenFrom).length).toBe(0);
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

  it('do not touch the live vehicle\'s figures', async () => {
    const { after } = await merged();
    expect(after.soh?.cranksSeen ?? 0).toBe(0);
    expect(after.wear?.nDays ?? 0).toBe(0);
    expect(after.changeSinceStart ?? null).toBeNull();
  });
});
