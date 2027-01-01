/**
 * Every screen is opened by a test, and has its place in the feature map.
 *
 * CLAUDE.md: "A green build and a green suite cannot catch an unbound identifier or a screen nobody opened." It was prose
 * only: a new file under src/app is a new route the moment it exists, and nothing noticed if no test ever loaded it.
 *
 * ⚠️ THIS SAYS A TEST LOADS THE SCREEN, NOT THAT ITS STATES ARE COVERED. What was seen on a real screen is the map's own
 * column (docs/FEATURE_MAP.md).
 */
import * as fs from 'fs';
import * as path from 'path';
import * as ts from 'typescript';

const ROOT = path.resolve(__dirname, '..');
const MAP = 'docs/FEATURE_MAP.md';

/** The src/app files a render test imports or requires, without the extension. Strings and comments do not count. */
function screensLoaded(file: string, source: string): string[] {
  const sf = ts.createSourceFile(file, source, ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX);
  const out: string[] = [];
  const visit = (n: ts.Node): void => {
    const from = ts.isImportDeclaration(n) ? n.moduleSpecifier
      : ts.isCallExpression(n) && /^(require|import)$/.test(n.expression.getText(sf)) ? n.arguments[0] : undefined;
    const m = from && ts.isStringLiteralLike(from) ? /(?:^|\/)src\/app\/(.+?)(?:\.tsx)?$/.exec(from.text) : null;
    if (m) out.push(m[1]);
    ts.forEachChild(n, visit);
  };
  visit(sf);
  return out;
}

/** Pure, so the cases below can plant a screen. */
function problems(screens: string[], loaded: Set<string>, map: string): string[] {
  return screens.flatMap((s) => [
    ...(loaded.has(s) ? [] : [`src/app/${s}.tsx is a screen no test opens. Render it in a .test.tsx file (__tests__/screens.smoke.test.tsx shows how): it has to draw without crashing, connected and not.`]),
    ...(map.includes(`src/app/${s}.tsx`) ? [] : [`src/app/${s}.tsx is not in ${MAP}. Add how to reach it and its success, cancel, error, empty and disconnected states.`]),
  ]);
}

describe('every screen is opened by a test and is in the feature map', () => {
  const list = (dir: string, re: RegExp) => (fs.readdirSync(path.join(ROOT, dir), { recursive: true }) as string[]).filter((f) => re.test(f)).sort();

  it('for every route file under src/app', () => {
    const screens = list('src/app', /\.tsx$/).map((f) => f.replace(/\.tsx$/, ''));
    expect(screens.length).toBeGreaterThan(15);   // finding no screens would pass anything
    const loaded = new Set(list('__tests__', /\.test\.tsx$/).flatMap((f) => screensLoaded(f, fs.readFileSync(path.join(__dirname, f), 'utf8'))));
    expect(problems(screens, loaded, fs.readFileSync(path.join(ROOT, MAP), 'utf8'))).toEqual([]);
  });

  it('the map has no screen that is gone', () => {
    const named = new Set([...fs.readFileSync(path.join(ROOT, MAP), 'utf8').matchAll(/src\/app\/[\w()[\]/-]+\.tsx/g)].map((m) => m[0]));
    expect([...named].filter((f) => !fs.existsSync(path.join(ROOT, f)))).toEqual([]);
  });

  it('reads a require or an import, and not a comment or a list of names', () => {
    expect(screensLoaded('a.test.tsx', "const S = require('../src/app/crank/[id]').default;")).toEqual(['crank/[id]']);
    expect(screensLoaded('a.test.tsx', "import S from '../src/app/how';")).toEqual(['how']);
    expect(screensLoaded('a.test.tsx', "// require('../src/app/how')\nconst R = ['../src/app/how'];")).toEqual([]);
  });

  it('a planted screen is found, once for the test and once for the map', () => {
    const found = problems(['how', 'brand-new'], new Set(['how']), '`src/app/how.tsx`');
    expect(found).toHaveLength(2);
    expect(found[0]).toMatch(/^src\/app\/brand-new\.tsx is a screen no test opens\./);
    expect(found[1]).toMatch(/^src\/app\/brand-new\.tsx is not in docs\/FEATURE_MAP\.md\./);
  });
});
