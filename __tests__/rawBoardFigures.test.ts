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

/** A one-file program: enough for TypeScript to say which declaration a name refers to, and fast because it loads nothing else. */
function parse(file: string, source: string): { sf: ts.SourceFile; checker: ts.TypeChecker } {
  const sf = ts.createSourceFile(file, source, ts.ScriptTarget.Latest, true, file.endsWith('x') ? ts.ScriptKind.TSX : ts.ScriptKind.TS);
  const host: ts.CompilerHost = {
    getSourceFile: (f) => (f === file ? sf : undefined), fileExists: (f) => f === file, readFile: () => undefined, writeFile: () => {},
    getDefaultLibFileName: () => 'lib.d.ts', getCurrentDirectory: () => '', getCanonicalFileName: (f) => f, useCaseSensitiveFileNames: () => true, getNewLine: () => '\n',
  };
  return { sf, checker: ts.createProgram([file], { noLib: true, noResolve: true, jsx: ts.JsxEmit.Preserve, allowJs: true }, host).getTypeChecker() };
}

/**
 * Lines that read .soc or .soh from the board's frame, or take them out of it by name. The frame is anything called
 * `telemetry`, and any name it was given in the same file: `const t = telemetry`, `const { telemetry: s } = view` (the
 * vehicle screen does this), `useApp((s) => s.telemetry)`. A frame handed to another component under another prop name is
 * NOT followed; keep the name when you pass it on.
 */
function rawReads(file: string, source: string): number[] {
  const { sf, checker } = parse(file, source);
  const called = (el: ts.BindingElement) => (el.propertyName ?? el.name).getText(sf);
  const isFrame = (e: ts.Node, seen: ts.Node[] = []): boolean => {
    while (ts.isNonNullExpression(e) || ts.isParenthesizedExpression(e) || ts.isAsExpression(e)) e = e.expression;
    if (ts.isPropertyAccessExpression(e)) return e.name.text === 'telemetry';
    if (ts.isConditionalExpression(e)) return isFrame(e.whenTrue, seen) || isFrame(e.whenFalse, seen);
    if (ts.isBinaryExpression(e)) return isFrame(e.left, seen) || isFrame(e.right, seen);
    // A selector: the hook returns what its function returns.
    if (ts.isCallExpression(e)) return e.arguments.some((a) => ts.isArrowFunction(a) && !ts.isBlock(a.body) && isFrame(a.body, seen));
    if (!ts.isIdentifier(e)) return false;
    if (e.text === 'telemetry') return true;
    const d = checker.getSymbolAtLocation(e)?.valueDeclaration;
    if (!d || seen.includes(d)) return false;
    if (ts.isBindingElement(d)) return called(d) === 'telemetry';
    return ts.isVariableDeclaration(d) && !!d.initializer && isFrame(d.initializer, [...seen, d]);
  };
  const isFigure = (name: string) => name === 'soc' || name === 'soh';
  const lines: number[] = [];
  const visit = (n: ts.Node): void => {
    const at = () => lines.push(sf.getLineAndCharacterOfPosition(n.getStart(sf)).line + 1);
    if (ts.isPropertyAccessExpression(n) && isFigure(n.name.text) && isFrame(n.expression)) at();
    if (ts.isElementAccessExpression(n) && ts.isStringLiteralLike(n.argumentExpression) && isFigure(n.argumentExpression.text) && isFrame(n.expression)) at();
    if (ts.isBindingElement(n) && isFigure(called(n))) {
      const from = n.parent.parent;
      if (ts.isBindingElement(from) ? called(from) === 'telemetry' : ts.isVariableDeclaration(from) && !!from.initializer && isFrame(from.initializer)) at();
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
    // The frame under another name.
    ['const { telemetry: s } = view; s.soc'], ['const t = telemetry; t?.soh'], ['const f = useApp((s) => s.telemetry); f?.soc'],
    ['const t = isLive ? telemetry : null; const u = t; u?.soc'], ['function Card({ telemetry: s }) { return s.soc; }'],
    ['const { telemetry: { soc } } = view'],
  ])('finds %s', (source) => {
    expect(rawReads('planted.tsx', `\n${source}`)).toEqual([2]);
    expect(problems({ 'src/app/new.tsx': [2] }, {})[0]).toMatch(/^src\/app\/new\.tsx reads the board's raw soc or soh 1 times \(lines 2\), and 0 are allowed\./);
  });

  it.each([['telemetry.volts'], ['socState.soc'], ['summary.soh'], ['// telemetry.soc'], ['const { volts } = telemetry'],
    // The same short name for two things: only the frame's is a raw read.
    ['const { telemetry: s } = view; s.volts; rows.map((s) => s.soc)'], ['const a = b, b = a; a.soc'],
  ])('leaves %s alone', (source) => {
    expect(rawReads('planted.tsx', source)).toEqual([]);
  });

  it('a permission nobody uses any more is reported', () => {
    expect(problems({}, { 'src/app/old.tsx': { reads: 1 } })[0]).toMatch(/ALLOWED says 1\. Lower it/);
  });
});
