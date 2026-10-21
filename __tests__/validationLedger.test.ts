/**
 * The validation ledger (plan B5.1, PRE-16, D45; amendment C23): docs/VALIDATION_LEDGER.md.
 *
 * It asserts that:
 *  - rows (a)-(k) of the plan and the open items the data could not settle are all there, each with every field;
 *  - every assumption / datasheet-typical PROVENANCE entry, every entry that carries a validated box, every box
 *    dimension narrower than the B4.8 perturbation range, and every global constant the ledger holds has a row;
 *  - every test a row cites exists and registers the metrics the row cites;
 *  - a box wider than on 2026-10-20 has a "Box widenings" entry citing REAL fixtures (MANIFEST.json, never synthetic)
 *    that meet the minimum content and cover the widened range, from every device the box names (C23);
 *  - a global constant moved in its looser direction has a "Global resolutions" entry citing qualifying fixtures from
 *    two or more devices (C23: no global constant changes from a single-device fixture);
 *  - the generated block equals what render-report.mjs generates from the code and the fixtures;
 *  - the refresh procedure names scripts that exist, and nothing automated records the baseline.
 *
 * The checkers are pure functions, each shown to FAIL on a synthetic ledger or box set (labelled checker tests, not
 * data). The fixture content block is real data: IN-SAMPLE REGRESSION PINS of counts, never accuracy.
 *
 * Regenerate the generated block after an intended change: LEDGER_REGENERATE=1 npx jest __tests__/validationLedger.test.ts
 */
import { spawnSync } from 'child_process';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';

import { Chemistry } from '../src/device/contract';
import {
  BEYOND_12H_RESOLVED, BEYOND_12H_V, COUNTER_SKILL_DEMONSTRATED, CRANK_R_SIGMA, CURRENT_GAIN, EMA_LAG_V,
  HEALTH_TEMP_CURVE_FRACTION, OCV_BOX, OFFSET_BOX, OFFSET_DRIFT_FIT_CI_UPPER_UV_PER_C, OFFSET_UV, PROJECTION_RMS_V,
  PROVENANCE, PROVENANCE_IDS, RESTART_R_BIAS, SELF_CURRENT_A, SETTLING_KNOTS, SOH_BOX, UNVALIDATED_IDS,
  VALIDATED_BOX_IDS, V_GAIN, type ProvenanceId, type Range, type ValidatedBox,
} from '../src/domain/provenance';
import { CCA_DERATE, CCA_DERATE_PLAUSIBLE } from '../src/domain/sohReference';
import { keptSamples, loadFixture, readManifest } from '../test-support/backtest/load';
import { clockReliable, primaryRestsReaching } from '../test-support/backtest/rests';
import { crankVerdicts } from '../test-support/backtest/sohBacktest';
import { BOARD_OF_FIT, SPACE } from '../test-support/synth/perturb';

const ROOT = path.join(__dirname, '..');
const LEDGER = path.join(ROOT, 'docs', 'VALIDATION_LEDGER.md');
const RENDER = path.join(ROOT, 'scripts', 'backtest', 'render-report.mjs');
const node = (args: string[]) => spawnSync(process.execPath, args, { cwd: ROOT, encoding: 'utf8' });
const TMP_DIRS: string[] = [];
const tmpDir = (p: string) => { const d = fs.mkdtempSync(path.join(os.tmpdir(), p)); TMP_DIRS.push(d); return d; };
afterAll(() => { for (const d of TMP_DIRS) fs.rmSync(d, { recursive: true, force: true }); });

/* ------------------------------------------------------------------ the ledger, through the one parser */

interface LedgerRow { id: string; title: string; fields: Record<string, string>; lists: Record<string, string[] | null> }
interface LedgerEntry { key: string; from: string; to: string; fixtures: string[]; row: string; date: string }
interface Ledger { rows: LedgerRow[]; widenings: LedgerEntry[] | null; resolutions: LedgerEntry[] | null; generated: string | null }

function parseLedgerFile(file: string): Ledger {
  const r = node([RENDER, '--ledger-parse', file]);
  if (r.status !== 0) throw new Error(`render-report --ledger-parse ${file}: exit ${r.status}: ${r.stderr}`);
  return JSON.parse(r.stdout) as Ledger;
}
function parseLedgerText(md: string): { status: number | null; stderr: string; ledger: Ledger | null } {
  const dir = tmpDir('bb-ledger-');
  const f = path.join(dir, 'L.md');
  fs.writeFileSync(f, md);
  const r = node([RENDER, '--ledger-parse', f]);
  return { status: r.status, stderr: r.stderr, ledger: r.status === 0 ? (JSON.parse(r.stdout) as Ledger) : null };
}
/** LEDGER_FIELDS as render-report.mjs exports it (one list, read from the script). */
function scriptFields(): string[] {
  const r = node(['--input-type=module', '-e',
    `import(${JSON.stringify(`file://${RENDER}`)}).then((m) => process.stdout.write(JSON.stringify(m.LEDGER_FIELDS)))`]);
  if (r.status !== 0) throw new Error(r.stderr);
  return JSON.parse(r.stdout) as string[];
}

/* ------------------------------------------------------------------ boxes, the perturbation range, the baseline */

type Dim = 'tempC' | 'cca' | 'ah' | 'chem' | 'devices';
const DIMS: readonly Dim[] = ['tempC', 'cca', 'ah', 'chem', 'devices'];
const RANGE_DIMS = new Set<Dim>(['tempC', 'cca', 'ah']);
const chemName = (c: Chemistry) => Chemistry[c];

/** The named validated boxes. A new box in provenance.ts must be named here and given a baseline below. */
const BOXES: readonly (readonly [string, ValidatedBox])[] = [['OCV_BOX', OCV_BOX], ['OFFSET_BOX', OFFSET_BOX], ['SOH_BOX', SOH_BOX]];
const boxName = (b: ValidatedBox) => BOXES.find(([, x]) => x === b)?.[0] ?? null;

/**
 * B4.8's perturbation range (test-support/synth/perturb.ts SPACE): CCA 300-1000, Ah 35-110, flooded / AGM / EFB,
 * both boards' offset fits, and an ambient daily minimum of -20..30 °C with an 8-15 °C amplitude, so the ambient
 * spans -20..45 °C (the board, with heat soak, reaches about 60 °C; perturb.ts's own header).
 */
const AMBIENT_AMP_MAX_C = 15;
const PERTURB_RANGE = {
  source: 'test-support/synth/perturb.ts SPACE, BOARD_OF_FIT',
  tempC: { lo: SPACE.minC[0], hi: SPACE.minC[1] + AMBIENT_AMP_MAX_C },
  cca: { lo: SPACE.cca[0], hi: SPACE.cca[1] },
  ah: { lo: SPACE.ah[0], hi: SPACE.ah[1] },
  chem: [...SPACE.chems] as Chemistry[],
  devices: Object.values(BOARD_OF_FIT),
};

/**
 * ⚠️ THE BOXES AS VALIDATED ON 2026-10-20 (provenance.ts, C11: exactly as observed). Changing this literal is
 * changing an acceptance: a wider box goes through a "Box widenings" entry in the ledger, never through here. A
 * NARROWER live box (a tightening) is the one reason to edit it, in the same commit as the tightening, so that a
 * later re-widening goes back through the ledger. The checker tests below are built on this literal, not on the
 * live boxes, so a legitimate widening (live box wider, a qualifying ledger entry) changes no checker expectation.
 */
const D733A = '441d644f733a';
const D7402 = '441d644f7402';
const RATED = { cca: { lo: 640, hi: 640 }, ah: { lo: 50, hi: 50 }, chem: [Chemistry.Flooded] };
const BOX_BASELINE: Readonly<Record<string, ValidatedBox>> = {
  OCV_BOX: { tempC: { lo: 16, hi: 60 }, ...RATED, devices: [D733A] },
  OFFSET_BOX: { tempC: { lo: 19.8, hi: 60 }, devices: [D733A, D7402] },
  SOH_BOX: { tempC: { lo: 21, hi: 67 }, ...RATED, devices: [D733A] },
};

const dimOf = (b: ValidatedBox, d: Dim) => (b as Record<Dim, Range | readonly unknown[] | undefined>)[d];

/** Box dimensions narrower than the perturbation range (a dimension the box leaves open is not narrower). */
function narrowerDims(b: ValidatedBox, range: typeof PERTURB_RANGE): Dim[] {
  return DIMS.filter((d) => {
    const v = dimOf(b, d);
    if (v == null) return false;
    if (RANGE_DIMS.has(d)) {
      const r = v as Range;
      const p = range[d as 'tempC' | 'cca' | 'ah'];
      return r.lo > p.lo || r.hi < p.hi;
    }
    const xs = v as readonly unknown[];
    return (range[d as 'chem' | 'devices'] as readonly unknown[]).some((x) => !xs.includes(x));
  });
}

/** Dimensions wider now than in the baseline, or dropped (a dropped dimension is unconstrained). */
function widerDims(now: ValidatedBox, base: ValidatedBox): { dim: Dim; dropped: boolean }[] {
  const out: { dim: Dim; dropped: boolean }[] = [];
  for (const d of DIMS) {
    const b = dimOf(base, d);
    const n = dimOf(now, d);
    if (b == null) continue;
    if (n == null) { out.push({ dim: d, dropped: true }); continue; }
    if (RANGE_DIMS.has(d)) {
      if ((n as Range).lo < (b as Range).lo || (n as Range).hi > (b as Range).hi) out.push({ dim: d, dropped: false });
    } else if ((n as readonly unknown[]).some((x) => !(b as readonly unknown[]).includes(x))) out.push({ dim: d, dropped: false });
  }
  return out;
}

/* ------------------------------------------------------------------ fixture content (real data) */

interface FixtureContent {
  file: string; device: string; source: string;
  battery: { chem: string; chemId: number; cca: number; ah: number };
  clockReliable: boolean;
  rests12h: number; rests12hBelow10C: number;
  admittedCranks: number; cranksBelow10C: number; cranksBelow21C: number; soakedStarts0to20C: number;
  postZeroParks36h: number;
  tempSpan: Range | null;
  calibrationRows: number; zeroedRows: number; vGainNonZeroRows: number;
  meetsMinimum: boolean; missing: string[];
}

const MINIMUM = { rests12h: 10, admittedCranks: 20, postZeroParks36h: 3 } as const;
const MINIMUM_TEXT = '10 or more primary rests reaching 12 h, 20 or more admitted cranks, 3 or more parks of 36 h or more after the zero, the board temperature span recorded, a reliable clock';

function missingOf(c: Omit<FixtureContent, 'meetsMinimum' | 'missing'>): string[] {
  const m: string[] = [];
  if (!c.clockReliable) m.push('clock unreliable');
  if (c.rests12h < MINIMUM.rests12h) m.push(`${c.rests12h} of ${MINIMUM.rests12h} rests reaching 12 h`);
  if (c.admittedCranks < MINIMUM.admittedCranks) m.push(`${c.admittedCranks} of ${MINIMUM.admittedCranks} admitted cranks`);
  if (c.postZeroParks36h < MINIMUM.postZeroParks36h) m.push(`${c.postZeroParks36h} of ${MINIMUM.postZeroParks36h} post-zero 36 h parks`);
  if (!c.tempSpan) m.push('no board temperature span');
  return m;
}
const r2 = (x: number) => Math.round(x * 100) / 100;

/** The minimum-content counts of one manifest fixture, from the backtest harness. */
function fixtureContent(file: string): FixtureContent {
  const fx = loadFixture(file);
  const h = fx.header;
  const r12 = primaryRestsReaching(fx, 12);
  const tempNear = (rows: readonly { epoch_s: number; tempValidC: number | null }[], t: number): number | null => {
    let best: number | null = null;
    let bd = Infinity;
    for (const r of rows) {
      const d = Math.abs(r.epoch_s - t);
      if (d <= 600 && r.tempValidC != null && Number.isFinite(r.tempValidC) && d < bd) { bd = d; best = r.tempValidC; }
    }
    return best;
  };
  const rests12hBelow10C = r12.filter((r) => { const t = tempNear(r.rows, r.engineStopS! + 12 * 3600); return t != null && t < 10; }).length;
  const bySeq = new Map(fx.cranks.map((c) => [c.seq, c]));
  const admitted = crankVerdicts(fx).filter((v) => !v.refusal).map((v) => bySeq.get(v.seq)!);
  const tOf = (c: (typeof admitted)[number]) => (c.tempC != null && Number.isFinite(c.tempC) ? c.tempC : null);
  const zeroAts = fx.calibration.filter((c) => c.zeroed).map((c) => c.read_at);
  const zeroAt = zeroAts.length ? Math.min(...zeroAts) : null;
  let lo = Infinity;
  let hi = -Infinity;
  for (const s of keptSamples(fx)) {
    if (s.temp_c == null || !Number.isFinite(s.temp_c)) continue;
    if (s.temp_c < lo) lo = s.temp_c;
    if (s.temp_c > hi) hi = s.temp_c;
  }
  const base = {
    file: fx.name, device: h.device, source: h.source,
    battery: { chem: chemName(h.battery.chemistry), chemId: h.battery.chemistry, cca: h.battery.rated_cca, ah: h.battery.rated_ah },
    clockReliable: clockReliable(fx),
    rests12h: r12.length, rests12hBelow10C,
    admittedCranks: admitted.length,
    cranksBelow10C: admitted.filter((c) => { const t = tOf(c); return t != null && t < 10; }).length,
    cranksBelow21C: admitted.filter((c) => { const t = tOf(c); return t != null && t < 21; }).length,
    soakedStarts0to20C: admitted.filter((c) => { const t = tOf(c); return c.ctx.soaked === true && t != null && t >= 0 && t <= 20; }).length,
    postZeroParks36h: zeroAt == null ? 0 : primaryRestsReaching(fx, 36).filter((r) => r.startS >= zeroAt).length,
    tempSpan: Number.isFinite(lo) ? { lo: r2(lo), hi: r2(hi) } : null,
    calibrationRows: fx.calibration.length,
    zeroedRows: fx.calibration.filter((c) => c.zeroed).length,
    vGainNonZeroRows: fx.calibration.filter((c) => c.v_gain_ppm != null && c.v_gain_ppm !== 0).length,
  };
  const missing = missingOf(base);
  return { ...base, meetsMinimum: missing.length === 0, missing };
}

/* ------------------------------------------------------------------ global constants (C23) */

interface GlobalConst { key: string; now: unknown; base: unknown; looserText: string; looser: (now: unknown, base: unknown) => boolean }
const lowered = (n: unknown, b: unknown) => (n as number) < (b as number);
const setTrue = (n: unknown) => n === true;
const knotsLooser = (n: unknown, b: unknown) => {
  const nk = n as typeof SETTLING_KNOTS;
  const bk = b as typeof SETTLING_KNOTS;
  return JSON.stringify(nk.hours) !== JSON.stringify(bk.hours) || nk.mV.some((v, i) => v < bk.mV[i]);
};
/**
 * The global constants ledger rows (a), (b), (c), (d), (e), (f), (g), (i), (j) and (l) govern, with their 2026-10-20
 * values: the held flags and bands, and the single-board data-fit constants a refit on one board could lower. Moving
 * one in its looser direction needs a "Global resolutions" entry from two or more devices (C23). The safe direction
 * (a wider band) needs nothing here; the guard ratchet (__tests__/fixtures/guardRatchet.lock.json) governs both.
 */
function globalsNow(): GlobalConst[] {
  return [
    { key: 'SETTLING_KNOTS', now: SETTLING_KNOTS, base: { hours: [65 / 60, 2, 4, 6, 8, 10, 11, 12], mV: [313, 282, 212, 150, 100, 52, 27, 0] }, looserText: 'lowered or re-knotted', looser: knotsLooser },
    { key: 'EMA_LAG_V', now: EMA_LAG_V, base: 0.0041, looserText: 'lowered', looser: lowered },
    { key: 'CRANK_R_SIGMA.repeat', now: CRANK_R_SIGMA.repeat, base: 0.0122, looserText: 'lowered', looser: lowered },
    { key: 'CRANK_R_SIGMA.condition', now: CRANK_R_SIGMA.condition, base: 0.0236, looserText: 'lowered', looser: lowered },
    { key: 'HEALTH_TEMP_CURVE_FRACTION', now: HEALTH_TEMP_CURVE_FRACTION, base: 0.024, looserText: 'lowered', looser: lowered },
    { key: 'RESTART_R_BIAS', now: RESTART_R_BIAS, base: 0.0457, looserText: 'lowered', looser: lowered },
    { key: 'OFFSET_DRIFT_FIT_CI_UPPER_UV_PER_C', now: OFFSET_DRIFT_FIT_CI_UPPER_UV_PER_C, base: 1.18, looserText: 'lowered', looser: lowered },
    { key: 'PROJECTION_RMS_V', now: PROJECTION_RMS_V, base: 0.0087, looserText: 'lowered', looser: lowered },
    { key: 'BEYOND_12H_RESOLVED', now: BEYOND_12H_RESOLVED, base: false, looserText: 'set true', looser: setTrue },
    { key: 'BEYOND_12H_V', now: BEYOND_12H_V, base: 0.162, looserText: 'lowered', looser: lowered },
    { key: 'OFFSET_UV.zeroedFloor', now: OFFSET_UV.zeroedFloor, base: 5.0, looserText: 'lowered', looser: lowered },
    { key: 'OFFSET_UV.itcResidualPerC', now: OFFSET_UV.itcResidualPerC, base: 0.24, looserText: 'lowered', looser: lowered },
    { key: 'OFFSET_UV.unzeroedFloor', now: OFFSET_UV.unzeroedFloor, base: 37.5, looserText: 'lowered', looser: lowered },
    { key: 'OFFSET_UV.driftFieldPerC', now: OFFSET_UV.driftFieldPerC, base: 1.2, looserText: 'lowered', looser: lowered },
    { key: 'COUNTER_SKILL_DEMONSTRATED', now: COUNTER_SKILL_DEMONSTRATED, base: false, looserText: 'set true', looser: setTrue },
    { key: 'V_GAIN.uncalibrated', now: V_GAIN.uncalibrated, base: 0.005, looserText: 'lowered', looser: lowered },
    { key: 'CURRENT_GAIN.unverified', now: CURRENT_GAIN.unverified, base: 0.03, looserText: 'lowered', looser: lowered },
    { key: 'SELF_CURRENT_A.unmeasured', now: SELF_CURRENT_A.unmeasured, base: 0.030, looserText: 'lowered', looser: lowered },
    { key: 'CCA_DERATE', now: CCA_DERATE, base: 0.42, looserText: 'moved', looser: (n, b) => n !== b },
    {
      key: 'CCA_DERATE_PLAUSIBLE', now: { lo: CCA_DERATE_PLAUSIBLE.lo, hi: CCA_DERATE_PLAUSIBLE.hi }, base: { lo: 0.35, hi: 0.50 },
      looserText: 'narrowed', looser: (n, b) => (n as Range).lo > (b as Range).lo || (n as Range).hi < (b as Range).hi,
    },
  ];
}
/** The same constants at their 2026-10-20 values: what the checker tests are built on, whatever the live state. */
const globalsAtBaseline = (): GlobalConst[] => globalsNow().map((g) => ({ ...g, now: g.base }));

/* ------------------------------------------------------------------ the checkers (pure) */

/** null: not a fixture in MANIFEST.json (so not real data, whatever it is). */
type ContentOf = (file: string) => FixtureContent | null;

function citedFixtures(e: LedgerEntry, contentOf: ContentOf): { ok: FixtureContent[]; problems: string[] } {
  const problems: string[] = [];
  const ok: FixtureContent[] = [];
  if (!e.fixtures.length) problems.push(`${e.key}: the entry cites no fixture`);
  for (const f of e.fixtures) {
    const c = contentOf(f);
    if (!c) problems.push(`${e.key}: ${f} is not a fixture in MANIFEST.json (no box widens on synthetic data alone)`);
    else if (!c.meetsMinimum) problems.push(`${e.key}: ${f} misses the minimum content (${c.missing.join('; ')})`);
    else ok.push(c);
  }
  return { ok, problems };
}

function boxWideningFailures(
  now: Readonly<Record<string, ValidatedBox>>, base: Readonly<Record<string, ValidatedBox>>,
  widenings: readonly LedgerEntry[], contentOf: ContentOf, rowIds: readonly string[],
): string[] {
  const fails: string[] = [];
  for (const name of Object.keys(now)) if (!(name in base)) fails.push(`${name}: a new box needs a 2026-10-20 baseline in this test`);
  for (const w of widenings) {
    const m = /^(\w+)\.(tempC|cca|ah|chem|devices)$/.exec(w.key);
    if (!m || !(m[1] in base)) fails.push(`widening entry "${w.key}" does not name a box dimension`);
    if (!rowIds.includes(w.row)) fails.push(`widening entry "${w.key}" cites no existing ledger row ("${w.row}")`);
  }
  for (const name of Object.keys(base)) {
    const b = now[name];
    if (!b) continue;
    for (const { dim, dropped } of widerDims(b, base[name])) {
      const key = `${name}.${dim}`;
      if (dropped) { fails.push(`${key} was dropped (unconstrained): no fixture can justify that`); continue; }
      const e = widenings.find((w) => w.key === key);
      if (!e) { fails.push(`${key} is wider than on 2026-10-20 with no "Box widenings" entry citing a fixture`); continue; }
      const { ok, problems } = citedFixtures(e, contentOf);
      fails.push(...problems);
      if (!ok.length) continue;
      const nb = dimOf(b, dim);
      const bb = dimOf(base[name], dim);
      if (RANGE_DIMS.has(dim)) {
        const vals = dim === 'tempC' ? ok.flatMap((c) => (c.tempSpan ? [c.tempSpan.lo, c.tempSpan.hi] : []))
          : ok.map((c) => (dim === 'cca' ? c.battery.cca : c.battery.ah));
        const hull = { lo: Math.min(...vals), hi: Math.max(...vals) };
        const n = nb as Range;
        const o = bb as Range;
        if ((n.lo < o.lo && hull.lo > n.lo) || (n.hi > o.hi && hull.hi < n.hi)) {
          fails.push(`${key}: widened to ${n.lo}..${n.hi}, but the cited fixtures cover only ${hull.lo}..${hull.hi}`);
        }
      } else {
        const have = new Set<unknown>(dim === 'chem' ? ok.map((c) => c.battery.chemId) : ok.map((c) => c.device));
        const added = (nb as readonly unknown[]).filter((x) => !(bb as readonly unknown[]).includes(x));
        const uncovered = added.filter((x) => !have.has(x));
        if (uncovered.length) fails.push(`${key}: adds ${uncovered.join(', ')}, which no cited fixture covers`);
      }
      const devs = new Set(ok.map((c) => c.device));
      const boxDevs = b.devices;
      if (boxDevs && boxDevs.length) {
        const lacking = boxDevs.filter((d) => !devs.has(d));
        if (lacking.length) fails.push(`${key}: C23 - the box names ${lacking.join(', ')}, which no cited fixture comes from`);
      } else if (devs.size < 2) fails.push(`${key}: C23 - a box with no device list widens only on fixtures from two or more devices`);
    }
  }
  return fails;
}

function globalFailures(globals: readonly GlobalConst[], resolutions: readonly LedgerEntry[], contentOf: ContentOf, rowIds: readonly string[]): string[] {
  const fails: string[] = [];
  for (const r of resolutions) {
    if (!globals.some((g) => g.key === r.key)) fails.push(`resolution entry "${r.key}" names no global constant the ledger holds`);
    if (!rowIds.includes(r.row)) fails.push(`resolution entry "${r.key}" cites no existing ledger row ("${r.row}")`);
  }
  for (const g of globals) {
    if (!g.looser(g.now, g.base)) continue;
    const e = resolutions.find((r) => r.key === g.key);
    if (!e) { fails.push(`${g.key} was ${g.looserText} (${JSON.stringify(g.base)} -> ${JSON.stringify(g.now)}) with no "Global resolutions" entry`); continue; }
    const { ok, problems } = citedFixtures(e, contentOf);
    fails.push(...problems);
    const devs = new Set(ok.map((c) => c.device));
    if (devs.size < 2) fails.push(`${g.key}: C23 - no global constant changes from a single-device fixture (${devs.size} qualifying device(s) cited)`);
  }
  return fails;
}

/** Which required items have no row: assumption / boxed entries, narrower box dimensions, global constants. */
function coverageFailures(rows: readonly LedgerRow[], globals: readonly GlobalConst[], boxes: readonly (readonly [string, ValidatedBox])[]): string[] {
  const prov = new Set(rows.flatMap((r) => r.lists.Provenance ?? []));
  const boxTags = new Set(rows.flatMap((r) => r.lists.Boxes ?? []));
  const fails: string[] = [];
  for (const id of UNVALIDATED_IDS) if (!prov.has(id)) fails.push(`assumption entry ${id} has no ledger row`);
  for (const id of VALIDATED_BOX_IDS) if (!prov.has(id)) fails.push(`entry ${id} carries a validated box and has no ledger row`);
  for (const [name, b] of boxes) {
    for (const d of narrowerDims(b, PERTURB_RANGE)) if (!boxTags.has(`${name}.${d}`)) fails.push(`${name}.${d} is narrower than the B4.8 range and has no ledger row`);
  }
  for (const g of globals) if (!prov.has(g.key)) fails.push(`global constant ${g.key} has no ledger row`);
  return fails;
}

/* ------------------------------------------------------------------ the snapshot the generated block comes from */

const valueText = (v: unknown) => (typeof v === 'string' ? v : typeof v === 'number' || typeof v === 'boolean' ? String(v) : JSON.stringify(v));

function snapshotOf(contents: readonly FixtureContent[], globals: readonly GlobalConst[]) {
  return {
    format: 'bb-ledger-snapshot/1',
    range: { ...PERTURB_RANGE, chem: PERTURB_RANGE.chem.map(chemName) },
    boxes: BOXES.map(([name, b]) => ({
      name, tempC: b.tempC ?? null, cca: b.cca ?? null, ah: b.ah ?? null,
      chem: b.chem ? b.chem.map(chemName) : null, devices: b.devices ? [...b.devices] : null,
      narrower: narrowerDims(b, PERTURB_RANGE),
      users: PROVENANCE_IDS.filter((id) => PROVENANCE[id].validated === b),
    })),
    entries: PROVENANCE_IDS.filter((id) => UNVALIDATED_IDS.includes(id) || PROVENANCE[id].validated != null).map((id) => {
      const e = PROVENANCE[id];
      return {
        id, kind: e.kind, value: valueText(e.value), unit: e.unit, n: e.n ?? null, metric: e.metric ?? null,
        box: e.validated ? boxName(e.validated) : null, unvalidated: UNVALIDATED_IDS.includes(id), remedy: e.remedy ?? null,
      };
    }),
    minimum: { text: MINIMUM_TEXT },
    fixtures: contents,
    globals: globals.map((g) => ({ key: g.key, value: valueText(g.now), baseline: valueText(g.base), looser: g.looserText })),
  };
}

/* ================================================================== the tests */

const ledger = parseLedgerFile(LEDGER);
const rowIds = ledger.rows.map((r) => r.id);
const rowOf = (id: string) => ledger.rows.find((r) => r.id === id);
const manifest = readManifest();
const contentCache = new Map<string, FixtureContent>();
const manifestFile = (f: string) => manifest.files.find((e) => e.file === f || e.file === `${f}.bbfx.json.gz`)?.file ?? null;
const realContentOf: ContentOf = (f) => {
  const file = manifestFile(f);
  if (!file) return null;
  if (!contentCache.has(file)) contentCache.set(file, fixtureContent(file));
  return contentCache.get(file)!;
};
let contents: FixtureContent[] = [];

beforeAll(() => {
  contents = manifest.files.map((e) => realContentOf(e.file)!);
}, 180_000);

describe('the rows', () => {
  /** Plan B5.1's rows (a)-(k), each with a word its title must carry. */
  const PLAN_ROWS: Record<string, RegExp> = {
    a: /tempco/i, b: /CDR/, c: /offset/i, d: /voltage gain/i, e: /shunt/i, f: /derate/i,
    g: /beyond 12 h/i, h: /battery or chemistry/i, i: /vehicle/i, j: /counter skill/i, k: /ground-test/i,
  };
  /** The open items the orchestrator brief lists (and B4.8's hand-offs to B5.1), each with what its row names. */
  const OPEN_ITEMS: Record<string, RegExp> = {
    q: /SOH-8/, r: /soaked-start/i, s: /D54/, t: /D16 against D51/, u: /zero hold/i, v: /uptime wrap/i,
    w: /12-hour truth/i, x: /C13/, y: /within 4 h/i, z: /no power/i, aa: /REST_8H/, ab: /raising side/i,
  };

  test('rows (a)-(k) of the plan and every open item are present', () => {
    for (const [id, re] of Object.entries({ ...PLAN_ROWS, ...OPEN_ITEMS })) {
      expect([id, re.test(rowOf(id)?.title ?? '')]).toEqual([id, true]);
    }
  });

  test('every row carries every field, in the format the ledger describes', () => {
    const fields = scriptFields();
    expect(fields).toEqual(['Claim', 'Provenance', 'Boxes', 'Metrics', 'Evidence', 'Pinned by', 'Validated box', 'Needs', 'Widen when', 'Scope', 'Owner', 'Status']);
    const owner = /^(Chris|Luke|app)( \([^)]*\))?(, (Chris|Luke|app)( \([^)]*\))?)*$/;
    for (const r of ledger.rows) {
      for (const f of fields) expect([r.id, f, (r.fields[f] ?? '').length > 0]).toEqual([r.id, f, true]);
      expect([r.id, Object.keys(r.fields).filter((k) => !fields.includes(k))]).toEqual([r.id, []]);
      expect([r.id, owner.test(r.fields.Owner)]).toEqual([r.id, true]);
      expect([r.id, /^(per device|per battery|per vehicle|global)\b/.test(r.fields.Scope)]).toEqual([r.id, true]);
      expect([r.id, /^(open|not met|provisional|pinned gap|decision needed|resolved)\b/.test(r.fields.Status)]).toEqual([r.id, true]);
      for (const k of ['Provenance', 'Boxes', 'Metrics']) {
        // A list field is either `items` or the word none.
        expect([r.id, k, (r.lists[k] ?? []).length > 0 || r.fields[k] === 'none']).toEqual([r.id, k, true]);
      }
      expect([r.id, (r.lists['Pinned by'] ?? []).length > 0]).toEqual([r.id, true]);
    }
  });

  test('C23: rows (c), (g) and (j) resolve per device or per battery, never globally', () => {
    for (const id of ['c', 'g', 'j']) expect([id, /^per (device|battery)\b/.test(rowOf(id)!.fields.Scope)]).toEqual([id, true]);
  });

  test('every provenance id and global constant a row names exists; every box tag names a box dimension', () => {
    const globals = new Set(globalsNow().map((g) => g.key));
    for (const r of ledger.rows) {
      for (const p of r.lists.Provenance ?? []) {
        expect([r.id, p, (PROVENANCE_IDS as readonly string[]).includes(p) || globals.has(p)]).toEqual([r.id, p, true]);
      }
      for (const b of r.lists.Boxes ?? []) {
        const m = /^(\w+)\.(tempC|cca|ah|chem|devices)$/.exec(b);
        const box = m ? BOXES.find(([n]) => n === m[1])?.[1] : undefined;
        expect([r.id, b, box != null && dimOf(box, m![2] as Dim) != null]).toEqual([r.id, b, true]);
      }
    }
  });

  test('every test a row cites exists, and registers every metric the row cites', () => {
    for (const r of ledger.rows) {
      const files = r.lists['Pinned by'] ?? [];
      const app = files.filter((f) => !f.startsWith('firmware:'));
      for (const f of files.filter((x) => x.startsWith('firmware:'))) expect([r.id, f, /^firmware:(src|test|lib)\/[\w./-]+$/.test(f)]).toEqual([r.id, f, true]);
      for (const f of app) expect([r.id, f, fs.existsSync(path.join(ROOT, f))]).toEqual([r.id, f, true]);
      const text = app.map((f) => fs.readFileSync(path.join(ROOT, f), 'utf8')).join('\n');
      for (const m of r.lists.Metrics ?? []) expect([r.id, m, text.includes(`'${m}'`)]).toEqual([r.id, m, true]);
    }
  });

  test('a row that cites a data-fit entry also cites that entry\'s metric (its current evidence)', () => {
    for (const r of ledger.rows) {
      for (const p of r.lists.Provenance ?? []) {
        const e = PROVENANCE[p as ProvenanceId];
        if (e?.metric) expect([r.id, p, (r.lists.Metrics ?? []).includes(e.metric)]).toEqual([r.id, p, true]);
      }
    }
  });
});

/** The 2026-10-20 boxes, in BOXES order: the checker tests' input, independent of the live boxes. */
const BASE_BOXES: readonly (readonly [string, ValidatedBox])[] = BOXES.map(([n]) => [n, BOX_BASELINE[n]] as const);

describe('coverage: every assumption entry and every narrower box has a row', () => {
  test('the real ledger leaves nothing out', () => {
    expect(coverageFailures(ledger.rows, globalsNow(), BOXES)).toEqual([]);
  });

  test('every box an entry carries is a named box', () => {
    for (const id of VALIDATED_BOX_IDS) expect([id, boxName(PROVENANCE[id].validated!)]).not.toEqual([id, null]);
  });

  test('the perturbation range is the one B4.8 samples (source check), and every 2026-10-20 box is narrower than it somewhere', () => {
    const src = fs.readFileSync(path.join(ROOT, 'test-support', 'synth', 'perturb.ts'), 'utf8');
    expect(src).toContain('ampC: Math.round(lerp(u[4], [8, 15])');
    expect(src).toContain(`ambC: lerp(u[4], [${PERTURB_RANGE.tempC.lo}, ${PERTURB_RANGE.tempC.hi}])`);
    expect(BASE_BOXES.map(([n, b]) => [n, narrowerDims(b, PERTURB_RANGE)])).toEqual([
      ['OCV_BOX', ['tempC', 'cca', 'ah', 'chem', 'devices']],
      ['OFFSET_BOX', ['tempC']],
      ['SOH_BOX', ['tempC', 'cca', 'ah', 'chem', 'devices']],
    ]);
  });

  test('checker: an assumption entry, a narrower box dimension or a global constant with no row fails', () => {
    const drop = (field: string, item: string) => ledger.rows.map((r) => ({ ...r, lists: { ...r.lists, [field]: (r.lists[field] ?? []).filter((x) => x !== item) } }));
    const G = globalsAtBaseline();
    expect(coverageFailures(drop('Provenance', 'charge-eff'), G, BASE_BOXES)).toEqual(['assumption entry charge-eff has no ledger row']);
    expect(coverageFailures(drop('Provenance', 'temp-curve'), G, BASE_BOXES)).toEqual(['entry temp-curve carries a validated box and has no ledger row']);
    expect(coverageFailures(drop('Boxes', 'OFFSET_BOX.tempC'), G, BASE_BOXES)).toEqual(['OFFSET_BOX.tempC is narrower than the B4.8 range and has no ledger row']);
    expect(coverageFailures(drop('Provenance', 'BEYOND_12H_RESOLVED'), G, BASE_BOXES)).toEqual(['global constant BEYOND_12H_RESOLVED has no ledger row']);
    expect(coverageFailures(drop('Provenance', 'PROJECTION_RMS_V'), G, BASE_BOXES)).toEqual(['global constant PROJECTION_RMS_V has no ledger row']);
    // A box narrowed further (here OFFSET_BOX losing a board) is narrower in one more dimension, which then needs a row.
    const tighter: (readonly [string, ValidatedBox])[] = BASE_BOXES.map(([n, b]) => [n, n === 'OFFSET_BOX' ? { ...b, devices: [D733A] } : b]);
    expect(coverageFailures(ledger.rows, G, tighter)).toEqual(['OFFSET_BOX.devices is narrower than the B4.8 range and has no ledger row']);
  });
});

describe('widening: no box widens without a ledger row citing a real fixture (C23 per device)', () => {
  const NOW = Object.fromEntries(BOXES.map(([n, b]) => [n, b]));

  test('the ledger tables exist, and no live box is narrower than its 2026-10-20 baseline (a tightening updates the baseline)', () => {
    expect(ledger.widenings).not.toBeNull();
    expect(ledger.resolutions).not.toBeNull();
    // A WIDER live box is judged by boxWideningFailures below (it needs a qualifying "Box widenings" entry). A
    // NARROWER one is safe, but BOX_BASELINE must follow it in the same commit, or a later re-widening would pass
    // without a ledger entry.
    for (const [n, b] of BOXES) {
      const narrowed = widerDims(BOX_BASELINE[n], b).map((x) => `${n}.${x.dim} is narrower than BOX_BASELINE: update BOX_BASELINE in the same commit as the tightening`);
      expect([n, narrowed]).toEqual([n, []]);
    }
  });

  test('the real boxes and the real ledger pass', () => {
    expect(boxWideningFailures(NOW, BOX_BASELINE, ledger.widenings!, realContentOf, rowIds)).toEqual([]);
  });

  test('every manifest fixture is real data (bb-read or the in-app export), never synthetic', () => {
    for (const e of manifest.files) expect([e.file, ['bb-read', 'export'].includes(e.source)]).toEqual([e.file, true]);
  });

  /** A fake fixture for the checker tests (synthetic INPUTS to a checker, not data). */
  const fake = (o: Partial<FixtureContent> & { file: string; device: string }): FixtureContent => {
    const base = {
      source: 'bb-read', battery: { chem: 'Flooded', chemId: Chemistry.Flooded, cca: 640, ah: 50 }, clockReliable: true,
      rests12h: 12, rests12hBelow10C: 10, admittedCranks: 40, cranksBelow10C: 20, cranksBelow21C: 25, soakedStarts0to20C: 30,
      postZeroParks36h: 3, tempSpan: { lo: 2, hi: 50 }, calibrationRows: 1, zeroedRows: 1, vGainNonZeroRows: 0, ...o,
    };
    const missing = missingOf(base);
    return { ...base, meetsMinimum: missing.length === 0, missing };
  };
  const FAKES = [
    fake({ file: 'cold733a', device: D733A }),
    fake({ file: 'cold7402', device: D7402, tempSpan: { lo: 5, hi: 40 } }),
    fake({ file: 'thin733a', device: D733A, postZeroParks36h: 1 }),
    fake({ file: 'agm800', device: 'aabbccddeeff', battery: { chem: 'AGM', chemId: Chemistry.AGM, cca: 800, ah: 70 } }),
  ];
  const fakeOf: ContentOf = (f) => FAKES.find((x) => x.file === f) ?? null;
  const W = (key: string, fixtures: string[], row = 'a'): LedgerEntry => ({ key, from: '', to: '', fixtures, row, date: '2027-01-15' });
  /** A box set: the 2026-10-20 boxes with one changed (never the live boxes, so a real widening moves no expectation here). */
  const with_ = (name: string, b: Partial<ValidatedBox>) => ({ ...BOX_BASELINE, [name]: { ...BOX_BASELINE[name], ...b } });

  test('checker: a box widened with no ledger entry fails', () => {
    expect(boxWideningFailures(with_('OCV_BOX', { tempC: { lo: 2, hi: 60 } }), BOX_BASELINE, [], fakeOf, rowIds))
      .toEqual(['OCV_BOX.tempC is wider than on 2026-10-20 with no "Box widenings" entry citing a fixture']);
  });

  test('checker: a widening on a fixture not in the manifest (synthetic) or short of the minimum content fails', () => {
    const now = with_('OCV_BOX', { tempC: { lo: 2, hi: 60 } });
    expect(boxWideningFailures(now, BOX_BASELINE, [W('OCV_BOX.tempC', ['perturb-hypercube-seed4801'])], fakeOf, rowIds))
      .toEqual(['OCV_BOX.tempC: perturb-hypercube-seed4801 is not a fixture in MANIFEST.json (no box widens on synthetic data alone)']);
    expect(boxWideningFailures(now, BOX_BASELINE, [W('OCV_BOX.tempC', ['thin733a'])], fakeOf, rowIds))
      .toEqual(['OCV_BOX.tempC: thin733a misses the minimum content (1 of 3 post-zero 36 h parks)']);
  });

  test('checker: a widening past what the cited fixtures cover fails; inside it passes', () => {
    expect(boxWideningFailures(with_('OCV_BOX', { tempC: { lo: -5, hi: 60 } }), BOX_BASELINE, [W('OCV_BOX.tempC', ['cold733a'])], fakeOf, rowIds))
      .toEqual(['OCV_BOX.tempC: widened to -5..60, but the cited fixtures cover only 2..50']);
    expect(boxWideningFailures(with_('OCV_BOX', { tempC: { lo: 2, hi: 60 } }), BOX_BASELINE, [W('OCV_BOX.tempC', ['cold733a'])], fakeOf, rowIds)).toEqual([]);
    expect(boxWideningFailures(with_('SOH_BOX', { chem: [Chemistry.Flooded, Chemistry.AGM, Chemistry.EFB] }), BOX_BASELINE,
      [W('SOH_BOX.chem', ['agm800', 'cold733a'], 'h')], fakeOf, rowIds)).toEqual(['SOH_BOX.chem: adds 2, which no cited fixture covers']);
    expect(boxWideningFailures(with_('OCV_BOX', { cca: { lo: 640, hi: 1000 } }), BOX_BASELINE, [W('OCV_BOX.cca', ['agm800', 'cold733a'], 'h')], fakeOf, rowIds))
      .toEqual(['OCV_BOX.cca: widened to 640..1000, but the cited fixtures cover only 640..800']);
  });

  test('checker (C23): a box that names two boards widens only on fixtures from both', () => {
    const now = with_('OFFSET_BOX', { tempC: { lo: 5, hi: 60 } });
    expect(boxWideningFailures(now, BOX_BASELINE, [W('OFFSET_BOX.tempC', ['cold733a'], 'c')], fakeOf, rowIds))
      .toEqual([`OFFSET_BOX.tempC: C23 - the box names ${D7402}, which no cited fixture comes from`]);
    expect(boxWideningFailures(now, BOX_BASELINE, [W('OFFSET_BOX.tempC', ['cold733a', 'cold7402'], 'c')], fakeOf, rowIds)).toEqual([]);
  });

  test('checker: adding a device needs that device\'s fixture; dropping a dimension is refused outright', () => {
    expect(boxWideningFailures(with_('OCV_BOX', { devices: [D733A, 'aabbccddeeff'] }), BOX_BASELINE, [W('OCV_BOX.devices', ['cold733a'], 'i')], fakeOf, rowIds))
      .toEqual(['OCV_BOX.devices: adds aabbccddeeff, which no cited fixture covers', 'OCV_BOX.devices: C23 - the box names aabbccddeeff, which no cited fixture comes from']);
    const { tempC: _drop, ...rest } = BOX_BASELINE.OCV_BOX;
    expect(boxWideningFailures({ ...BOX_BASELINE, OCV_BOX: rest }, BOX_BASELINE, [], fakeOf, rowIds)).toEqual(['OCV_BOX.tempC was dropped (unconstrained): no fixture can justify that']);
  });

  test('checker: a widening entry must name a box dimension and an existing row', () => {
    expect(boxWideningFailures(BOX_BASELINE, BOX_BASELINE, [W('OCV_BOX.colour', ['cold733a'], 'zz')], fakeOf, rowIds))
      .toEqual(['widening entry "OCV_BOX.colour" does not name a box dimension', 'widening entry "OCV_BOX.colour" cites no existing ledger row ("zz")']);
  });

  test('the real global constants and the real "Global resolutions" table pass', () => {
    expect(globalFailures(globalsNow(), ledger.resolutions!, realContentOf, rowIds)).toEqual([]);
  });

  test('C23: no global constant changes from a single-device fixture (checker)', () => {
    // Built on the 2026-10-20 values, so a legitimate resolution of a live constant moves no expectation here.
    const g = globalsAtBaseline();
    expect(globalFailures(g, [], fakeOf, rowIds)).toEqual([]);
    const moved = (key: string, now: unknown) => g.map((x) => (x.key === key ? { ...x, now } : x));
    const R = (key: string, fixtures: string[], row = 'g'): LedgerEntry => ({ key, from: '', to: '', fixtures, row, date: '2027-01-15' });
    expect(globalFailures(moved('BEYOND_12H_RESOLVED', true), [], fakeOf, rowIds))
      .toEqual(['BEYOND_12H_RESOLVED was set true (false -> true) with no "Global resolutions" entry']);
    expect(globalFailures(moved('BEYOND_12H_RESOLVED', true), [R('BEYOND_12H_RESOLVED', ['cold733a'])], fakeOf, rowIds))
      .toEqual(['BEYOND_12H_RESOLVED: C23 - no global constant changes from a single-device fixture (1 qualifying device(s) cited)']);
    expect(globalFailures(moved('OFFSET_UV.zeroedFloor', 2.0), [R('OFFSET_UV.zeroedFloor', ['cold733a', 'cold7402'], 'c')], fakeOf, rowIds)).toEqual([]);
    expect(globalFailures(moved('COUNTER_SKILL_DEMONSTRATED', true), [R('COUNTER_SKILL_DEMONSTRATED', ['cold733a', 'thin733a'], 'j')], fakeOf, rowIds))
      .toEqual([
        'COUNTER_SKILL_DEMONSTRATED: thin733a misses the minimum content (1 of 3 post-zero 36 h parks)',
        'COUNTER_SKILL_DEMONSTRATED: C23 - no global constant changes from a single-device fixture (1 qualifying device(s) cited)',
      ]);
    // The safe direction needs no entry: a wider beyond-12 h term or a wider derate band.
    expect(globalFailures(moved('BEYOND_12H_V', 0.2), [], fakeOf, rowIds)).toEqual([]);
    expect(globalFailures(moved('CCA_DERATE_PLAUSIBLE', { lo: 0.30, hi: 0.55 }), [], fakeOf, rowIds)).toEqual([]);
    expect(globalFailures(moved('CCA_DERATE_PLAUSIBLE', { lo: 0.38, hi: 0.50 }), [], fakeOf, rowIds))
      .toEqual(['CCA_DERATE_PLAUSIBLE was narrowed ({"lo":0.35,"hi":0.5} -> {"lo":0.38,"hi":0.5}) with no "Global resolutions" entry']);
    // The single-board data-fit constants: a looser refit on one board is refused; a stricter one needs nothing.
    expect(globalFailures(moved('CRANK_R_SIGMA.condition', 0.02), [R('CRANK_R_SIGMA.condition', ['cold733a'], 'b')], fakeOf, rowIds))
      .toEqual(['CRANK_R_SIGMA.condition: C23 - no global constant changes from a single-device fixture (1 qualifying device(s) cited)']);
    expect(globalFailures(moved('SETTLING_KNOTS', { hours: [65 / 60, 2, 4, 6, 8, 10, 11, 12], mV: [313, 282, 212, 150, 100, 52, 25, 0] }), [], fakeOf, rowIds))
      .toEqual(['SETTLING_KNOTS was lowered or re-knotted ({"hours":[1.0833333333333333,2,4,6,8,10,11,12],"mV":[313,282,212,150,100,52,27,0]} -> {"hours":[1.0833333333333333,2,4,6,8,10,11,12],"mV":[313,282,212,150,100,52,25,0]}) with no "Global resolutions" entry']);
    expect(globalFailures(moved('SETTLING_KNOTS', { hours: [65 / 60, 2, 4, 6, 8, 10, 11, 12], mV: [313, 282, 212, 150, 100, 52, 30, 0] }), [], fakeOf, rowIds)).toEqual([]);
    expect(globalFailures(moved('PROJECTION_RMS_V', 0.012), [], fakeOf, rowIds)).toEqual([]);
  });

  test('checker: a legitimate widening and resolution (live box wider, live constant moved, qualifying entries) fails nothing', () => {
    // The state after a future P11 refresh, simulated: OCV_BOX.tempC widened to 2 °C on two qualifying fixtures from
    // the box's one device, OFFSET_BOX widened to 5 °C on both boards, and the zeroed floor lowered on two devices.
    const live: Record<string, ValidatedBox> = { ...with_('OCV_BOX', { tempC: { lo: 2, hi: 60 } }), OFFSET_BOX: { ...BOX_BASELINE.OFFSET_BOX, tempC: { lo: 5, hi: 60 } } };
    const widenings = [W('OCV_BOX.tempC', ['cold733a']), W('OFFSET_BOX.tempC', ['cold733a', 'cold7402'], 'c')];
    expect(boxWideningFailures(live, BOX_BASELINE, widenings, fakeOf, rowIds)).toEqual([]);
    for (const n of Object.keys(live)) expect([n, widerDims(BOX_BASELINE[n], live[n])]).toEqual([n, []]);
    const liveBoxes = BOXES.map(([n]) => [n, live[n]] as const);
    expect(coverageFailures(ledger.rows, globalsAtBaseline(), liveBoxes)).toEqual([]);
    const g = globalsAtBaseline().map((x) => (x.key === 'OFFSET_UV.zeroedFloor' ? { ...x, now: 2.0 } : x));
    const R = (key: string, fixtures: string[], row: string): LedgerEntry => ({ key, from: '', to: '', fixtures, row, date: '2027-01-15' });
    expect(globalFailures(g, [R('OFFSET_UV.zeroedFloor', ['cold733a', 'cold7402'], 'c')], fakeOf, rowIds)).toEqual([]);
  });
});

describe('the fixtures against the minimum content (real data: IN-SAMPLE REGRESSION PINS of counts)', () => {
  test('733a and the Falcon: neither meets the minimum, so no box can widen on them', () => {
    // Keyed by fixture FILE, not device: a refresh adds new files (pack_fixture never rewrites one), and these pins
    // are about these two files only.
    const by = Object.fromEntries(contents.map((c) => [c.file, c]));
    const F733A = '441d644f733a_20260929_20261020.bbfx.json.gz';
    const F7402 = '441d644f7402_20260925_20261002.bbfx.json.gz';
    // 733a (2026-09-29..10-20): 13 primary rests reach 12 h, none with the board below 10 °C; 67 cranks admitted
    // (B3.3's gate), none below 21 °C; never zeroed, so no post-zero park; v_gain_ppm 0 on all 86 calibration reads.
    expect(by[F733A]).toMatchObject({ device: D733A });
    expect(by[F733A]).toMatchObject({
      clockReliable: true, rests12h: 13, rests12hBelow10C: 0, admittedCranks: 67, cranksBelow10C: 0, cranksBelow21C: 0,
      soakedStarts0to20C: 0, postZeroParks36h: 0, calibrationRows: 86, zeroedRows: 0, vGainNonZeroRows: 0, meetsMinimum: false,
      missing: ['0 of 3 post-zero 36 h parks'],
    });
    expect(by[F733A].tempSpan!.lo).toBeGreaterThanOrEqual(15);
    // The Falcon (2026-09-25..10-02): CLOCK_UNRELIABLE, so refusal and cross-board checks only.
    expect(by[F7402]).toMatchObject({ device: D7402, clockReliable: false, rests12h: 0, postZeroParks36h: 0, vGainNonZeroRows: 0, meetsMinimum: false });
    expect([F733A, F7402].filter((f) => by[f].meetsMinimum)).toEqual([]);
  });
});

describe('the generated block is what the code generates', () => {
  test('docs/VALIDATION_LEDGER.md\'s generated block matches PROVENANCE, the boxes, the fixtures and the globals', () => {
    const dir = tmpDir('bb-ledger-snap-');
    const snap = path.join(dir, 'snapshot.json');
    fs.writeFileSync(snap, JSON.stringify(snapshotOf(contents, globalsNow()), null, 1));
    if (process.env.LEDGER_REGENERATE === '1') {
      const w = node([RENDER, '--ledger-generate', snap, '--ledger', LEDGER, '--write']);
      expect([w.status, w.stderr]).toEqual([0, '']);
    }
    const r = node([RENDER, '--ledger-generate', snap, '--ledger', LEDGER]);
    expect([r.status, r.stderr]).toEqual([0, '']);
    const fresh = parseLedgerFile(LEDGER);
    expect(fresh.generated).toBe(r.stdout.replace(/\n$/, ''));
    expect(fresh.generated).not.toContain('MISSING');
  });
});

describe('the refresh procedure', () => {
  const md = fs.readFileSync(LEDGER, 'utf8');
  const section = md.slice(md.indexOf('## Refresh procedure'), md.indexOf('## Generated'));

  test('it has the plan\'s seven steps and every script it names exists', () => {
    expect(section.length).toBeGreaterThan(100);
    expect([...section.matchAll(/^(\d)\. \*\*/gm)].map((m) => m[1])).toEqual(['1', '2', '3', '4', '5', '6', '7']);
    const scripts = [...new Set([...section.matchAll(/scripts\/[\w/.-]+\.(?:mjs|py|sh)/g)].map((m) => m[0]))];
    expect(scripts.sort()).toEqual([
      'scripts/backtest/build_dataset.py', 'scripts/backtest/pack_fixture.mjs', 'scripts/backtest/record-baseline.mjs',
      'scripts/backtest/render-report.mjs', 'scripts/backtest/run.mjs',
    ]);
    for (const s of scripts) expect([s, fs.existsSync(path.join(ROOT, s))]).toEqual([s, true]);
    expect(section).toMatch(/record-baseline\.mjs[^\n]*\n?[^\n]*only after acceptance, in\s+its own commit/);
  });

  test('the baseline is never recorded by automation: no script, workflow or CI patch invokes record-baseline', () => {
    const files: string[] = [];
    const walk = (d: string) => {
      if (!fs.existsSync(d)) return;
      for (const n of fs.readdirSync(d)) {
        const p = path.join(d, n);
        if (fs.statSync(p).isDirectory()) walk(p); else files.push(p);
      }
    };
    walk(path.join(ROOT, 'scripts'));
    walk(path.join(ROOT, '.github'));
    walk(path.join(ROOT, 'docs', 'ci'));
    const self = path.join(ROOT, 'scripts', 'backtest', 'record-baseline.mjs');
    const offenders: string[] = [];
    for (const f of files) {
      if (f === self) continue;
      fs.readFileSync(f, 'utf8').split('\n').forEach((l, i) => {
        // A comment may name it ("run by hand"); a line that is not a comment may not.
        if (l.includes('record-baseline') && !/^\+?\s*(\*|\/\/|#|\/\*\*)/.test(l)) offenders.push(`${path.relative(ROOT, f)}:${i + 1}`);
      });
    }
    expect(offenders).toEqual([]);
  });
});

describe('render-report.mjs --ledger and its refusals', () => {
  test('--ledger adds the ledger to the report, each row beside its cited metrics in this run', () => {
    const dir = tmpDir('bb-ledger-report-');
    const rec = { type: 'metric', algorithm: 'ocv', id: 'ocv.beyond12hFall', value: 147.5, n: 3, unit: 'mV', label: 'regression pin (in-sample)', inSample: true, status: 'ok' };
    fs.writeFileSync(path.join(dir, 'results.jsonl'), `${JSON.stringify(rec)}\n`);
    const r = node([RENDER, '--dir', dir, '--manifest', path.join(dir, 'none.json'), '--ledger', LEDGER]);
    expect([r.status, r.stderr]).toEqual([0, '']);
    const rep = JSON.parse(fs.readFileSync(path.join(dir, 'report.json'), 'utf8'));
    expect(rep.ledger.map((x: { id: string }) => x.id)).toEqual(rowIds);
    const g = rep.ledger.find((x: { id: string }) => x.id === 'g');
    expect(g.metrics).toEqual([{ id: 'ocv.beyond12hFall', label: 'regression pin (in-sample)', n: 3, status: 'ok', value: 147.5 }]);
    const a = rep.ledger.find((x: { id: string }) => x.id === 'a');
    expect(a.metrics.every((m: { missing?: boolean }) => m.missing === true)).toBe(true);
    const html = fs.readFileSync(path.join(dir, 'report.html'), 'utf8');
    expect(html).toContain('<h2>Validation ledger</h2>');
    expect(html).toContain('missing in this run');
    // Without --ledger the report has no ledger section (the B1.2 snapshot is unchanged).
    const r2_ = node([RENDER, '--dir', dir, '--manifest', path.join(dir, 'none.json')]);
    expect(r2_.status).toBe(0);
    expect(JSON.parse(fs.readFileSync(path.join(dir, 'report.json'), 'utf8')).ledger).toBeUndefined();
  });

  test('a ledger with a repeated row id, a repeated field or a lone marker is refused (exit 2)', () => {
    const md = fs.readFileSync(LEDGER, 'utf8');
    const dup = parseLedgerText(`${md}\n### (a) again\n- **Claim:** x\n`);
    expect([dup.status, /ledger row ids repeated: a/.test(dup.stderr)]).toEqual([2, true]);
    const rep = parseLedgerText('### (a) one\n- **Claim:** x\n- **Claim:** y\n');
    expect([rep.status, /repeats the field "Claim"/.test(rep.stderr)]).toEqual([2, true]);
    const lone = parseLedgerText(md.replace('<!-- END GENERATED -->', ''));
    expect([lone.status, /one generated-block marker without the other/.test(lone.stderr)]).toEqual([2, true]);
    const none = node([RENDER, '--dir', tmpDir('bb-ledger-none-'), '--ledger', path.join(os.tmpdir(), 'no-such-ledger.md')]);
    expect([none.status, /no ledger at/.test(none.stderr)]).toEqual([2, true]);
  });

  test('--write replaces only the generated block', () => {
    const dir = tmpDir('bb-ledger-write-');
    const f = path.join(dir, 'L.md');
    const md = fs.readFileSync(LEDGER, 'utf8');
    fs.writeFileSync(f, md);
    const snap = path.join(dir, 's.json');
    fs.writeFileSync(snap, JSON.stringify({ ...snapshotOf(contents, globalsNow()), fixtures: [] }));
    const w = node([RENDER, '--ledger-generate', snap, '--ledger', f, '--write']);
    expect(w.status).toBe(0);
    const after = fs.readFileSync(f, 'utf8');
    const head = (s: string) => s.slice(0, s.indexOf('<!-- BEGIN GENERATED'));
    const tail = (s: string) => s.slice(s.indexOf('<!-- END GENERATED -->'));
    expect([head(after) === head(md), tail(after) === tail(md), after !== md]).toEqual([true, true, true]);
  });
});
