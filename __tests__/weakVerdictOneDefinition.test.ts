/**
 * "Weak" must mean the same thing everywhere it is shown.
 *
 * ⚠️ IT DID NOT, AND A USER SAW BOTH ANSWERS ONE TAP APART. `isWeakCrank`
 * exists because judging on vMin was wrong 10 times out of 10 on real cranks -
 * locked-rotor inrush takes every healthy vehicle below the 9.6 V floor for
 * about 16 ms, so the instantaneous minimum condemns good batteries. The fix
 * landed in domain/alerts.ts and on the crank DETAIL screen, and `vMin <
 * CRANK_FLOOR_V` quietly survived on two list surfaces.
 *
 * Luke's history list therefore showed "Weak" on all four of his cranks while
 * opening any one of them said "Normal" (2026-09-29, verified on device). A
 * verdict that disagrees with itself is worse than no verdict, because the user
 * cannot tell which screen is lying.
 *
 * So: one definition, and no surface may re-derive it.
 */
import fs from 'fs';
import path from 'path';

const ROOT = path.join(__dirname, '..');

function sourceFiles(dir: string): string[] {
  const out: string[] = [];
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    const p = path.join(dir, e.name);
    if (e.isDirectory()) out.push(...sourceFiles(p));
    else if (/\.(ts|tsx)$/.test(e.name)) out.push(p);
  }
  return out;
}

const FILES = sourceFiles(path.join(ROOT, 'src'));

test('the scan actually found the app source', () => {
  // Without this a bad glob makes every assertion below pass vacuously.
  expect(FILES.length).toBeGreaterThan(30);
  expect(FILES.some((f) => f.endsWith('crankQuality.ts'))).toBe(true);
});

describe('no surface re-derives the weak verdict from vMin', () => {
  // crankQuality.ts owns the comparison; chemistry.ts owns the constant.
  const OWNS = ['domain/crankQuality.ts', 'domain/chemistry.ts'];
  const OFFENDING = /\bvMin\b[^\n]{0,40}<[^\n]{0,20}CRANK_FLOOR_V|CRANK_FLOOR_V[^\n]{0,20}>[^\n]{0,40}\bvMin\b/;
  // The same comparison written as a difference (E46 P2 review: one had been, and the pattern above could not see it).
  // A surface that needs the dip beside a verdict asks crankQuality.unjudgedDipV.
  const DIFFERENCE = /CRANK_FLOOR_V\s*-\s*[\w.!?]*\bvMin\b|\bvMin\b\s*-\s*CRANK_FLOOR_V/;

  test('the patterns see each form of the comparison', () => {
    expect(OFFENDING.test('lastCrank.vMin < CRANK_FLOOR_V')).toBe(true);
    expect(OFFENDING.test('CRANK_FLOOR_V > event.vMin')).toBe(true);
    expect(DIFFERENCE.test('CRANK_FLOOR_V - vMin > 0')).toBe(true);
    expect(DIFFERENCE.test('CRANK_FLOOR_V - event.vMin > 0')).toBe(true);
    expect(DIFFERENCE.test('event.vMin - CRANK_FLOOR_V < 0')).toBe(true);
  });

  for (const f of FILES) {
    const rel = path.relative(ROOT, f).replace(/\\/g, '/');
    if (OWNS.some((o) => rel.endsWith(o))) continue;
    test(rel, () => {
      const src = fs.readFileSync(f, 'utf8');
      // Strip comments - the fix is explained in prose in several files, and
      // the explanation must not trip the guard that enforces it.
      const code = src.replace(/\/\*[\s\S]*?\*\//g, '').replace(/^\s*\/\/.*$/gm, '');
      expect(OFFENDING.test(code)).toBe(false);
      expect(DIFFERENCE.test(code)).toBe(false);
    });
  }
});

test('isWeakCrank stays the only exported verdict', () => {
  const src = fs.readFileSync(path.join(ROOT, 'src/domain/crankQuality.ts'), 'utf8');
  // It must keep returning null rather than guessing - callers render nothing.
  expect(src).toMatch(/if \(q\.sustained == null\) return null;/);
});
