/**
 * Ship-gate review of #117 (OPEN_WORK E35), the Medium finding: a settled rest the car has been driven since must not
 * raise soc_low / soc_critical.
 *
 * Before #117 the fleet summary's lastRest came from a 26 h log window, so a rest days old never reached the alert
 * pass. #117 builds it the way the vehicle screen does (state/restInputs.ts loadShownLastRest, back to the drive before
 * the newest stored sample), so on a phone whose log ended days ago the summary carries a rest days old. The card and
 * the vehicle screen print its age and "has been driven since"; an alert body cannot, and an alert speaks of the
 * battery NOW. Without the guard in alertInputs.chargeAlertInputs that rest became a charge input and raised
 * "Low car: battery is low" - "Charge is ≈30% (5-45%, Rough)" - about a car that had been driven for days.
 *
 * Two layers: the pure function (every input spelled out), and the real store (a phone whose log ends 3 days ago:
 * refreshFleet's summary, then runAlertPass, then the alerts table). Each has its control: the same rest NOT driven since
 * still raises, so the guard is the drivenSince flag and nothing broader.
 */
import { Chemistry } from '../src/device/contract';
import { chargeAlertInputs, type ChargeSummaryInputs } from '../src/domain/alertInputs';
import { evaluateAlerts, type AlertContext } from '../src/domain/alerts';
import { loadStore, type StoreHarness } from '../test-utils/storeHarness';

jest.setTimeout(300_000);
jest.mock('expo-device', () => ({ isDevice: false }));
jest.mock('react-native-ble-plx', () => ({ BleManager: jest.fn() }));

const H = 3600;
const DAY = 86400;
const NOW = 1_794_409_200;
const BOARD = '1c8f5733aa02';
const isSoc = (kind: string) => kind === 'soc_low' || kind === 'soc_critical';

/* ------------------------------------------------------------------ the pure function */

describe('chargeAlertInputs: a rest the car has been driven since is no charge input', () => {
  const battery = { chemistry: Chemistry.Flooded, rated_ah: 50, rated_cca: 640 };
  // A phone with no count and no live reading (its log ended days ago): the summary's only charge source is the rest.
  const summary = (lastRest: NonNullable<ChargeSummaryInputs['lastRest']>): ChargeSummaryInputs => ({
    socState: null, lastSample: null, lastRest, tempValid: true, chargeInputs: null, battery, deviceId: BOARD,
  });
  // 12.10 V after a 16 h rest at 18.9 C: a Rough figure of about 30 % (5-45 %), under the 50 % line.
  const rest = (over: Partial<NonNullable<ChargeSummaryInputs['lastRest']>> = {}) => ({
    epochS: NOW - 3 * DAY, volts: 12.1, tempC: 18.85, restedS: 16 * H, drivenSince: false, excluded: null, ...over,
  });
  const ctx = (inputs: ReturnType<typeof chargeAlertInputs>): AlertContext => ({
    vehicleName: 'Low car', telemetry: null, socState: null, soh: null, recentCranks: [], installedAt: null, lastSeenAt: null, now: NOW, ...inputs,
  });

  test('CONTROL: the same rest, 3 days old and NOT driven since, is the charge input and raises soc_low', () => {
    const inputs = chargeAlertInputs(summary(rest()), NOW);
    expect(inputs.charge).not.toBeNull();
    expect(inputs.charge!.tier).not.toBe('withheld');
    expect(inputs.charge!.hi!).toBeLessThan(50);
    const raised = evaluateAlerts(ctx(inputs));
    expect(raised.map((a) => a.kind)).toEqual(['soc_low']);
    expect(raised[0].body).toMatch(/^Charge is ≈30% \(\d+–\d+%, Rough\)\. /);
  });

  test.each([
    ['3 days old', 3 * DAY],
    ['20 hours old', 20 * H],
    ['2 hours old', 2 * H],
  ])('a rest %s, driven since: no charge input, no soc alert', (_label, ageS) => {
    const inputs = chargeAlertInputs(summary(rest({ epochS: NOW - ageS, drivenSince: true })), NOW);
    expect(inputs.charge).toBeNull();
    expect(inputs.chargeCeiling).toBeNull();
    expect(evaluateAlerts(ctx(inputs)).map((a) => a.kind).filter(isSoc)).toEqual([]);
  });

  test('the guard is confined to the last-rest tier: a fresh parked reading on the same summary is still a charge input and still raises', () => {
    // The phone has a live reading 10 minutes old, parked 17 h after the engine stopped: chargeFigure's voltage tier (3)
    // answers before the rest (tier 4), whatever the rest has been through.
    const s: ChargeSummaryInputs = {
      ...summary(rest({ epochS: NOW - 3 * DAY, drivenSince: true })),
      lastSample: { epoch_s: NOW - 600, volts: 12.1, amps: -0.03, temp_c: 18.85 },
      chargeInputs: { stop: { stopS: NOW - 17 * H, asOfS: NOW - 600 } as never, board: null, cal: { deviceId: BOARD } } as never,
    };
    const inputs = chargeAlertInputs(s, NOW);
    expect(inputs.charge).not.toBeNull();
    expect(inputs.charge!.tier).not.toBe('withheld');
    expect(evaluateAlerts(ctx(inputs)).map((a) => a.kind)).toEqual(['soc_low']);
  });
});

/* ------------------------------------------------------------------ the real store: refreshFleet, then runAlertPass */

describe('the alert pass on a phone whose log ended days ago (real store, SYNTHETIC rows)', () => {
  let h: StoreHarness | null = null;
  afterEach(async () => { await h?.dispose(); h = null; jest.restoreAllMocks(); });

  // A smooth day-night temperature the sensor-fault detectors accept as a measurement, 20 C +- 2.
  const tempAt = (s: number) => +(20 + 2 * Math.sin((2 * Math.PI * s) / 86400) + ((s / 60) % 3) * 0.0625).toFixed(4);

  /**
   * A drive, a 16 h rest relaxing to `restV` (the shape of a real one: the last 10 h are flat to 1 mV), and - when
   * `drivenSince` - a 20-minute drive after it. The log ends there: `ageS` seconds before NOW, the phone has not synced.
   */
  async function raise(restV: number, ageS: number, drivenSince: boolean) {
    jest.spyOn(Date, 'now').mockReturnValue(NOW * 1000);
    h = loadStore();
    const vid = await h.DB.createVehicle({ name: 'Low car' });
    await h.DB.createBattery({ vehicle_id: vid, chemistry: 0, rated_ah: 50, rated_cca: 640, installed_at: NOW - 400 * DAY });
    await h.DB.upsertDevice({ device_id: BOARD, vehicle_id: vid, transport: 'ble', peripheral_id: null, last_seen_at: NOW - ageS, firmware: '0.46.0' });
    const restS = NOW - ageS - 16 * H - 22 * 60;
    const rows: { epochS: number; volts: number; amps: number; tempC: number; soc: null }[] = [];
    const drive = (fromS: number) => { for (let s = 0; s <= 20 * 60; s += 10) rows.push({ epochS: fromS + s, volts: 14.05, amps: 12, tempC: tempAt(fromS + s) + 10, soc: null }); };
    drive(restS - 20 * 60 - 10);
    for (let s = 0; s <= 16 * H; s += s < 70 * 60 ? 10 : 60) {
      rows.push({ epochS: restS + s, volts: +(restV + 0.06 * Math.exp(-s / 1800)).toFixed(4), amps: -0.03, tempC: tempAt(restS + s), soc: null });
    }
    if (drivenSince) drive(restS + 16 * H + 60);
    await h.DB.insertSamples(BOARD, rows);
    await h.useApp.getState().refreshFleet();
    const f = h.useApp.getState().fleet.find((x) => x.vehicle.id === vid)!;
    const inputs = chargeAlertInputs({ ...f, deviceId: BOARD }, NOW);
    const raised = await h.store.runAlertPass();
    const socAlerts = (await h.DB.listAlerts(false)).filter((a: { kind: string }) => isSoc(a.kind));
    return { lastRest: f.lastRest, inputs, raised, socAlerts };
  }

  test('a settled 12.10 V rest 3 days old, driven since: the summary carries it, the alert pass raises nothing from it', async () => {
    const r = await raise(12.1, 3 * DAY, true);
    // Not vacuous: the rest IS in the summary (#117: the vehicle screen's rows, not main's 26 h window) and is settled.
    expect(r.lastRest).toMatchObject({ drivenSince: true, restedS: 57_600, volts: expect.closeTo(12.1, 1) });
    expect(NOW - r.lastRest!.epochS).toBeGreaterThan(2.9 * DAY);
    // ... and it is no charge input, so no soc alert.
    expect(r.inputs.charge).toBeNull();
    expect(r.socAlerts).toEqual([]);
  });

  test('CONTROL: the same rest, nothing logged since, still raises "Low car: battery is low" through the same pass', async () => {
    const r = await raise(12.1, 3 * DAY, false);
    expect(r.lastRest).toMatchObject({ drivenSince: false });
    expect(r.inputs.charge).not.toBeNull();
    expect(r.socAlerts.map((a: { kind: string }) => a.kind)).toEqual(['soc_low']);
    expect(r.socAlerts[0]).toMatchObject({ title: 'Low car: battery is low' });
    expect(r.socAlerts[0].body).toMatch(/^Charge is ≈30% \(\d+–\d+%, Rough\)\. /);
  });
});
