/**
 * perf/smooth-screens: an open drive no longer re-reads the board's whole log on every fleet refresh.
 *
 * The store republishes `fleet` after every sync, pull and alert pass. The drive screen re-read the log, re-derived
 * every drive and rebuilt the story, route and bands each time (about 0.5 s of node time on a 5 h 43 min drive of
 * 1c8f5733cfae). It now reloads when what it reads from the fleet changes - the board's owner, battery size, zeroed
 * flag, or its newest sample (new data) - and on every refresh while the drive is still in progress.
 *
 * Ship-gate review of PR #108: the newest sample is not all it reads. An annotation, a calibration snapshot, a
 * crank, an estimator read, an older sample, a fix or a link event can land without a newer sample, and the drive
 * kept its old verdict until it was reopened. Every refresh now compares the inputs key its last load stamped
 * (lib/boardInputs.ts) and reloads on any difference.
 *
 * Real store, real src/db over the real 733a fixture; the screen is rendered with react-test-renderer.
 */
import { loadStore, type StoreHarness } from '../test-utils/storeHarness';
import { fixtureClockS, seedFixture } from '../test-utils/fixtureDb';

jest.setTimeout(300_000);
jest.mock('expo-router', () => {
  const R = require('react');
  const params: { current: Record<string, string> } = { current: {} };
  const router = { push: jest.fn(), replace: jest.fn(), back: jest.fn() };
  return {
    __params: params,
    useLocalSearchParams: () => params.current,
    useRouter: () => router,
    useNavigation: () => ({ setOptions: () => {} }),
    useFocusEffect: (cb: () => void | (() => void)) => R.useEffect(cb, [cb]),
  };
});
jest.mock('expo-location', () => ({
  getForegroundPermissionsAsync: async () => ({ status: 'granted' }),
  getBackgroundPermissionsAsync: async () => ({ status: 'granted' }),
}));
jest.mock('react-native-maps', () => ({ __esModule: true, default: () => null, Polyline: () => null, Marker: () => null }));
jest.mock('react-native-safe-area-context', () => require('react-native-safe-area-context/jest/mock').default);

const NAME = '441d644f733a_20260929_20261020';
let h: StoreHarness | null = null;
afterEach(async () => { await h?.dispose(); h = null; jest.restoreAllMocks(); });

test('a fleet republished with the same board and data does not reload the drive; new data does', async () => {
  jest.spyOn(Date, 'now').mockReturnValue(fixtureClockS(NAME) * 1000);
  h = loadStore();
  const s = await seedFixture(h, NAME);
  await h.useApp.getState().refreshFleet();
  // The screen and its renderer from the store's own module registry (loadStore resets modules).
  const React = require('react') as typeof import('react');
  const TR = require('react-test-renderer') as typeof import('react-test-renderer');
  const { deriveTrips } = require('../src/domain/trips') as typeof import('../src/domain/trips');
  const trips = deriveTrips(s.deviceId, await h.DB.listSamples(s.deviceId, 0), await h.DB.listCranks(s.deviceId, 500, null), {});
  expect(trips.length).toBeGreaterThan(0);
  require('expo-router').__params.current = { id: encodeURIComponent(trips[0].id) };
  const listSamples = jest.spyOn(h.DB, 'listSamples');
  const settle = async () => { for (let i = 0; i < 40; i++) await TR.act(async () => { await new Promise<void>((r) => setImmediate(r)); }); };

  const Trip = require('../src/app/trip/[id]').default;
  let tree!: import('react-test-renderer').ReactTestRenderer;
  await TR.act(async () => { tree = TR.create(React.createElement(Trip)); });
  await settle();
  await openDropDowns(tree);
  const reads = () => listSamples.mock.calls.filter((c) => c[1] === 0).length;   // the whole-log read
  expect(reads()).toBe(1);
  const text = () => JSON.stringify(tree.toJSON());
  expect(text()).toContain('readings. Green is charge going in');
  const before = text();

  // refreshFleet after a sync that brought nothing for this board: new objects, new array, same content.
  const fleet = h.useApp.getState().fleet;
  await TR.act(async () => { h!.useApp.setState({ fleet: fleet.map((f) => ({ ...f })) }); });
  await settle();
  expect(reads()).toBe(1);
  expect(text()).toBe(before);

  // Control: the board logged something new - the drive reloads.
  await TR.act(async () => {
    h!.useApp.setState({ fleet: fleet.map((f) => ({ ...f, lastSample: f.lastSample ? { ...f.lastSample, epoch_s: f.lastSample.epoch_s + 30 } : f.lastSample })) });
  });
  await settle();
  expect(reads()).toBe(2);
  await TR.act(async () => { tree.unmount(); });
});

/** The drive screen on `tripId`, from the store's own registry (loadStore resets modules), and what a test reads off it. */
async function mountDrive(tripId: string) {
  const React = require('react') as typeof import('react');
  const TR = require('react-test-renderer') as typeof import('react-test-renderer');
  require('expo-router').__params.current = { id: encodeURIComponent(tripId) };
  const listSamples = jest.spyOn(h!.DB, 'listSamples');
  const settle = async () => { for (let i = 0; i < 40; i++) await TR.act(async () => { await new Promise<void>((r) => setImmediate(r)); }); };
  const Trip = require('../src/app/trip/[id]').default;
  let tree!: import('react-test-renderer').ReactTestRenderer;
  await TR.act(async () => { tree = TR.create(React.createElement(Trip)); });
  await settle();
  await openDropDowns(tree);
  return {
    TR, settle,
    text: () => JSON.stringify(tree.toJSON()),
    /** Whole-log reads: one per load. */
    reads: () => listSamples.mock.calls.filter((c) => c[1] === 0).length,
    unmount: async () => { await TR.act(async () => { tree.unmount(); }); },
  };
}

/**
 * E37: the drive screen's figures, trace and caveat are under drop-downs, so a test that reads them opens every one
 * first, as the other screen tests do (test-utils/vehicleDisclosures.ts). Required here, after loadStore, so it acts on
 * the store registry's renderer.
 */
async function openDropDowns(tree: import('react-test-renderer').ReactTestRenderer) {
  const TR = require('react-test-renderer') as typeof import('react-test-renderer');
  await require('../test-utils/vehicleDisclosures').openVehicleDisclosures(tree);
  for (let i = 0; i < 10; i++) await TR.act(async () => { await new Promise<void>((r) => setImmediate(r)); });
}

/** The fixture's drives, newest first, as the screen derives them. */
async function fixtureTrips(dev: string) {
  const { deriveTrips } = require('../src/domain/trips') as typeof import('../src/domain/trips');
  return deriveTrips(dev, await h!.DB.listSamples(dev, 0), await h!.DB.listCranks(dev, 500, null), {});
}

test('an annotation or a calibration rewrite with no new sample reloads the open drive: the refusal replaces the verdict', async () => {
  jest.spyOn(Date, 'now').mockReturnValue(fixtureClockS(NAME) * 1000);
  h = loadStore();
  const s = await seedFixture(h, NAME);
  const dev = s.deviceId;
  await h.useApp.getState().refreshFleet();
  const trip = (await fixtureTrips(dev))[0];
  const m = await mountDrive(trip.id);
  const newest = () => JSON.stringify(h!.useApp.getState().fleet.map((f) => f.lastSample?.epoch_s ?? null));
  const sampleBefore = newest();
  expect(m.reads()).toBe(1);
  expect(m.text()).toContain('The alternator replaced more than the drive used');
  expect(m.text()).toContain('out by up to 795 mA either way');

  // Control: refreshFleet with nothing new for the board reloads nothing and changes nothing.
  const before = m.text();
  await m.TR.act(async () => { await h!.useApp.getState().refreshFleet(); });
  await m.settle();
  expect(m.reads()).toBe(1);
  expect(m.text()).toBe(before);

  // An INTERLEAVED annotation over the drive (the detectors write these after a cloud pull), then refreshFleet: no
  // sample came with it, so the newest sample is where it was. The verdict is refused, as on a fresh open.
  await h.DB.insertAnnotationIfAbsent({
    id: `${dev}:INTERLEAVED:${trip.startedAt - 60}`, device_id: dev, kind: 'INTERLEAVED', from_s: trip.startedAt - 60,
    to_s: trip.endedAt + 60, source: 'analysis', detector: null, detector_version: null, params: null, note: null,
    retracted_at: null, created_at: 0, updated_at: 0,
  });
  await m.TR.act(async () => { await h!.useApp.getState().refreshFleet(); });
  await m.settle();
  expect(newest()).toBe(sampleBefore);
  expect(m.reads()).toBe(2);
  expect(m.text()).toContain('No direction is read off this drive: its current was measured under a different setup.');
  expect(m.text()).not.toContain('The alternator replaced more than the drive used');

  // The newest calibration snapshot rewritten under its own read time (INSERT OR REPLACE on a same-second re-read)
  // with another shunt: the offset band in amps follows it.
  const d = await h.DB.db();
  const snaps = await h.DB.listDeviceCalibration(dev);
  await d.runAsync('UPDATE device_calibration SET shunt_micro_ohm = 200 WHERE device_id = ? AND read_at = ?', [dev, snaps[snaps.length - 1].read_at]);
  await m.TR.act(async () => { await h!.useApp.getState().refreshFleet(); });
  await m.settle();
  expect(newest()).toBe(sampleBefore);
  expect(m.reads()).toBe(3);
  expect(m.text()).toContain('out by up to 398 mA either way');
  expect(m.text()).not.toContain('795 mA');
  await m.unmount();
});

test('a drive still in progress reloads on every republish, so "in progress" ends with its time even when no data comes', async () => {
  // A drive after the fixture's last sample whose readings stop with the engine running (the phone lost the board).
  const lastS = fixtureClockS(NAME) - 600;
  const t0 = lastS + 1800;
  const rows = Array.from({ length: 61 }, (_, i) => ({ epochS: t0 + 10 * i, volts: 14.1, amps: i < 10 ? 20 : 4, tempC: 21, soc: null }));
  const endedAt = t0 + 600;
  let clockS = endedAt + 60;
  jest.spyOn(Date, 'now').mockImplementation(() => clockS * 1000);
  h = loadStore();
  const s = await seedFixture(h, NAME);
  const dev = s.deviceId;
  expect(await h.DB.insertSamples(dev, rows)).toBe(rows.length);
  await h.useApp.getState().refreshFleet();
  const trip = (await fixtureTrips(dev))[0];
  expect([trip.startedAt, trip.endedAt]).toEqual([t0, endedAt]);
  const m = await mountDrive(trip.id);
  expect(m.reads()).toBe(1);
  // E47: a neutral "In progress" on the summary, not a card (domain/driveEnd.ts).
  expect(m.text()).toContain('In progress');
  expect(m.text()).toContain('so far');

  // Five minutes on and nothing new: the same fleet republished, same rows in the database. The drive reloads
  // because it was in progress, and its end is now read as where the readings stop.
  clockS = endedAt + 400;
  const fleet = h.useApp.getState().fleet;
  await m.TR.act(async () => { h!.useApp.setState({ fleet: fleet.map((f) => ({ ...f })) }); });
  await m.settle();
  expect(m.reads()).toBe(2);
  expect(m.text()).not.toContain('In progress');
  // RE-PINNED by E47: this was the "The rest of this drive is not here yet" card; the duration now says it.
  expect(m.text()).not.toContain('The rest of this drive is not here yet');
  expect(m.text()).toContain('at least');
  expect(m.text()).toContain('Last reading');

  // No longer in progress: the next republish with nothing new is a key check, not a load.
  await m.TR.act(async () => { h!.useApp.setState({ fleet: fleet.map((f) => ({ ...f })) }); });
  await m.settle();
  expect(m.reads()).toBe(2);
  await m.unmount();
});

test("the drive's key covers its estimator reads, rollups, and the fixes and link events in the windows it read", async () => {
  jest.spyOn(Date, 'now').mockReturnValue(fixtureClockS(NAME) * 1000);
  h = loadStore();
  const s = await seedFixture(h, NAME);
  const dev = s.deviceId;
  const DB = h.DB;
  const d = await DB.db();
  const bi = require('../src/lib/boardInputs') as typeof import('../src/lib/boardInputs');
  const tr = (await fixtureTrips(dev))[1];
  const w = { fixes: [tr.startedAt - 3600, tr.endedAt + 900], links: [tr.startedAt - 60, tr.endedAt + 6 * 3600] } as const;
  const k0 = await bi.driveInputsKey(dev, w);
  expect(k0).not.toBeNull();
  expect(await bi.driveInputsKey(dev, w)).toBe(k0);

  // Outside what the drive read: a fix past its window, and a time sync (no link-event reader sees 'settime').
  await DB.recordLocation(dev, { epochS: w.fixes[1] + 10, lat: 42.3, lng: -83.7 });
  await DB.recordLinkEvent(dev, 'settime', null, tr.startedAt + 30);
  expect(await bi.driveInputsKey(dev, w)).toBe(k0);

  // Inside it, each with no new sample, changes the key.
  const hour = Math.floor(tr.startedAt / 3600) * 3600 - 30 * 86400;
  const writes: [string, () => Promise<unknown>][] = [
    ['a fix in the window', () => DB.recordLocation(dev, { epochS: tr.startedAt + 30, lat: 42.3, lng: -83.7 })],
    ['that fix rewritten under its second', () => DB.recordLocation(dev, { epochS: tr.startedAt + 30, lat: 42.31, lng: -83.7 })],
    ['a link event in the window', () => DB.recordLinkEvent(dev, 'down', null, tr.endedAt + 120)],
    ['the newest estimator read rewritten in place', () => d.runAsync(
      `UPDATE estimator_state SET park_seconds = COALESCE(park_seconds, 0) + 60
        WHERE device_id = ? AND read_at = (SELECT MAX(read_at) FROM estimator_state WHERE device_id = ?)`, [dev, dev])],
    ['an hourly rollup', () => d.runAsync(
      'INSERT OR REPLACE INTO sample_rollups (device_id,hour_s,v_max,temp_avg,n) VALUES (?,?,?,?,?)', [dev, hour, 12.7, 18, 60])],
  ];
  let prev = k0;
  for (const [what, write] of writes) {
    await write();
    const k = await bi.driveInputsKey(dev, w);
    expect([what, k != null && k !== prev]).toEqual([what, true]);
    prev = k!;
  }
});

/**
 * Holds every call of `DB[name]` whose arguments `when` picks until the returned release is called, then runs the
 * real read. The screen reads through the same module object (loadStore's registry), so this pauses its load there.
 */
function holdRead<K extends 'listSamples' | 'listLocations'>(name: K, when: (args: any[]) => boolean = () => true) {
  const real = h!.DB[name] as (...a: any[]) => Promise<any>;
  let release!: () => void;
  const gate = new Promise<void>((r) => { release = r; });
  const spy = jest.spyOn(h!.DB, name).mockImplementation((async (...a: any[]) => {
    if (when(a)) await gate;
    return real(...a);
  }) as any);
  return { release, spy };
}

/** The drive screen on `tripId`, mounted WITHOUT waiting for its load: the first frames are the point. */
async function mountDriveEarly(tripId: string) {
  const React = require('react') as typeof import('react');
  const TR = require('react-test-renderer') as typeof import('react-test-renderer');
  require('expo-router').__params.current = { id: encodeURIComponent(tripId) };
  const settle = async () => { for (let i = 0; i < 40; i++) await TR.act(async () => { await new Promise<void>((r) => setImmediate(r)); }); };
  const Trip = require('../src/app/trip/[id]').default;
  let tree!: import('react-test-renderer').ReactTestRenderer;
  await TR.act(async () => { tree = TR.create(React.createElement(Trip)); });
  return {
    TR, settle,
    text: () => JSON.stringify(tree.toJSON()),
    /** Every drop-down open (E37), once the drive is in: before, there are none. */
    open: () => openDropDowns(tree),
    unmount: async () => { await TR.act(async () => { tree.unmount(); }); },
  };
}

/** What only a loaded drive can say: any of these before its load is in is a statement the screen has not established. */
const LOADED_ONLY = [
  'no longer in the recorded history', 'Net charge', 'Current through the drive', 'No location was recorded',
  'board temperature', 'either way', 'Started', 'Electrical', 'readings. Green is charge going in',
];

test('until its first load is in, a drive says it is loading: not that it is missing, and no section without its data', async () => {
  jest.spyOn(Date, 'now').mockReturnValue(fixtureClockS(NAME) * 1000);
  h = loadStore();
  const s = await seedFixture(h, NAME);
  const dev = s.deviceId;
  await h.useApp.getState().refreshFleet();
  const trip = (await fixtureTrips(dev))[0];
  // The load held at its whole-log read (before the drive is derived), and at the route read (after it is).
  const log = holdRead('listSamples', (a) => a[1] === 0);
  const fixes = holdRead('listLocations');
  const m = await mountDriveEarly(trip.id);
  await m.settle();
  const atLog = m.text();
  expect(atLog).toContain('Loading drive…');
  for (const s of LOADED_ONLY) expect([s, atLog.includes(s)]).toEqual([s, false]);

  // The drive is derived, its bands worked out; the route, story and fixes are not in. Still nothing but loading:
  // before, this frame said "No location was recorded for this drive" and gave the caveat without its temperature.
  log.release();
  await m.settle();
  expect(log.spy.mock.calls.filter((c) => c[1] === 0)).toHaveLength(1);
  expect(fixes.spy).toHaveBeenCalledTimes(1);
  const atFixes = m.text();
  expect(atFixes).toContain('Loading drive…');
  for (const s of LOADED_ONLY) expect([s, atFixes.includes(s)]).toEqual([s, false]);

  // Every read in: the whole drive, at once.
  fixes.release();
  await m.settle();
  await m.open();
  const done = m.text();
  expect(done).not.toContain('Loading drive…');
  expect(done).not.toContain('no longer in the recorded history');
  expect(done).toContain('readings. Green is charge going in');
  expect(done).toContain('The alternator replaced more than the drive used');
  expect(done).toContain('out by up to 795 mA either way');
  await m.unmount();
});

test('a drive that is genuinely not there says so once its load is in, and not before', async () => {
  jest.spyOn(Date, 'now').mockReturnValue(fixtureClockS(NAME) * 1000);
  h = loadStore();
  const s = await seedFixture(h, NAME);
  const dev = s.deviceId;
  await h.useApp.getState().refreshFleet();
  const trips = await fixtureTrips(dev);
  const missing = `${dev}:${trips[0].startedAt + 1}`;   // no drive starts in that second
  expect(trips.some((t) => t.id === missing)).toBe(false);
  const log = holdRead('listSamples', (a) => a[1] === 0);
  const m = await mountDriveEarly(missing);
  await m.settle();
  expect(m.text()).toContain('Loading drive…');
  expect(m.text()).not.toContain('no longer in the recorded history');
  log.release();
  await m.settle();
  expect(m.text()).toContain('This drive is no longer in the recorded history.');
  expect(m.text()).not.toContain('Loading drive…');
  await m.unmount();
});

test('a RELOAD keeps the drive on screen, unchanged, until the new load is in - it never goes back to loading', async () => {
  jest.spyOn(Date, 'now').mockReturnValue(fixtureClockS(NAME) * 1000);
  h = loadStore();
  const s = await seedFixture(h, NAME);
  const dev = s.deviceId;
  await h.useApp.getState().refreshFleet();
  const trip = (await fixtureTrips(dev))[0];
  const m = await mountDrive(trip.id);
  expect(m.reads()).toBe(1);
  const before = m.text();
  expect(before).toContain('readings. Green is charge going in');

  // New data for the board (as the first test): the drive reloads, held at its route read.
  const fixes = holdRead('listLocations');
  const fleet = h.useApp.getState().fleet;
  await m.TR.act(async () => {
    h!.useApp.setState({ fleet: fleet.map((f) => ({ ...f, lastSample: f.lastSample ? { ...f.lastSample, epoch_s: f.lastSample.epoch_s + 30 } : f.lastSample })) });
  });
  await m.settle();
  expect(m.reads()).toBe(2);                 // the reload is under way...
  expect(fixes.spy).toHaveBeenCalledTimes(1);
  expect(m.text()).toBe(before);             // ...and the screen is the previous drive, exactly, not "Loading drive…"
  fixes.release();
  await m.settle();
  expect(m.text()).not.toContain('Loading drive…');
  expect(m.text()).toContain('readings. Green is charge going in');
  await m.unmount();
});
