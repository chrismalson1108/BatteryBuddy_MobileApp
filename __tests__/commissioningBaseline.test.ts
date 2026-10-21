/**
 * B4.6, the B3.3 / B3.2 hand-off (OPEN_WORK.md E4, "the commissioning baseline receives unmarked cranks"):
 * store.ts sync() handed baselineFromCranks cranks only markFrozenTemps had marked - no rest class, no
 * capture revision - so no first-cranks baseline could ever be written. It now marks them as fleetHealth does,
 * and, because the baseline is written once, takes only the cranks before the earliest undecided one.
 * SYNTHETIC rows through the real src/db (the sohFleet.test.ts scene); rule checks, not accuracy evidence.
 */
import { loadStore, type StoreHarness } from '../test-utils/storeHarness';
import { fakeRawState, FAKE_DEVICE_ID } from '../test-utils/fakeTransport';
import { decidedEarliest } from '../src/state/commissioningBaseline';

type CB = typeof import('../src/state/commissioningBaseline');
type Est = typeof import('../src/domain/estimation');
type Health = typeof import('../src/lib/tempHealth');

let h: StoreHarness;
let cb: CB;
let est: Est;
let health: Health;
beforeEach(() => {
  h = loadStore();
  // The same module registry as h.DB (loadStore reset it).
  cb = require('../src/state/commissioningBaseline');
  est = require('../src/domain/estimation');
  health = require('../src/lib/tempHealth');
});
afterEach(async () => { await h.dispose(); });

const NOW = Math.floor(Date.now() / 1000);
const DAY = 86400;
const R = 0.0055;

/**
 * `n` daily starts, the newest an hour ago, each after a park logged at 60 s (one LSB every 10 min) since the
 * previous start's 40-minute drive; the log begins 25 h before the first start, so markFrozenTemps can judge
 * every start but the newest (it needs 24 h of log on both sides, FROZEN_LOOK_S). `noLog` seqs lose the 9 h of
 * log before them (their rest cannot be judged yet); those rows are returned as `later`. Only starts 1..`logged`
 * carry any log (park or drive); the later ones are bare crank rows, left 'unknown', after the cut.
 */
async function seed(n: number, noLog: number[] = [], vRest = 12.62, logged = n) {
  const vid = await h.DB.createVehicle({ name: 'Car' });
  const bid = await h.DB.createBattery({ vehicle_id: vid, chemistry: 0, rated_cca: 640, rated_ah: 50 });
  await h.DB.upsertDevice({ device_id: FAKE_DEVICE_ID, vehicle_id: vid, transport: 'ble', peripheral_id: 'p1', firmware: '0.31.2' });
  const rows: { epochS: number; volts: number; amps: number; tempC: number; soc: null }[] = [];
  const later: typeof rows = [];
  const cranks: unknown[] = [];
  const at = (seq: number) => NOW - 3600 - (n - seq) * DAY;
  let from = at(1) - 25 * 3600;
  for (let seq = 1; seq <= n; seq++) {
    const t = at(seq);
    if (seq <= logged) for (let s = from; s < t - 60; s += 60) {
      const row = { epochS: s, volts: 12.62, amps: -0.03, tempC: 28 + (Math.floor(s / 600) % 2) * 0.0625, soc: null };
      (noLog.includes(seq) && s >= t - 9 * 3600 ? later : rows).push(row);
    }
    if (seq <= logged) for (let s = t + 60; s < t + 2400; s += 10) rows.push({ epochS: s, volts: 14.2, amps: 12, tempC: 32, soc: null });
    from = t + 2400;
    cranks.push({ seq, uptimeMs: 0, epochS: t, vRest, vMin: vRest - 600 * R, iPeak: -600, iAtVmin: -600,
      durationMs: 900, rInt: R, ccaEst: 0, tempC: 28, sampleCount: 4000, flags: 4, bucketMs: 0.256 });
  }
  await h.DB.insertSamples(FAKE_DEVICE_ID, rows);
  await h.DB.insertCranks(FAKE_DEVICE_ID, bid, cranks as never);
  await h.DB.recordEstimatorState(FAKE_DEVICE_ID, fakeRawState({ reboots: 3 }), at(1) - 2 * DAY);
  await h.DB.recordEstimatorState(FAKE_DEVICE_ID, fakeRawState({ reboots: 3 }), NOW - 60);
  return { bid, later, at };
}

describe('decidedEarliest (pure)', () => {
  const c = (seq: number, epochS: number | null, restClass?: string) => ({ seq, epochS, restClass });
  test('cuts at the earliest undecided crank, in epoch then seq order', () => {
    const xs = [c(3, 300, 'rested'), c(1, 100, 'rested'), c(2, 200, 'unknown'), c(4, 400, 'rested')];
    expect(decidedEarliest(xs).map((x) => x.seq)).toEqual([1]);
    expect(decidedEarliest(xs.filter((x) => x.seq !== 2)).map((x) => x.seq)).toEqual([1, 3, 4]);
    // A restart is decided; a missing class is not.
    expect(decidedEarliest([c(1, 100, 'restart'), c(2, 200, 'rested'), c(3, 300)]).map((x) => x.seq)).toEqual([1, 2]);
    // Same second: seq breaks the tie.
    expect(decidedEarliest([c(5, 100, 'rested'), c(4, 100, 'unknown')]).map((x) => x.seq)).toEqual([]);
  });
  test('a crank left out by markFrozenTemps (undecidedSeqs) cuts too; an undated crank cuts everything', () => {
    const xs = [c(1, 100, 'rested'), c(2, 200, 'rested'), c(3, 300, 'rested')];
    expect(decidedEarliest(xs, new Set([2])).map((x) => x.seq)).toEqual([1]);
    expect(decidedEarliest([...xs, c(9, null, 'rested')]).map((x) => x.seq)).toEqual([]);
  });
});

describe('commissioningBaseline over the real store', () => {
  test('five decided rested starts: a baseline (the unmarked list that sync() used gave none)', async () => {
    // Six starts: the newest is not yet judged for a frozen sensor (24 h of log after it), so 1-5 decide.
    const { bid } = await seed(6);
    const med = await cb.commissioningBaseline(FAKE_DEVICE_ID, { id: bid, chemistry: 0 }, null);
    expect(med).not.toBeNull();
    expect(med!).toBeCloseTo(est.resistanceAt25C_Cdr(R, 28), 9);
    // Before B4.6: markFrozenTemps only -> no restClass, segment '*' -> null.
    const unmarked = await health.markFrozenTemps(FAKE_DEVICE_ID, await h.DB.listCranksForBattery(FAKE_DEVICE_ID, bid, 200), { decidedOnly: true });
    expect(est.baselineFromCranks(unmarked, 0, 3, 5, [])).toBeNull();
  });

  test('the earliest crank\'s log is not on the phone yet: no baseline from the later five, until it arrives', async () => {
    const { bid, later } = await seed(7, [1]);
    // Cranks 2-6 are decided and rested and would make a baseline on their own; crank 1 is undecided, so none is written.
    expect(await cb.commissioningBaseline(FAKE_DEVICE_ID, { id: bid, chemistry: 0 }, null)).toBeNull();
    // The log arrives: the baseline is now decided, from the earliest five (1-5).
    await h.DB.insertSamples(FAKE_DEVICE_ID, later);
    expect(await cb.commissioningBaseline(FAKE_DEVICE_ID, { id: bid, chemistry: 0 }, null)).not.toBeNull();
  });

  test('the rested anchors carry the temperature verdict (markFrozenAnchors, as fleetHealth): a frozen one does not lift the gate', async () => {
    // Key-on vRest 12.30 V is under the 70 % SOC gate, so every start needs the log's rest before it
    // (12.62 V, preCrankLogAnchors) to count. With that rest at a measured temperature: a baseline.
    const { bid, at } = await seed(6, [], 12.30);
    expect(await cb.commissioningBaseline(FAKE_DEVICE_ID, { id: bid, chemistry: 0 }, null)).not.toBeNull();
    // The same rests under an owner TEMP_FROZEN entry (each park, up to 30 s before its start - the
    // starts themselves are not covered): each anchor is converted at no valid temperature, so the
    // gate falls back to the key-on vRest and refuses every start. Before this fix the anchors went in
    // unmarked and the baseline was written from them.
    for (let seq = 1; seq <= 6; seq++) {
      const fromS = at(seq) - 12 * 3600;
      await h.DB.upsertAnnotation({
        id: `${FAKE_DEVICE_ID}:TEMP_FROZEN:${fromS}`, device_id: FAKE_DEVICE_ID, kind: 'TEMP_FROZEN', from_s: fromS,
        to_s: at(seq) - 30, source: 'owner', detector: null, detector_version: null, params: null, note: 'test',
        retracted_at: null, created_at: NOW, updated_at: NOW,
      });
    }
    expect(await cb.commissioningBaseline(FAKE_DEVICE_ID, { id: bid, chemistry: 0 }, null)).toBeNull();
  });

  describe('more than 200 cranks (review round 6: the read was the newest 200)', () => {
    // 205 daily starts; only the earliest 12 carry a log, so the decided run is at most 1-11 (12 has no
    // log after it). The read used to be listCranksForBattery(..., 200): newest first, undated last, so
    // the undated crank and starts 1-5 fell out of view and a baseline was written from 6-10 for good.
    const N = 205;
    const LOGGED = 12;
    const blocked = async (bid: string) => cb.commissioningBaseline(FAKE_DEVICE_ID, { id: bid, chemistry: 0 }, null);

    test('control: with every earliest start decided, the baseline is written from 1-5', async () => {
      const { bid } = await seed(N, [], 12.62, LOGGED);
      expect((await h.DB.listCranksForBattery(FAKE_DEVICE_ID, bid, 100_000)).length).toBe(N);
      expect(await blocked(bid)).toBeCloseTo(est.resistanceAt25C_Cdr(R, 28), 9);
    });

    test('an undated crank anywhere in the history blocks it', async () => {
      const { bid } = await seed(N, [], 12.62, LOGGED);
      await h.DB.insertCranks(FAKE_DEVICE_ID, bid, [{ seq: N + 1, uptimeMs: 0, epochS: null, vRest: 12.62,
        vMin: 12.62 - 600 * R, iPeak: -600, iAtVmin: -600, durationMs: 900, rInt: R, ccaEst: 0, tempC: 28,
        sampleCount: 4000, flags: 4, bucketMs: 0.256 }] as never);
      // The undated row is not among the newest 200 (NULL epochs sort last), so the old read never saw it.
      expect((await h.DB.listCranksForBattery(FAKE_DEVICE_ID, bid, 200)).some((c) => c.epochS == null)).toBe(false);
      expect(await blocked(bid)).toBeNull();
    });

    test('the earliest start still undecided (its log not on the phone) blocks it', async () => {
      const { bid } = await seed(N, [1], 12.62, LOGGED);
      expect(await blocked(bid)).toBeNull();
    });

    test('a read that reaches its limit is a cut history: nothing is decided from it', async () => {
      const { bid } = await seed(6);
      const one = (await h.DB.listCranksForBattery(FAKE_DEVICE_ID, bid, 1))[0];
      const read = jest.spyOn(h.DB, 'listCranksForBattery')
        .mockResolvedValue(Array(cb.BASELINE_CRANK_READ_LIMIT).fill(one));
      const judge = jest.spyOn(health, 'markFrozenTemps');
      expect(await blocked(bid)).toBeNull();
      expect(read).toHaveBeenCalledWith(FAKE_DEVICE_ID, bid, cb.BASELINE_CRANK_READ_LIMIT);
      expect(judge).not.toHaveBeenCalled();
      read.mockRestore();
      judge.mockRestore();
      // Unmocked, the same scene (6 cranks, far under the limit) decides: the refusal is the limit, not the scene.
      expect(await blocked(bid)).not.toBeNull();
    });
  });

  test('cranks before the battery\'s start are not its own and do not cut it', async () => {
    const { bid } = await seed(7, [1]);
    const startEpoch = NOW - 3600 - 5 * DAY;   // crank 2 onwards
    expect(await cb.commissioningBaseline(FAKE_DEVICE_ID, { id: bid, chemistry: 0 }, startEpoch)).not.toBeNull();
  });
});
