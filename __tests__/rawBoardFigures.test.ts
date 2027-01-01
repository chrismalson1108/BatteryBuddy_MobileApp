/**
 * A screen does not print the board's own charge or health figure by itself.
 *
 * CLAUDE.md: "every figure carries a qualifier (Confirmed / Good / Estimated / Rough)", and "never publish an unguarded
 * number". `telemetry.soc` and `telemetry.soh` are numbers off the wire: no tier, no range, no battery start, no check
 * that the board on the link is this vehicle's. The guards themselves are pinned (guardRatchet.test.ts), but nothing
 * stopped a new screen from stepping round them by reading the frame.
 *
 * The qualified figures: chargeFigure(chargeFigureArgs(...)) for charge, the fleet summary's `soh` for health.
 *
 * ⚠️ THE LIST BELOW IS EVERY READ THERE IS, WITH WHY EACH IS SAFE. Adding one means saying what qualifies it. The count is
 * exact both ways, so a read that goes away takes its permission with it.
 */
import * as fs from 'fs';
import * as path from 'path';
import * as ts from 'typescript';

const ROOT = path.resolve(__dirname, '..');

const ALLOWED: Record<string, { reads: number; why: string }> = {
  'src/app/vehicle/[id].tsx': { reads: 3, why: 'an input to chargeFigure, and the methods panel row; both only when the board on the link is this vehicle\'s (isLive)' },
  'src/app/diagnostics.tsx': { reads: 6, why: 'labelled "Device SoC (raw count)" and "Device SOH (... basis)", beside the app\'s own figure' },
  'src/app/developer.tsx': { reads: 2, why: 'the Developer Mode strip, which shows the raw frame on purpose' },
};

/** Lines that read .soc or .soh from something called telemetry, or take them out of it by name. */
function rawReads(file: string, source: string): number[] {
  const sf = ts.createSourceFile(file, source, ts.ScriptTarget.Latest, true, file.endsWith('x') ? ts.ScriptKind.TSX : ts.ScriptKind.TS);
  const isFrame = (e: ts.Node): boolean => {
    while (ts.isNonNullExpression(e) || ts.isParenthesizedExpression(e) || ts.isAsExpression(e)) e = e.expression;
    return ts.isIdentifier(e) ? e.text === 'telemetry' : ts.isPropertyAccessExpression(e) && e.name.text === 'telemetry';
  };
  const isFigure = (name: string) => name === 'soc' || name === 'soh';
  const lines: number[] = [];
  const visit = (n: ts.Node): void => {
    const at = () => lines.push(sf.getLineAndCharacterOfPosition(n.getStart(sf)).line + 1);
    if (ts.isPropertyAccessExpression(n) && isFigure(n.name.text) && isFrame(n.expression)) at();
    if (ts.isElementAccessExpression(n) && ts.isStringLiteralLike(n.argumentExpression) && isFigure(n.argumentExpression.text) && isFrame(n.expression)) at();
    if (ts.isVariableDeclaration(n) && ts.isObjectBindingPattern(n.name) && n.initializer && isFrame(n.initializer)) {
      for (const el of n.name.elements) if (isFigure((el.propertyName ?? el.name).getText(sf))) at();
    }
    ts.forEachChild(n, visit);
  };
  visit(sf);
  return lines;
}

/** Pure, so the cases below can plant a read. */
function problems(found: Record<string, number[]>, allowed: Record<string, { reads: number }>): string[] {
  const out: string[] = [];
  for (const file of [...new Set([...Object.keys(found), ...Object.keys(allowed)])].sort()) {
    const lines = found[file] ?? []; const may = allowed[file]?.reads ?? 0;
    if (lines.length > may) {
      out.push(`${file} reads the board's raw soc or soh ${lines.length} times (lines ${lines.join(', ')}), and ${may} are allowed. That number has no `
        + 'qualifier. Show chargeFigure(chargeFigureArgs(...)) or the fleet summary\'s soh instead; if the raw number is the point, label it raw and add it to ALLOWED with the reason.');
    } else if (lines.length < may) {
      out.push(`${file} reads the board's raw soc or soh ${lines.length} times, and ALLOWED says ${may}. Lower it, so the spare permission is not used by the next edit.`);
    }
  }
  return out;
}

describe('the board\'s raw charge and health reach a screen only where the list says why', () => {
  it('in src/app and src/ui', () => {
    const found: Record<string, number[]> = {};
    let seen = 0;
    for (const dir of ['src/app', 'src/ui']) {
      for (const f of fs.readdirSync(path.join(ROOT, dir), { recursive: true }) as string[]) {
        if (!/\.tsx?$/.test(f)) continue;
        seen++;
        const lines = rawReads(f, fs.readFileSync(path.join(ROOT, dir, f), 'utf8'));
        if (lines.length) found[`${dir}/${f}`] = lines;
      }
    }
    expect(seen).toBeGreaterThan(40);   // finding no files would pass anything
    expect(problems(found, ALLOWED)).toEqual([]);
  });

  it.each([
    ['telemetry.soc'], ['telemetry?.soh'], ['telemetry!.soc'], ['useApp.getState().telemetry?.soc'], ["telemetry['soh']"],
    ['const { soc } = telemetry'], ['const { soh: health } = s.telemetry!'],
  ])('finds %s', (source) => {
    expect(rawReads('planted.tsx', `\n${source}`)).toEqual([2]);
    expect(problems({ 'src/app/new.tsx': [2] }, {})[0]).toMatch(/^src\/app\/new\.tsx reads the board's raw soc or soh 1 times \(lines 2\), and 0 are allowed\./);
  });

  it.each([['telemetry.volts'], ['socState.soc'], ['summary.soh'], ['// telemetry.soc'], ['const { volts } = telemetry']])('leaves %s alone', (source) => {
    expect(rawReads('planted.tsx', source)).toEqual([]);
  });

  it('a permission nobody uses any more is reported', () => {
    expect(problems({}, { 'src/app/old.tsx': { reads: 1 } })[0]).toMatch(/ALLOWED says 1\. Lower it/);
  });
});
