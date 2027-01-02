/**
 * Every test in this repo runs: none is focused, switched off or left as a stub.
 *
 * CLAUDE.md: "Never weaken, skip or delete a test to make it pass." It was prose only. One `it.only` left behind is the
 * worst case: the suite stays green while every other test in that file silently stops running.
 *
 * ALLOWED: `(haveData ? it : it.skip)(...)`, a test that needs something this machine may not have. The choice has to be
 * a real condition; `false ? it : it.skip` is a switched-off test.
 *
 * It reads the syntax tree, not the text, so a comment about `it.todo` or a local function called `fit` is not a finding.
 */
import * as fs from 'fs';
import * as path from 'path';
import * as ts from 'typescript';

const RUNNERS = new Set(['it', 'test', 'describe']);
const ALIASES: Record<string, string> = {
  fit: 'focused', fdescribe: 'focused', xit: 'switched off', xtest: 'switched off', xdescribe: 'switched off',
};
const ADVICE: Record<string, string> = {
  only: 'every other test in the file silently stops running. Remove .only.',
  focused: 'every other test in the file silently stops running. Use the plain name.',
  skip: 'a switched-off test protects nothing. Fix the code or the test. If it needs data this machine may not have, write (condition ? it : it.skip).',
  'switched off': 'a switched-off test protects nothing. Fix the code or the test.',
  todo: 'a stub reads as coverage. Write the test, or record the gap in OPEN_WORK.md.',
  failing: 'it records a bug as expected behaviour. Fix the bug, or record it in OPEN_WORK.md.',
};

/** True in a branch of `condition ? a : b` whose condition is not a constant. */
function chosenByCondition(node: ts.Node): boolean {
  let child: ts.Node = node;
  for (let p = node.parent; p; child = p, p = p.parent) {
    if (ts.isParenthesizedExpression(p)) continue;
    if (!ts.isConditionalExpression(p) || p.condition === child) return false;
    const c = p.condition.kind;
    return ![ts.SyntaxKind.TrueKeyword, ts.SyntaxKind.FalseKeyword, ts.SyntaxKind.NullKeyword, ts.SyntaxKind.NumericLiteral,
      ts.SyntaxKind.StringLiteral].includes(c);
  }
  return false;
}

/** `it.only`, `test.only.each`, `describe['skip']` -> the runner and the modifier. */
function modifierOf(n: ts.Node): string | null {
  let name: string; let on: ts.Expression;
  if (ts.isPropertyAccessExpression(n)) { name = n.name.text; on = n.expression; }
  else if (ts.isElementAccessExpression(n) && ts.isStringLiteralLike(n.argumentExpression)) { name = n.argumentExpression.text; on = n.expression; }
  else return null;
  if (!['only', 'skip', 'todo', 'failing'].includes(name)) return null;
  while (ts.isPropertyAccessExpression(on)) on = on.expression;   // it.concurrent.only
  return ts.isIdentifier(on) && RUNNERS.has(on.text) ? name : null;
}

function findings(file: string, source: string): string[] {
  const sf = ts.createSourceFile(file, source, ts.ScriptTarget.Latest, true, file.endsWith('x') ? ts.ScriptKind.TSX : ts.ScriptKind.TS);
  const declared = new Set<string>();
  const hits: { node: ts.Node; what: string; advice: string }[] = [];
  const visit = (n: ts.Node): void => {
    if ((ts.isFunctionDeclaration(n) || ts.isVariableDeclaration(n) || ts.isParameter(n) || ts.isImportSpecifier(n) || ts.isBindingElement(n))
      && n.name && ts.isIdentifier(n.name)) declared.add(n.name.text);
    const mod = modifierOf(n);
    if (mod && !(mod === 'skip' && chosenByCondition(n))) hits.push({ node: n, what: n.getText(sf), advice: ADVICE[mod] });
    // Called, or `fit.each`: an object key or a label of that name runs nothing.
    if (ts.isIdentifier(n) && ALIASES[n.text]
      && (ts.isCallExpression(n.parent) || ts.isPropertyAccessExpression(n.parent)) && n.parent.expression === n) {
      hits.push({ node: n, what: n.text, advice: ADVICE[ALIASES[n.text]] });
    }
    ts.forEachChild(n, visit);
  };
  visit(sf);
  return hits.filter((h) => !declared.has(h.what))
    .map((h) => `${file}:${sf.getLineAndCharacterOfPosition(h.node.getStart(sf)).line + 1} ${h.what}: ${h.advice}`);
}

describe('no test is focused, switched off or a stub', () => {
  it('in __tests__', () => {
    const files = (fs.readdirSync(__dirname, { recursive: true }) as string[]).filter((f) => /\.test\.tsx?$/.test(f)).sort();
    expect(files.length).toBeGreaterThan(300);   // finding no files would pass anything
    expect(files.flatMap((f) => findings(`__tests__/${f}`, fs.readFileSync(path.join(__dirname, f), 'utf8')))).toEqual([]);
  });

  it.each([
    ['it.only("a", f)', 'it.only'],
    ['test.only.each([1])("a", f)', 'test.only'],
    ['describe["only"]("a", f)', 'describe["only"]'],
    ['it.concurrent.only("a", f)', 'it.concurrent.only'],
    ['fdescribe("a", f)', 'fdescribe'],
    ['it.skip("a", f)', 'it.skip'],
    ['xit("a", f)', 'xit'],
    ['fit.each([1])("a", f)', 'fit'],
    ['const run = false ? it : it.skip', 'it.skip'],
    ['it.todo("a")', 'it.todo'],
    ['it.failing("a", f)', 'it.failing'],
  ])('finds %s', (source, what) => {
    const found = findings('planted.test.ts', `\n${source}`);
    expect(found).toHaveLength(1);
    expect(found[0].startsWith(`planted.test.ts:2 ${what}: `)).toBe(true);
  });

  it.each([
    ['a condition', '(haveData ? it : it.skip)("a", f)'],
    ['a condition kept in a variable', 'const run = process.env.DIR ? describe : describe.skip'],
    ['a comment', '// it.todo("later")\nit("a", f)'],
    ['a local function called fit', 'function fit(x: number) { return x; }\nfit(2)'],
    ['an object key called fit', 'const row = { fit: 1 };\nrow.fit'],
    ['another object with .only', 'options.only'],
  ])('leaves %s alone', (_what, source) => {
    expect(findings('planted.test.ts', source)).toEqual([]);
  });
});
