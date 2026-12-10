/**
 * OPEN_WORK E40 (Chris, 2026-11-11 17:47 CST, JS 76): "Why is it being withheld now? It should always be showing the
 * latest SOC."
 *
 * The shared charge path (domain/shownCharge.ts -> socCharge.ts chargeFigureImpl), which My Vehicles and the vehicle
 * gauge both read:
 *  1. A figure whose range is wider than the Rough bar, but which HAS a number, is shown with its range beside it - E12's
 *     rule for health (vehicleView.wideFigureRange), now for charge's two resting-voltage tiers. Its tier stays Withheld
 *     with its reason, pct stays null, and nothing that gates on the tier reads it.
 *  2. A newest rest that gives NO number (a data-quality window, a temperature that was not a measurement, a qualifier
 *     that withholds it outright) gives way to the newest older rest that has one (ShownRest.prior), with its own age,
 *     and Details says why the newer one gives none.
 *  3. Nothing usable: as before ('—' with its reason).
 *  4. ⚠️ THE ALERTS STAY ON TODAY'S RULES. alertInputs.chargeAlertInputs never reads the display-only number or the
 *     older rest. Pinned on the pure function and through the real store's alert pass, each with its control.
 *
 * SYNTHETIC inputs throughout (the real-row cases are in fleetChargeMatchesVehicle.test.tsx).
 */
import { Chemistry } from '../src/device/contract';
import { chargeAlertInputs, type ChargeSummaryInputs } from '../src/domain/alertInputs';
import { evaluateAlerts, type AlertContext } from '../src/domain/alerts';
import { qualify, tierText, wideRangeDisplay, type Term } from '../src/domain/qualifier';
import { chargeFigure, type ChargeFigureArgs } from '../src/domain/estimation';
import { shownChargeFigure, type ShownChargeInputs, type ShownRest } from '../src/domain/shownCharge';
import { chargeClosedHint, gaugeView } from '../src/domain/vehicleView';
import { chargeWords } from '../src/ui/theme';
import { loadStore, type StoreHarness } from '../test-utils/storeHarness';

jest.setTimeout(300_000);
jest.mock('expo-device', () => ({ isDevice: false }));
jest.mock('react-native-ble-plx', () => ({ BleManager: jest.fn() }));

const H = 3600;
const DAY = 86400;
const NOW = 1_794_409_200;
const BOARD = '1c8f5733aa03';
const GT = 'inside a data-quality window that excludes state of charge (ground test)';
const isSoc = (kind: string) => kind === 'soc_low' || kind === 'soc_critical';
const battery = { chemistry: Chemistry.Flooded, rated_ah: 50, rated_cca: 640 };

/* ------------------------------------------------------------------ the qualifier: charge keeps a number only when asked */

describe('qualify: a charge figure withheld for width keeps its number only when its producer asks (E40)', () => {
  const wide: Term[] = [{ id: 'ocv-band', label: 'band', kind: 'bound', lo: 40, hi: 40, resolved: true }];

  test('charge_pct without showWide: withheld, no number (the counts and every other charge producer)', () => {
    const q = qualify('charge_pct', 60, wide);
    expect(q).toMatchObject({ tier: 'withheld', value: null, reason: 'the range is wider than the Rough bar' });
    expect(q.wideRangeFigure).toBeUndefined();
    expect(wideRangeDisplay(q)).toBeNull();
    expect(gaugeView(q)).toMatchObject({ label: '—', value01: null, range: null });
  });

  test('charge_pct with showWide: the tier and value stay withheld; the number and range are for display only', () => {
    const q = qualify('charge_pct', 60, wide, [], { showWide: true });
    expect(q).toMatchObject({ tier: 'withheld', value: null, lo: null, hi: null, reason: 'the range is wider than the Rough bar' });
    expect(q.wideRangeFigure).toEqual({ value: 60, lo: 20, hi: 100 });
    expect(wideRangeDisplay(q)).toEqual({ text: '≈60%', range: '20–100%' });
    expect(gaugeView(q)).toMatchObject({ label: '≈60%', value01: 0.6, range: '20–100%', tier: 'withheld', tierWord: 'Withheld' });
    // RE-PINNED (OPEN_WORK E59, Chris 2026-12-09: "I said get rid of these"): was "Shown only with its range: ...", untrue once the range left the number's side.
    expect(tierText(q)).toBe('Treat it as Rough or worse: the range is wider than the Rough bar.');
  });

  test('showWide never keeps a number withheld for any other reason (a withholding cap)', () => {
    const q = qualify('charge_pct', 60, [{ ...wide[0], lo: 1, hi: 1 }], ['fault-in-window'], { showWide: true });
    expect(q.tier).toBe('withheld');
    expect(q.wideRangeFigure).toBeUndefined();
  });

  test('health_pct is unchanged (E12): it keeps its number without being asked, and its own sentence', () => {
    const q = qualify('health_pct', 60, wide);
    expect(q.wideRangeFigure).toEqual({ value: 60, lo: 20, hi: 100 });
    expect(tierText(q)).toBe('An estimate: what a new battery reads has not been measured. Treat it as Rough or worse.');
  });
});

/* ------------------------------------------------------------------ chargeFigure: which figure, in which words */

describe('chargeFigure (E40): a number past the Rough bar, and an older rest when the newest gives none', () => {
  const rest = (over: Partial<NonNullable<ChargeFigureArgs['lastRest']>> = {}): NonNullable<ChargeFigureArgs['lastRest']> => ({
    volts: 12.62, tempC: 20, tempValid: true, ageS: 2 * H, restedS: 16 * H, drivenSince: true, excluded: null, ...over,
  });
  const prior = { volts: 12.5, tempC: 20, tempValid: true, ageS: 23 * H, restedS: 16 * H, drivenSince: true };
  const args = (over: Partial<ChargeFigureArgs>): ChargeFigureArgs => ({
    socState: null, reading: null, lastRest: null, chemistry: Chemistry.Flooded, nowS: NOW, battery, cal: { deviceId: BOARD }, ...over,
  });
  // A parked reading 2 h after the engine stopped: the settling bound puts its range past the Rough bar.
  const parked2h = { reading: { epochS: NOW - 60, volts: 12.55, amps: -0.03, tempC: 20, tempValid: true }, stopS: NOW - 2 * H };

  test('the voltage tier past the Rough bar: withheld, pct null, kind none, its number kept for display', () => {
    const f = chargeFigure(args(parked2h));
    expect(f).toMatchObject({ kind: 'none', pct: null, label: 'estimate, reads high · 2h after engine off' });
    expect(f.q).toMatchObject({ tier: 'withheld', reason: 'the range is wider than the Rough bar' });
    expect(f.q.wideRangeFigure).toBeTruthy();
    // Its detail no longer says "Not shown": the tier sentence says it is shown with its range.
    expect(f.detail).not.toMatch(/Not shown/);
    const g = gaugeView(f.q);
    expect(g.value01).not.toBeNull();
    // RE-PINNED (OPEN_WORK E59, Chris 2026-12-09, of "40–100% · last rest, 2 days ago": "I said get rid of these"): the
    // closed line is its label alone, as a wide health figure has shown no range since E21. The range is still on the
    // figure (g.range, wideFigureRange) for "How sure is this?" and the card's Details, which the screen tests pin.
    expect(g.range).toMatch(/^\d+–\d+%$/);
    expect(chargeClosedHint(g, f, false)).toBe('estimate, reads high · 2h after engine off');
    // RE-PINNED (OPEN_WORK E56, Chris 2026-12-09: "Get rid of the wide range part"). This was
    // chargeWords(0.8, true) === 'Well charged (wide range)'. Neither screen prints words under a wide figure now (My
    // Vehicles never did); screens.smoke pins the vehicle gauge. The words themselves are unchanged.
    expect(chargeWords(0.8)).toBe('Well charged');
  });

  test('a newest rest past the Rough bar has a number: it is shown, not the older rest', () => {
    const f = chargeFigure(args({ lastRest: rest({ restedS: 5 * H, prior }) }));
    expect(f).toMatchObject({ kind: 'none', pct: null, label: 'last rest, 2 h ago · has been driven since' });
    expect(f.q.wideRangeFigure).toBeTruthy();
    expect(f.newerRest).toBeUndefined();
  });

  test('a newest rest in a data-quality window: the older rest, with its own age and tier, and why the newer gives none', () => {
    const f = chargeFigure(args({ lastRest: rest({ excluded: GT, prior }) }));
    expect(f.kind).toBe('last-rest');
    expect(f.pct).not.toBeNull();
    expect(f.q.tier).not.toBe('withheld');
    expect(f.label).toBe('last rest, 23 h ago · has been driven since');
    expect(f.newerRest).toBe(`A newer rest, 2 h ago, gives no number: it is ${GT}.`);
    expect(f.newerRestUnlocks!.length).toBeGreaterThan(0);
    // Control: no older rest - the newest's withheld wording, as before.
    const none = chargeFigure(args({ lastRest: rest({ excluded: GT }) }));
    expect(none).toMatchObject({ kind: 'none', pct: null, label: 'last rest withheld, 2 h ago' });
    expect(none.q.reason).toBe(`the last rest is ${GT}`);
  });

  test('a newest rest at a temperature that was not a measurement: the older rest, saying so', () => {
    const f = chargeFigure(args({ lastRest: rest({ tempC: null, tempValid: false, prior }) }));
    expect(f.kind).toBe('last-rest');
    expect(f.newerRest).toBe('A newer rest, 2 h ago, gives no number: its temperature was not a measurement.');
    // Control: no older rest - the D6 caption, as before.
    expect(chargeFigure(args({ lastRest: rest({ tempC: null, tempValid: false }) })).label).toBe('not computed (temperature not measured)');
  });

  test('both causes are named when the excluded rest is also at an unmeasured temperature (B5.5 round 6)', () => {
    const f = chargeFigure(args({ lastRest: rest({ excluded: GT, tempC: null, tempValid: false, prior }) }));
    expect(f.newerRest).toBe(`A newer rest, 2 h ago, gives no number: it is ${GT}, and its temperature was not a measurement.`);
  });

  test('an older rest past the Rough bar: shown with its range and age, saying why the newer gives none', () => {
    const f = chargeFigure(args({ lastRest: rest({ excluded: GT, prior: { ...prior, restedS: 2 * H } }) }));
    expect(f).toMatchObject({ kind: 'none', pct: null, label: 'last rest, 23 h ago · has been driven since' });
    expect(f.q.wideRangeFigure).toBeTruthy();
    expect(f.newerRest).toBe(`A newer rest, 2 h ago, gives no number: it is ${GT}.`);
  });

  test('NEVER for a newest rest below a resting voltage: an older figure would hide a flat battery', () => {
    const f = chargeFigure(args({ lastRest: rest({ volts: 10.6, prior }) }));
    expect(f.pct).toBeNull();
    expect(f.newerRest).toBeUndefined();
    expect(f.q.wideRangeFigure).toBeUndefined();
    expect(f.label).toBe('not measured');
  });

  test('never ahead of a parked reading with a tier (the voltage tier answers first, as before)', () => {
    const f = chargeFigure(args({
      reading: { epochS: NOW - 60, volts: 12.5, amps: -0.03, tempC: 20, tempValid: true }, stopS: NOW - 17 * H,
      lastRest: rest({ excluded: GT, prior }),
    }));
    expect(f.kind).toBe('voltage');
    expect(f.newerRest).toBeUndefined();
  });

  test('a tiered older rest is preferred to a newer parked reading past the Rough bar (a figure with a tier first)', () => {
    const f = chargeFigure(args({ ...parked2h, lastRest: rest({ excluded: GT, prior }) }));
    expect(f.kind).toBe('last-rest');
    expect(f.label).toBe('last rest, 23 h ago · has been driven since');
  });

  test('nothing usable at all: as before', () => {
    expect(chargeFigure(args({})).label).toBe('not measured');
    expect(gaugeView(chargeFigure(args({})).q)).toMatchObject({ label: '—', value01: null });
  });
});

/* ------------------------------------------------------------------ the alerts: today's rules, pure */

describe('chargeAlertInputs (E40): the alerts never read the display-only number or the older rest', () => {
  const ctx = (inputs: ReturnType<typeof chargeAlertInputs>): AlertContext => ({
    vehicleName: 'Low car', telemetry: null, socState: null, soh: null, recentCranks: [], installedAt: null, lastSeenAt: null, now: NOW, ...inputs,
  });
  const summary = (over: Partial<ShownChargeInputs>): ShownChargeInputs & ChargeSummaryInputs => ({
    socState: null, lastSample: null, lastRest: null, tempValid: true, chargeInputs: null, battery, deviceId: BOARD, ...over,
  } as ShownChargeInputs & ChargeSummaryInputs);
  // 12.10 V parked: about 31 %, under both alert lines (2 h after the stop its range, 0-50 %, is past the Rough bar).
  const lowReading = (stopAgoS: number) => summary({
    lastSample: { epoch_s: NOW - 600, volts: 12.1, amps: -0.03, temp_c: 20 },
    chargeInputs: { stop: { stopS: NOW - stopAgoS, asOfS: NOW - 600 }, board: null, cal: { deviceId: BOARD } } as never,
  });

  test('a low parked reading past the Rough bar: the screens show its number, and no soc alert is raised from it', () => {
    const s = lowReading(2 * H);
    const shown = shownChargeFigure(s, NOW);
    expect(shown.q.tier).toBe('withheld');
    expect(shown.q.wideRangeFigure!.value).toBeLessThan(35);
    expect(gaugeView(shown.q).value01).toBeLessThan(0.35);
    const inputs = chargeAlertInputs(s, NOW);
    // The card's qualifier, verbatim (alertsQualified pins that): withheld, no value and no band, so no alert rule reads
    // a number from it - the display-only one changes nothing the alerts decide.
    expect(inputs.charge).toMatchObject({ tier: 'withheld', value: null, lo: null, hi: null });
    expect(evaluateAlerts(ctx(inputs)).map((a) => a.kind).filter(isSoc)).toEqual([]);
    const { wideRangeFigure: _display, ...bare } = inputs.charge!;
    expect(evaluateAlerts(ctx(inputs))).toEqual(evaluateAlerts(ctx({ ...inputs, charge: bare })));
  });

  test('CONTROL: the same reading 17 h after the stop has a tier, and raises', () => {
    const inputs = chargeAlertInputs(lowReading(17 * H), NOW);
    expect(inputs.charge!.tier).not.toBe('withheld');
    expect(evaluateAlerts(ctx(inputs)).map((a) => a.kind).filter(isSoc).length).toBe(1);
  });

  test('E52: with the engine stop seen, the same reading moves down inside the same range - still withheld for width, still no alert', () => {
    // The settling correction (OPEN_WORK E52) takes the typical settling still to come off the value, counted from the
    // newest engine row (earliestS). It moves the number and the low edge only: the tier stays the uncorrected figure's
    // (withheld for width) and the top edge is the uncorrected one exactly, so the alert pass reads what it read before E52.
    const plain = lowReading(2 * H);
    const seen = summary({
      ...plain,
      // E52 round 3: the log quiet since the row after the engine's (quietSinceS), so the correction may apply.
      chargeInputs: {
        stop: { stopS: NOW - 2 * H, asOfS: NOW - 600, earliestS: NOW - 2 * H, quietSinceS: NOW - 2 * H + 60 }, board: null, cal: { deviceId: BOARD },
      } as never,
    });
    const a = shownChargeFigure(plain, NOW);
    const b = shownChargeFigure(seen, NOW);
    expect(a.label).toBe('estimate, reads high · 2h after engine off');
    expect(b.label).toBe('estimate, corrected for settling · 2h after engine off');
    expect(b.detail).toContain('Estimated from 12.10 V while parked, less 96 mV');
    expect(b.q.tier).toBe('withheld');
    expect(b.q.wideRangeFigure!.hi).toBe(a.q.wideRangeFigure!.hi);
    expect(b.q.wideRangeFigure!.lo).toBeLessThanOrEqual(a.q.wideRangeFigure!.lo);
    expect(b.q.wideRangeFigure!.value).toBeCloseTo(17.72, 1);
    expect(a.q.wideRangeFigure!.value).toBeCloseTo(31.46, 1);
    const inputs = chargeAlertInputs(seen, NOW);
    expect(inputs.charge).toMatchObject({ tier: 'withheld', value: null, lo: null, hi: null });
    expect(evaluateAlerts(ctx(inputs)).map((x) => x.kind).filter(isSoc)).toEqual([]);
  });

  // A settled 12.10 V rest (about 30 %, Rough, under the 50 % line), 3 days old and NOT driven since (the log has a hole
  // after it, not a drive), behind a newer rest a ground test excludes.
  const lowPrior: NonNullable<ShownRest['prior']> = { epochS: NOW - 3 * DAY, volts: 12.1, tempC: 18.85, tempValid: true, restedS: 16 * H, drivenSince: false };
  const excludedNewest = (withPrior: boolean): ShownRest => ({
    epochS: NOW - 2 * H, volts: 12.6, tempC: 20, tempValid: true, restedS: 16 * H, drivenSince: false, excluded: GT,
    ...(withPrior ? { prior: lowPrior } : {}),
  });

  test('a newest rest in a data-quality window, a low older rest not driven since: the screens show it, no soc alert', () => {
    const s = summary({ lastRest: excludedNewest(true) });
    const shown = shownChargeFigure(s, NOW);
    expect(shown.kind).toBe('last-rest');
    expect(shown.pct!).toBeLessThan(50);
    const inputs = chargeAlertInputs(s, NOW);
    // Exactly what the same summary gave before E40 (no older rest): the newest rest's withheld qualifier.
    expect(inputs).toEqual(chargeAlertInputs(summary({ lastRest: excludedNewest(false) }), NOW));
    expect(inputs.charge).toMatchObject({ tier: 'withheld', value: null, reason: `the last rest is ${GT}` });
    expect(evaluateAlerts(ctx(inputs)).map((a) => a.kind).filter(isSoc)).toEqual([]);
  });

  test('CONTROL: the same low rest as the NEWEST rest (nothing excluded after it) is a charge input and raises soc_low', () => {
    const inputs = chargeAlertInputs(summary({ lastRest: { ...lowPrior, excluded: null } }), NOW);
    expect(inputs.charge!.tier).not.toBe('withheld');
    expect(evaluateAlerts(ctx(inputs)).map((a) => a.kind)).toEqual(['soc_low']);
  });
});

/* ------------------------------------------------------------------ the alerts: the real store's alert pass */

describe('the alert pass (E40, real store and db, SYNTHETIC rows): an older rest the screens quote raises nothing', () => {
  let h: StoreHarness | null = null;
  afterEach(async () => { await h?.dispose(); h = null; jest.restoreAllMocks(); });
  const tempAt = (s: number) => +(20 + 2 * Math.sin((2 * Math.PI * s) / 86400) + ((s / 60) % 3) * 0.0625).toFixed(4);

  /**
   * A drive, then a 16 h rest relaxing to 12.10 V (about 30 %), 37-21 h ago; a 2 h hole in the log (no drive); then
   * 12 h parked at 12.60 V, 19-7 h ago, and the log stops (no reading young enough for the voltage tier). `ground`: a
   * ground test over the newer rest, so it gives no number and the screens quote the older one.
   */
  async function run(ground: boolean, newer = true) {
    jest.spyOn(Date, 'now').mockReturnValue(NOW * 1000);
    h = loadStore();
    const vid = await h.DB.createVehicle({ name: 'Low car' });
    await h.DB.createBattery({ vehicle_id: vid, chemistry: 0, rated_ah: 50, rated_cca: 640, installed_at: NOW - 400 * DAY });
    await h.DB.upsertDevice({ device_id: BOARD, vehicle_id: vid, transport: 'ble', peripheral_id: null, last_seen_at: NOW - 7 * H, firmware: '0.46.0' });
    const rows: { epochS: number; volts: number; amps: number; tempC: number; soc: null }[] = [];
    const r1 = NOW - 37 * H;
    for (let s = r1 - 20 * 60; s < r1; s += 10) rows.push({ epochS: s, volts: 14.05, amps: 12, tempC: tempAt(s) + 10, soc: null });
    for (let s = 0; s <= 16 * H; s += s < 70 * 60 ? 10 : 60) {
      rows.push({ epochS: r1 + s, volts: +(12.1 + 0.06 * Math.exp(-s / 1800)).toFixed(4), amps: -0.03, tempC: tempAt(r1 + s), soc: null });
    }
    if (newer) {
      const r2 = NOW - 19 * H;
      for (let s = 0; s <= 12 * H; s += 60) rows.push({ epochS: r2 + s, volts: 12.6, amps: -0.03, tempC: tempAt(r2 + s), soc: null });
    }
    await h.DB.insertSamples(BOARD, rows);
    if (ground) {
      const { expectedAnnotationId } = require('../src/domain/dataQuality');
      const a = { device_id: BOARD, kind: 'GROUND_TEST', from_s: NOW - 19.5 * H, source: 'owner', detector: null };
      await h.DB.upsertAnnotation({
        ...a, id: expectedAnnotationId(a), to_s: NOW - 6.5 * H, detector_version: null, params: null, note: 'E40 alert pin',
        retracted_at: null, created_at: NOW - H, updated_at: NOW - H,
      } as never);
    }
    await h.useApp.getState().refreshFleet();
    const f = h.useApp.getState().fleet.find((x) => x.vehicle.id === vid)!;
    const shown = shownChargeFigure(f, NOW);
    const inputs = chargeAlertInputs({ ...f, deviceId: BOARD }, NOW);
    await h.store.runAlertPass();
    const socAlerts = (await h.DB.listAlerts(false)).filter((a: { kind: string }) => isSoc(a.kind));
    return { f, shown, inputs, socAlerts };
  }

  test('the newer rest under a ground test: the screens show the low older rest; the alert pass raises nothing from it', async () => {
    const r = await run(true);
    // Not vacuous: the summary carries the older rest, not driven since, and the screens show it under the 50 % line.
    expect(r.f.lastRest?.excluded).toMatch(/ground test/);
    expect(r.f.lastRest?.prior).toMatchObject({ drivenSince: false, tempValid: true, volts: expect.closeTo(12.1, 1) });
    expect(r.shown.kind).toBe('last-rest');
    expect(r.shown.pct!).toBeLessThan(50);
    expect(r.shown.newerRest).toMatch(/^A newer rest, 7 h ago, gives no number: it is inside a data-quality window/);
    // ... and the alert input is the excluded newest rest's withheld qualifier: no soc alert.
    expect(r.inputs.charge).toMatchObject({ tier: 'withheld', value: null });
    expect(r.socAlerts).toEqual([]);
  });

  test('CONTROL: the same low rest with no newer rest after it raises "Low car: battery is low" through the same pass', async () => {
    const r = await run(false, false);
    expect(r.f.lastRest).toMatchObject({ drivenSince: false, excluded: null });
    expect(r.f.lastRest?.prior ?? null).toBeNull();
    expect(r.inputs.charge!.tier).not.toBe('withheld');
    expect(r.socAlerts.map((a: { kind: string }) => a.kind)).toEqual(['soc_low']);
    expect(r.socAlerts[0]).toMatchObject({ title: 'Low car: battery is low' });
  });
});
