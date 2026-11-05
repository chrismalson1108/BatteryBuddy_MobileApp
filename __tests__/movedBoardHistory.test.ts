/**
 * Chris, 2026-11-04: restored Lukesmobile and saw nothing, with 105 starts and 100 traces in the database. Archiving was not
 * the cause: its board had been paired to another vehicle on 10-23, and the screens only followed that pairing. A vehicle
 * keeps its history whatever its board does next, and getting it back changes nothing and connects to nothing.
 * The real refreshFleet over the real src/db, on the committed 733a fixture.
 */
import { loadStore, type StoreHarness } from '../test-utils/storeHarness';
import { fixtureClockS, seedFixture } from '../test-utils/fixtureDb';
import { gaugeView } from '../src/domain/vehicleView';
import { boardOf, summaryForBoard } from '../src/state/fleetSort';

jest.setTimeout(120_000);

const NAME = '441d644f733a_20260929_20261020';
const BOARD = '441d644f733a';
const DAY = 86400;

let h: StoreHarness | null = null;
afterEach(async () => { await h?.dispose(); h = null; jest.restoreAllMocks(); });

async function moved(nowS: number) {
  jest.spyOn(Date, 'now').mockReturnValue(nowS * 1000);
  h = loadStore();
  const s = await seedFixture(h, NAME);
  await h.useApp.getState().refreshFleet();
  const before = h.useApp.getState().fleet.find((f) => f.vehicle.id === s.vehicleId)!;
  const other = await h.DB.createVehicle({ name: 'LukesmobileN16' });
  await h.DB.upsertDevice({ device_id: BOARD, vehicle_id: other, transport: 'ble' });
  return { s, before, other };
}

describe('a vehicle whose board has gone on to another one', () => {
  it('keeps its starts and its health, restored or not, and is no longer empty', async () => {
    const { s, before, other } = await moved(fixtureClockS(NAME));
    await h!.DB.archiveVehicle(other);
    await h!.DB.archiveVehicle(s.vehicleId);
    await h!.DB.unarchiveVehicle(s.vehicleId);
    await h!.useApp.getState().refreshFleet();
    const f = h!.useApp.getState().fleet.find((x) => x.vehicle.id === s.vehicleId)!;
    expect(f.movedBoard).toMatchObject({ deviceId: BOARD, movedToName: 'LukesmobileN16' });
    expect(f.soh?.cranksSeen).toBe(before.soh?.cranksSeen);
    expect(f.soh?.cranksSeen).toBeGreaterThan(50);
    expect(gaugeView(f.soh?.q).label).toBe(gaugeView(before.soh?.q).label);
    expect(gaugeView(f.soh?.q).label).toMatch(/\d+%/);
  });

  it('archive and restore change nothing: same starts, same pairing', async () => {
    const { s, other } = await moved(fixtureClockS(NAME));
    const n = (await h!.DB.listCranks(BOARD, 100_000)).length;
    await h!.DB.archiveVehicle(s.vehicleId);
    await h!.DB.unarchiveVehicle(s.vehicleId);
    expect((await h!.DB.listCranks(BOARD, 100_000)).length).toBe(n);
    expect(await h!.DB.getDeviceForVehicle(other)).toMatchObject({ device_id: BOARD, vehicle_id: other });
    expect(await h!.DB.getDeviceForVehicle(s.vehicleId)).toBeNull();
  });

  it('is history only: no board on it, no charge, and the alert pass raises nothing here from a board on another car', async () => {
    const { s } = await moved(fixtureClockS(NAME));
    await h!.useApp.getState().refreshFleet();
    const f = h!.useApp.getState().fleet.find((x) => x.vehicle.id === s.vehicleId)!;
    expect(f.device).toBeNull();
    expect(f.lastSample).toBeNull();
    expect(f.socState).toBeNull();
    const owners = h!.useApp.getState().fleet.filter((x) => x.device?.device_id === BOARD);
    expect(owners).toHaveLength(1);
    expect(owners[0].vehicle.id).not.toBe(s.vehicleId);
    await h!.store.runAlertPass();
    const raised = await h!.DB.listAlerts(false);
    expect(raised.length).toBeGreaterThan(0);                                 // the pass ran, and judged the car it is on
    expect(raised.filter((a) => a.vehicle_id === s.vehicleId)).toHaveLength(0);
  });

  it('still has a health figure long after the board left: the 45-day window closes at its last start', async () => {
    const { s, before } = await moved(fixtureClockS(NAME) + 120 * DAY);
    expect(gaugeView(before.soh?.q).label).toBe('—');   // the board still on the vehicle, 120 days on: nothing recent
    await h!.useApp.getState().refreshFleet();
    const f = h!.useApp.getState().fleet.find((x) => x.vehicle.id === s.vehicleId)!;
    expect(gaugeView(f.soh?.q).label).toMatch(/\d+%/);
  });

  it('choosing the vehicle in an export writes its board, under its own name', async () => {
    const { s, other } = await moved(fixtureClockS(NAME));
    const { gatherExportInput } = require('../src/lib/export') as typeof import('../src/lib/export');
    const { buildExport } = require('../src/domain/exportBuilder') as typeof import('../src/domain/exportBuilder');
    const sel = { vehicleIds: [s.vehicleId], kinds: ['cranks'] } as any;
    const entries = buildExport(sel, await gatherExportInput(sel, 'test'));
    const crankFile = entries.find((e) => e.name === 'cranks/fixture-733a.csv');
    expect(crankFile).toBeDefined();
    expect(Buffer.from(crankFile!.data).toString('utf8').split('\n').length).toBeGreaterThan(50);
    // It does not claim the board is still on this vehicle, and it says where this vehicle's part stops.
    const devicesCsv = Buffer.from(entries.find((e) => e.name === 'devices.csv')!.data).toString('utf8');
    expect(devicesCsv).toContain(`${BOARD},${other}`);
    const readme = Buffer.from(entries.find((e) => e.name === 'README.txt')!.data).toString('utf8');
    expect(readme).toContain(`Board ${BOARD} has gone on to another vehicle`);
  });

  it('not this case: a board still on the vehicle, a retired board, a battery with no starts', async () => {
    const { s, other } = await moved(fixtureClockS(NAME));
    expect(await h!.DB.movedBoardForVehicle(other)).toBeNull();           // on it, and its battery has no starts here
    await h!.DB.upsertDevice({ device_id: BOARD, vehicle_id: s.vehicleId, transport: 'ble' });
    expect(await h!.DB.movedBoardForVehicle(s.vehicleId)).toBeNull();     // back on it
    await h!.DB.upsertDevice({ device_id: BOARD, vehicle_id: other, transport: 'ble' });
    await h!.DB.retireDevice(BOARD, 1_793_000_000);
    expect(await h!.DB.movedBoardForVehicle(s.vehicleId)).toBeNull();     // retired: the replace flow says what that resets
    const empty = await h!.DB.createVehicle({ name: 'No starts' });
    await h!.DB.createBattery({ vehicle_id: empty, device_id: BOARD, chemistry: 0, rated_cca: 640, rated_ah: 50, installed_at: 1_790_000_000 } as any);
    expect(await h!.DB.movedBoardForVehicle(empty)).toBeNull();
  });
});

describe('whose records a vehicle reads', () => {
  const onIt = { name: 'on it', device: { device_id: 'b1' } };
  const left = { name: 'left it', device: null, movedBoard: { deviceId: 'b1' } };
  it('boardOf: the board on it, else the one it recorded on, else none', () => {
    expect(boardOf(onIt)).toBe('b1');
    expect(boardOf(left)).toBe('b1');
    expect(boardOf({ device: null })).toBeNull();
    expect(boardOf(null)).toBeNull();
  });
  it('summaryForBoard: the vehicle it is on wins, whichever comes first; the one it left still answers alone', () => {
    expect(summaryForBoard([left, onIt], 'b1')?.name).toBe('on it');
    expect(summaryForBoard([left], 'b1')?.name).toBe('left it');
    expect(summaryForBoard([left, onIt], 'b2')).toBeUndefined();
    expect(summaryForBoard([left], null)).toBeUndefined();
  });
});
