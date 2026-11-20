/**
 * E45: a route is the car's only with the car's engine behind it - on frozen production rows.
 *
 * THE BUG CHRIS SAW (2026-11-20): "I was connected to the Corolla and then I went on a drive, but the Corolla never
 * went anywhere." The link armed the Silverback Corolla's (1c8f5733ce4a) geofence at its parking spot (E42/E43); he
 * left in another vehicle; the Exit started a Corolla probation session; two fixes at >= 5 m/s confirmed it
 * (routeSession.onFix); it ended "the car stopped"; the fixes were written to location_points under ce4a, pushed,
 * pulled by every phone and exported. The board logged 12.44-12.75 V, |I| <= 0.9 A through every one.
 *
 * The fixture is the production rows (bb-read, 2026-11-20), thinned (see its _source): every fix cluster and the
 * board's log around it. Clusters are fixes no more than SESSION_GAP_S (10 min) apart; Luke's Camry 1c8f5733cfae
 * has 55 of them, as the audit counted its sessions.
 */
import fx from './fixtures/routeAttribution_2026-11-20.json';
import { CHARGING_VOLTS } from '../src/device/contract';
import {
  attributeFixes, clusterFixes, engineRuns, inKnownNotThisCar, KNOWN_NOT_THIS_CAR, retiredFromS, routeEligibility,
  sessionVerdict, type HourRow, type LogRow,
} from '../src/domain/routeAttribution';
import { buildExport, type ExportInput } from '../src/domain/exportBuilder';
import type { DqAnnotation } from '../src/domain/dataQuality';

type Board = { fixes: number[][]; log: number[][]; rawFixCount: number };
const boards = fx.boards as unknown as Record<string, Board>;
const COROLLA = '1c8f5733ce4a';
const CAMRY = '1c8f5733cfae';
const BENCH = '1c8f5733ce6a';
const RETIRED = '441d644f733a';

const timeAnns = (d: string) => (fx as any).timeAnnotations.filter((a: any) => a.device_id === d) as DqAnnotation[];
const fixesOf = (d: string) => boards[d].fixes.map(([e, lat, lng]) => ({ epoch_s: e, lat, lng }));
const logOf = (d: string): LogRow[] => boards[d].log.map(([e, v, a]) => ({ epoch_s: e, volts: v, amps: a }));
const ghostWindows = KNOWN_NOT_THIS_CAR[COROLLA];
const isGhost = (e: number) => inKnownNotThisCar(COROLLA, e);
const NOW = 1795200000;   // 2026-11-21 00:00Z, after every row

describe('the cause, reproduced: before E45 every one of these fixes was the Corolla\'s', () => {
  it('11 sessions of the Corolla\'s fixes were recorded while its own board logged it parked', () => {
    const log = logOf(COROLLA);
    expect(ghostWindows).toHaveLength(11);
    for (const [a, b] of ghostWindows) {
      const fixes = fixesOf(COROLLA).filter((f) => f.epoch_s >= a && f.epoch_s <= b);
      const rows = log.filter((r) => r.epoch_s >= a - 120 && r.epoch_s <= b + 120);
      expect(fixes.length).toBeGreaterThan(1);
      expect(rows.length).toBeGreaterThan(5);
      // The board at rest the whole time: never charging, never more than 0.9 A.
      expect(Math.max(...rows.map((r) => r.volts))).toBeLessThan(12.76);
      expect(Math.min(...rows.map((r) => r.volts))).toBeGreaterThan(12.4);
      expect(Math.max(...rows.map((r) => Math.abs(r.amps)))).toBeLessThanOrEqual(0.9);
      // ...and logging: no gap a drive could hide in.
      const es = rows.map((r) => r.epoch_s);
      expect(Math.max(...es.slice(1).map((e, i) => e - es[i]))).toBeLessThanOrEqual(130);
    }
  });

  it('every one starts at the Corolla\'s home spot, where its real drives start too', () => {
    for (const [a] of ghostWindows) {
      const first = fixesOf(COROLLA).find((f) => f.epoch_s >= a)!;
      expect(Math.abs(first.lat - 32.996)).toBeLessThan(0.004);
      expect(Math.abs(first.lng - -96.597)).toBeLessThan(0.004);
    }
  });

  it('where Chris saw it: the export wrote them as the Corolla\'s route (the read path had no filter)', () => {
    const fixes = fixesOf(COROLLA).map((f) => ({ ...f, accuracy_m: 5, speed_mps: null, altitude_m: null }));
    const csv = exportedCsv({ [COROLLA]: fixes });
    const ghostRows = csv.filter((r) => isGhost(Number(r[1])));
    expect(ghostRows.length).toBe(fixesOf(COROLLA).filter((f) => isGhost(f.epoch_s)).length);
    expect(ghostRows.length).toBeGreaterThan(300);          // thinned to <= 1 a minute; 5,464 in the database
  });
});

describe('sessionVerdict: the board\'s own log decides', () => {
  const log = logOf(COROLLA);
  const clusters = clusterFixes(fixesOf(COROLLA));

  it('alone, without the known list, finds every ghost session NOT the car\'s', () => {
    for (const [a, b] of ghostWindows) {
      const c = clusters.find((x) => x[0].epoch_s === a && x[x.length - 1].epoch_s === b);
      expect(c).toBeDefined();
      expect(sessionVerdict(a, b, log)).toBe('not-car');
    }
  });

  it('every other Corolla session is the car\'s: the 13 engine-on sessions (board >= 13.2 V) all stay', () => {
    const real = clusters.filter((c) => !isGhost(c[0].epoch_s));
    expect(real.length + ghostWindows.length).toBe(clusters.length);
    for (const c of real) {
      expect(sessionVerdict(c[0].epoch_s, c[c.length - 1].epoch_s, log)).toBe('car');
      const near = log.filter((r) => r.epoch_s >= c[0].epoch_s - 120 && r.epoch_s <= c[c.length - 1].epoch_s + 120);
      expect(Math.max(...near.map((r) => r.volts))).toBeGreaterThanOrEqual(CHARGING_VOLTS);
    }
    // The audit's 13 sessions are these, at its 15-minute session gap.
    expect(clusterFixes(real.flat(), 900)).toHaveLength(13);
  });

  it('none of Luke\'s 55 Camry sessions is "not the car": 52 are its drives, 3 engine runs too short to be a drive', () => {
    const cs = clusterFixes(fixesOf(CAMRY));
    expect(cs).toHaveLength(55);
    const camryLog = logOf(CAMRY);
    const v = cs.map((c) => sessionVerdict(c[0].epoch_s, c[c.length - 1].epoch_s, camryLog));
    expect(v.filter((x) => x === 'not-car')).toEqual([]);
    expect(v.filter((x) => x === 'car')).toHaveLength(52);
    // The other three (11-06 22:42, 11-09 00:55, 11-09 01:24Z; 1-3 fixes each) are starts the alternator came up for
    // under two minutes: the board was charging, but not for a drive. Pending: kept on read, never called a ghost.
    cs.forEach((c, i) => {
      if (v[i] !== 'pending') return;
      expect(c.length).toBeLessThanOrEqual(3);
      const near = camryLog.filter((r) => r.epoch_s >= c[0].epoch_s - 120 && r.epoch_s <= c[c.length - 1].epoch_s + 120);
      expect(Math.max(...near.map((r) => r.volts))).toBeGreaterThanOrEqual(CHARGING_VOLTS);
    });
  });

  describe('it refuses to call a session "not the car" without positive coverage', () => {
    const [a, b] = ghostWindows[8];                 // 11-18 14:24-15:37Z, 784 fixes
    const inside = log.filter((r) => r.epoch_s >= a - 1800 && r.epoch_s <= b + 1800);

    it('no log: pending', () => expect(sessionVerdict(a, b, [])).toBe('pending'));
    it('a hole wider than five minutes in the log: pending (a drive could hide in it)', () => {
      const mid = (a + b) / 2;
      expect(sessionVerdict(a, b, inside.filter((r) => Math.abs(r.epoch_s - mid) > 200))).toBe('pending');
    });
    it('the log stops before the session ends: pending', () => {
      expect(sessionVerdict(a, b, inside.filter((r) => r.epoch_s < b - 900))).toBe('pending');
    });
    it('one charging row that is not a sustained run: pending, not "car" and not "not-car"', () => {
      const blip = inside.map((r, i) => (i === Math.floor(inside.length / 2) ? { ...r, volts: 13.6 } : r));
      expect(sessionVerdict(a, b, blip)).toBe('pending');
    });
    it('a sustained run overlapping it: car', () => {
      const run = inside.map((r) => (r.epoch_s >= a + 600 && r.epoch_s <= a + 1200 ? { ...r, volts: 14.0 } : r));
      expect(sessionVerdict(a, b, run)).toBe('car');
    });
    it('pruned to hourly rollups: not-car only when every hour is summarised and never charging', () => {
      const hours = (vmax: number, n = 60): HourRow[] => {
        const out: HourRow[] = [];
        for (let h = Math.floor((a - 120) / 3600) * 3600; h <= b + 120; h += 3600) out.push({ hour_s: h, v_max: vmax, n });
        return out;
      };
      expect(sessionVerdict(a, b, [], hours(12.6))).toBe('not-car');
      expect(sessionVerdict(a, b, [], hours(13.9))).toBe('pending');
      expect(sessionVerdict(a, b, [], hours(12.6, 5))).toBe('pending');
      expect(sessionVerdict(a, b, [], hours(12.6).slice(1))).toBe('pending');
    });
  });
});

describe('attributeFixes: what every screen, the push and the export now read', () => {
  it('the Corolla: every ghost fix out, every real one kept', () => {
    const all = fixesOf(COROLLA);
    const r = attributeFixes(COROLLA, all, logOf(COROLLA));
    const ghosts = all.filter((f) => isGhost(f.epoch_s));
    expect(r.kept).toEqual(all.filter((f) => !isGhost(f.epoch_s)));
    expect(r.excluded.reduce((n, x) => n + x.fixes, 0)).toBe(ghosts.length);
    expect(r.excluded).toHaveLength(11);
    // The known list and the board's log agree: without the log, the list still takes them out.
    const noLog = attributeFixes(COROLLA, all, []);
    expect(noLog.kept).toEqual(r.kept);
    expect(noLog.excluded.every((x) => x.why === 'known')).toBe(true);
  });

  it('Luke\'s Camry: untouched, every fix kept', () => {
    const all = fixesOf(CAMRY);
    const r = attributeFixes(CAMRY, all, logOf(CAMRY), [], { retiredFromS: null, annotations: timeAnns(CAMRY) });
    expect(r.kept).toEqual(all);
    expect(r.excluded).toEqual([]);
  });

  // ⚠️ R-A1 REVIEW: this pin was "a bench board's fixes are all dropped", and it dropped a real drive. ce6a has no
  // crank_events row, yet its own log shows a 20-minute engine run on 10-29 15:38Z with 380 fixes, from its weeks
  // as the Camry's board. Bench status gates LIVE tracking only; whose a stored fix is, is the log's.
  it('the bench board ce6a: its 10-29 drive as the Camry\'s board stays (its log shows the engine); nothing of it is dropped for being a bench board', () => {
    const all = fixesOf(BENCH);
    const log = logOf(BENCH);
    const drive = all.filter((f) => f.epoch_s >= Date.UTC(2026, 9, 29, 15, 30) / 1000 && f.epoch_s <= Date.UTC(2026, 9, 29, 16, 5) / 1000);
    expect(drive.length).toBeGreaterThan(10);
    expect(sessionVerdict(drive[0].epoch_s, drive[drive.length - 1].epoch_s, log)).toBe('car');
    const r = attributeFixes(BENCH, all, log, [], { annotations: timeAnns(BENCH) });
    expect(r.kept).toEqual(expect.arrayContaining(drive));
    // Its only left-out fixes are ones its own log shows it parked through.
    for (const x of r.excluded) {
      expect(x.why).toBe('not-car');
      expect(sessionVerdict(x.fromS, x.toS, log)).toBe('not-car');
    }
  });

  it('a retired board\'s session its log shows driving is never dropped either', () => {
    const all = fixesOf(CAMRY);
    const r = attributeFixes(CAMRY, all, logOf(CAMRY), [], { retiredFromS: all[0].epoch_s });
    expect(r.kept.length).toBeGreaterThanOrEqual(all.length - 7);          // the 3 short-run clusters (pending) go
    expect(r.excluded.every((x) => x.why === 'retired')).toBe(true);
  });

  it('the retired 441d644f733a: fixes after its vehicle was archived and merged (11-05) are not a car\'s', () => {
    const dev = (fx.devices as any)[RETIRED];
    const veh = (fx.vehicles as any)[dev.vehicle_id];
    const from = retiredFromS(dev, veh);
    expect(from).toBe(veh.archived_at);
    const all = fixesOf(RETIRED);
    expect(all.every((f) => f.epoch_s >= from!)).toBe(true);
    const r = attributeFixes(RETIRED, all, [], [], { retiredFromS: from });
    expect(r.kept).toEqual([]);
    // Per session (11-09 01:24Z, 11-14 18:56Z). They are real Camry drives recorded under the retired board by a
    // phone that kept its parked spot (R-A1); its log has no row then, so nothing says they are THIS board's car's.
    expect(r.excluded.map((x) => x.why)).toEqual(['retired', 'retired']);
    expect(r.excluded.reduce((n, x) => n + x.fixes, 0)).toBe(51);
  });

  it('the export: the Corolla\'s CSV has no ghost row, and the README says how many were left out and why', () => {
    const fixes = fixesOf(COROLLA).map((f) => ({ ...f, accuracy_m: 5, speed_mps: null, altitude_m: null }));
    const a = attributeFixes(COROLLA, fixes, logOf(COROLLA));
    const { csv, readme } = exported({ [COROLLA]: a.kept }, { [COROLLA]: a.excluded });
    expect(csv.filter((r) => isGhost(Number(r[1])))).toEqual([]);
    expect(csv.length).toBe(a.kept.length);
    const n = fixes.filter((f) => isGhost(f.epoch_s)).length;
    expect(readme).toContain(`${n} stored fixes in 11 sessions are left out as not this car's`);
    expect(readme).toContain('They are kept in the database, not deleted.');
  });
});

describe('R-A1 review regressions', () => {
  const night = (fx as any).corollaNight_20261119.log.map(([e, v, a]: number[]) => ({ epoch_s: e, volts: v, amps: a })) as LogRow[];
  const RUN = engineRuns(night).find((r) => r.fromS >= Date.UTC(2026, 10, 19, 21, 50) / 1000)!;   // 21:56:55-22:08:37Z
  // A firmware <= 0.46 power-loss boot 10 min before the drive: rows stamped 40 min behind until SetTime, which the
  // phone sends ~55 min after parking; the board was off for the 30 min before the boot (the reviewer's synthetic,
  // built on the real Corolla drive).
  const B = RUN.fromS - 600, P = 1800, OFF = 2400, C = RUN.toS + OFF + 900;
  const stale = night.filter((r) => r.epoch_s < B - P || r.epoch_s >= B)
    .map((r) => (r.epoch_s >= B && r.epoch_s < C ? { ...r, epoch_s: r.epoch_s - OFF } : r))
    .sort((a, b) => a.epoch_s - b.epoch_s);
  const ann = (kind: string, from: number, to: number, params: Record<string, unknown> | null = null): DqAnnotation => ({
    id: `${COROLLA}:${kind}:${from}`, device_id: COROLLA, kind: kind as any, from_s: from, to_s: to, source: 'detector',
    detector: 'test', detector_version: 1, params, note: null, retracted_at: null, created_at: NOW, updated_at: NOW,
  });

  it('a real drive on the stale clock reads, at face value, as a parked car (the limit without an annotation) - unless its crank record is in the window', () => {
    expect(sessionVerdict(RUN.fromS, RUN.toS, night)).toBe('car');
    expect(sessionVerdict(RUN.fromS, RUN.toS, stale)).toBe('not-car');
    // R-FINAL: with the board's own crank records (the 21:56Z start is stored) it is pending instead.
    expect(sessionVerdict(RUN.fromS, RUN.toS, stale, [], [], COROLLA, (fx.starts as any)[COROLLA])).toBe('pending');
  });

  it('with the stale rows under a CLOCK_SHIFTED annotation: re-timed onto the true clock, the drive is the car\'s again', () => {
    const shifted = [ann('CLOCK_SHIFTED', B - OFF, C - OFF - 1, { offset_s: OFF })];
    expect(sessionVerdict(RUN.fromS, RUN.toS, stale, [], shifted, COROLLA)).toBe('car');
  });

  it('under an INTERLEAVED (or offset-less) annotation: the rows are a hole, so it is pending, never "not the car\'s"', () => {
    expect(sessionVerdict(RUN.fromS, RUN.toS, stale, [], [ann('INTERLEAVED', B - OFF, C - OFF - 1)], COROLLA)).toBe('pending');
    expect(sessionVerdict(RUN.fromS, RUN.toS, stale, [], [ann('CLOCK_SHIFTED', B - OFF, C - OFF - 1)], COROLLA)).toBe('pending');
    // A retracted annotation is no annotation.
    expect(sessionVerdict(RUN.fromS, RUN.toS, stale, [], [{ ...ann('INTERLEAVED', B - OFF, C - OFF - 1), retracted_at: NOW }], COROLLA))
      .toBe('not-car');
  });

  it('0 V and rail rows (USB power, an ADC reading nothing) are not a parked car', () => {
    const [a, b] = ghostWindows[8];
    const log = logOf(COROLLA);
    expect(sessionVerdict(a, b, log)).toBe('not-car');
    const usb = log.map((r) => (r.epoch_s >= a - 1800 && r.epoch_s <= b + 1800 ? { ...r, volts: 0 } : r));
    expect(sessionVerdict(a, b, usb)).toBe('pending');
    // R-FINAL CHANGED THIS PIN: it was "the 60 s cadence still brackets it with real rows -> not-car". A row the
    // evidence had to leave out means the window cannot be called parked, nor handed to the rollups instead.
    const someZero = log.map((r, i) => (r.epoch_s >= a && r.epoch_s <= b && i % 3 === 0 ? { ...r, volts: 0.004 } : r));
    expect(sessionVerdict(a, b, someZero)).toBe('pending');
    // ...and every raw row dropped is not an invitation to read the rollups (which never saw the annotations).
    const hours: HourRow[] = [];
    for (let h = Math.floor((a - 120) / 3600) * 3600; h <= b + 120; h += 3600) hours.push({ hour_s: h, v_max: 12.6, n: 60 });
    expect(sessionVerdict(a, b, [], hours)).toBe('not-car');
    expect(sessionVerdict(a, b, usb, hours)).toBe('pending');
  });

  it('R-FINAL: a dead alternator (12.x V, the battery feeding a running car at ~20 A) is never "not the car\'s"', () => {
    const [a, b] = ghostWindows[8];
    const log = logOf(COROLLA);
    const dead = log.map((r) => (r.epoch_s >= a && r.epoch_s <= b ? { ...r, volts: 12.3, amps: -20 } : r));
    expect(sessionVerdict(a, b, dead)).toBe('pending');
    // The 11 ghosts draw <= 0.9 A: still not the car's on the verdict alone.
    for (const [x, y] of ghostWindows) {
      expect(sessionVerdict(x, y, log, [], timeAnns(COROLLA), COROLLA, (fx.starts as any)[COROLLA])).toBe('not-car');
    }
  });

  it('R-FINAL: a crank record inside the window and it cannot be called parked', () => {
    const [a, b] = ghostWindows[8];
    expect(sessionVerdict(a, b, logOf(COROLLA), [], [], COROLLA, [a + 600])).toBe('pending');
    expect(sessionVerdict(a, b, logOf(COROLLA), [], [], COROLLA, [a - 3600, b + 3600])).toBe('not-car');
  });

  it('with the boards\' real clock annotations (CLOCK_SHIFTED, INTERLEAVED) the verdicts are unchanged', () => {
    for (const d of [COROLLA, CAMRY, BENCH]) {
      const plain = attributeFixes(d, fixesOf(d), logOf(d));
      const real = attributeFixes(d, fixesOf(d), logOf(d), [], { annotations: timeAnns(d) });
      expect(real.kept).toEqual(plain.kept);
    }
    expect(timeAnns(COROLLA).length + timeAnns(CAMRY).length).toBeGreaterThan(0);
  });

  it('replay (the reviewer\'s, on the frozen rows of every board): no cluster the board\'s log shows driving is ever left out', () => {
    for (const d of [COROLLA, CAMRY, BENCH, RETIRED]) {
      const dev = (fx.devices as any)[d];
      const from = retiredFromS(dev, (fx.vehicles as any)[dev.vehicle_id]);
      const r = attributeFixes(d, fixesOf(d), logOf(d), [], { retiredFromS: from, annotations: timeAnns(d) });
      const kept = new Set(r.kept.map((f) => f.epoch_s));
      for (const c of clusterFixes(fixesOf(d))) {
        if (sessionVerdict(c[0].epoch_s, c[c.length - 1].epoch_s, logOf(d), [], timeAnns(d), d) !== 'car') continue;
        expect(c.every((f) => kept.has(f.epoch_s))).toBe(true);
      }
    }
  });

  it('performance: the engine runs are derived once per call (Luke\'s scale: 57k log rows, 40k fixes)', () => {
    const base = logOf(CAMRY);
    const span = base[base.length - 1].epoch_s - base[0].epoch_s + 3600;
    const log: LogRow[] = [];
    for (let k = 0; log.length < 57_000; k++) for (const r of base) log.push({ ...r, epoch_s: r.epoch_s + k * span });
    const fx0 = fixesOf(CAMRY);
    const fixes: { epoch_s: number }[] = [];
    for (let k = 0; fixes.length < 40_000; k++) {
      for (const f of fx0) for (let j = 0; j < 4; j++) fixes.push({ epoch_s: f.epoch_s + k * span + j * 12 });
    }
    fixes.sort((a, b) => a.epoch_s - b.epoch_s);
    const t = Date.now();
    attributeFixes(CAMRY, fixes, log.slice(0, 57_000));
    expect(Date.now() - t).toBeLessThan(3000);                    // 11.1 s before (R-A1)
  });
});

describe('routeEligibility: which boards may have a geofence or a route session', () => {
  const anns = fx.benchAnnotations as unknown as DqAnnotation[];
  const elig = (d: string) => {
    const dev = (fx.devices as any)[d];
    return routeEligibility({
      device: dev, vehicle: (fx.vehicles as any)[dev.vehicle_id] ?? null,
      startEpochs: (fx.starts as any)[d], annotations: anns, nowS: NOW,
    });
  };

  it('the two cars: yes', () => {
    expect(elig(COROLLA)).toEqual({ eligible: true, why: 'car' });
    expect(elig(CAMRY)).toEqual({ eligible: true, why: 'car' });
  });

  it('the bench chamber board ce6a ("Bat test", no engine start stored, no engine run in its log since its battery went in): no - whatever its lifetime crank counter says', () => {
    expect((fx.starts as any)[BENCH]).toEqual([]);
    expect((fx.vehicles as any)[(fx.devices as any)[BENCH].vehicle_id].archived_at).toBeNull();
    expect(elig(BENCH)).toEqual({ eligible: false, why: 'never-started' });
    // The lead's rule (E45 review): an engine run in the board's own log since the battery went in also makes it a car.
    const dev = (fx.devices as any)[BENCH];
    const base = { device: dev, vehicle: (fx.vehicles as any)[dev.vehicle_id], startEpochs: [], annotations: [], nowS: NOW };
    expect(routeEligibility({ ...base, engineRunSinceInstall: true })).toEqual({ eligible: true, why: 'car' });
    // ...and a start from before the current battery went in does not.
    expect(routeEligibility({ ...base, startEpochs: [NOW - 90 * 86400], installedFromS: NOW - 3 * 86400 }).why).toBe('never-started');
    expect(routeEligibility({ ...base, startEpochs: [NOW - 86400], installedFromS: NOW - 3 * 86400 }).why).toBe('car');
  });

  it('the retired 441d644f733a (LukesmobileN16, archived and merged into Luke v2.2): no, though it has 107 starts', () => {
    expect((fx.starts as any)[RETIRED]).toHaveLength(107);
    expect(elig(RETIRED)).toEqual({ eligible: false, why: 'retired' });
  });

  it('an open BENCH annotation makes a car a bench board while it lasts (cfae was on the bench 11-05)', () => {
    const benchNow: DqAnnotation = { ...anns.find((a) => a.device_id === CAMRY)!, from_s: NOW - 3600, to_s: null };
    const dev = (fx.devices as any)[CAMRY];
    const base = { device: dev, vehicle: (fx.vehicles as any)[dev.vehicle_id], startEpochs: (fx.starts as any)[CAMRY], nowS: NOW };
    expect(routeEligibility({ ...base, annotations: [...anns, benchNow] })).toEqual({ eligible: false, why: 'bench' });
    expect(routeEligibility({ ...base, annotations: [...anns, { ...benchNow, retracted_at: NOW - 60 }] }).eligible).toBe(true);
    // A start recorded only inside a BENCH window (cfae's 11-05 bench session, as annotated) is not an engine start.
    const w = anns.find((a) => a.device_id === CAMRY && a.to_s != null && a.to_s - a.from_s > 3600)!;
    expect(routeEligibility({ ...base, startEpochs: [w.from_s + 60, w.to_s! - 60], annotations: anns }))
      .toEqual({ eligible: false, why: 'never-started' });
    expect(routeEligibility({ ...base, startEpochs: [w.from_s + 60, w.to_s! + 60], annotations: anns }).eligible).toBe(true);
  });

  it('replaced, unassigned, deleted, simulated: no; nothing on this phone to say: unknown, not a guess', () => {
    const dev = (fx.devices as any)[COROLLA];
    const veh = (fx.vehicles as any)[dev.vehicle_id];
    const base = { device: dev, vehicle: veh, startEpochs: [1], annotations: [], nowS: NOW };
    expect(routeEligibility({ ...base, device: { ...dev, replaced_at: NOW - 10 } }).why).toBe('retired');
    expect(routeEligibility({ ...base, device: { ...dev, vehicle_id: null } }).why).toBe('no-vehicle');
    expect(routeEligibility({ ...base, vehicle: { ...veh, deleted_at: NOW - 10 } }).why).toBe('retired');
    expect(routeEligibility({ ...base, vehicle: { ...veh, merged_into: 'x' } }).why).toBe('retired');
    expect(routeEligibility({ ...base, device: { ...dev, transport: 'sim' } }).why).toBe('sim');
    expect(routeEligibility({ ...base, device: null })).toEqual({ eligible: null, why: 'unknown' });
    expect(routeEligibility({ ...base, vehicle: null })).toEqual({ eligible: null, why: 'unknown' });
  });
});

/* ---- the export, as exportBuilderQualified.test.ts reads it ------------------------------------------------- */

function parseCsv(text: string): string[][] {
  return text.split('\n').filter((l) => l.length).map((l) => l.split(','));
}

function exported(
  locations: NonNullable<ExportInput['locations']>, locationsExcluded: ExportInput['locationsExcluded'] = undefined,
): { csv: string[][]; readme: string } {
  const sel = { vehicleIds: ['a948a1f9-1ff7-4514-92c9-98aa97af9d71'], kinds: ['locations'] } as any;
  const input = {
    generatedAt: new Date(NOW * 1000), appVersion: 'test',
    vehicles: [{ id: 'a948a1f9-1ff7-4514-92c9-98aa97af9d71', name: 'Silverback Corolla', created_at: 1, updated_at: 1 }],
    batteries: [], devices: [{ device_id: COROLLA, vehicle_id: 'a948a1f9-1ff7-4514-92c9-98aa97af9d71', transport: 'ble' }],
    cranks: {}, waveforms: {}, ocv: {}, samples: {}, rollups: {}, estimator: {}, locations, locationsExcluded,
    linkEvents: {}, alerts: [],
  } as unknown as ExportInput;
  const entries = buildExport(sel, input);
  const file = entries.find((e) => /^locations\/.*\.csv$/.test(e.name));
  const readme = Buffer.from(entries.find((e) => e.name === 'README.txt')!.data).toString('utf8');
  return { csv: file ? parseCsv(Buffer.from(file.data).toString('utf8')).slice(1) : [], readme };
}
const exportedCsv = (l: NonNullable<ExportInput['locations']>) => exported(l).csv;
