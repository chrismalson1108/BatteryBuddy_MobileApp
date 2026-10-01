/**
 * [source-text] No screen subscribes to the whole store.
 *
 * ⚠️ A BARE useApp() RE-RENDERS ITS SCREEN ON EVERY STORE WRITE, and the store
 * writes telemetry at 2 Hz. Nine screens did it, so the hidden Fleet, Alerts
 * and Settings tabs re-rendered at the telemetry rate behind whatever was on
 * screen, and React Compiler could not rescue the busiest ones (W2-064). Each
 * screen now selects only the fields it reads - a single-field selector or
 * useShallow over a small object.
 *
 * This is a guard over the source, not a behavioural test: it cannot see
 * whether a selector picked the RIGHT fields (tsc does that - a field left out
 * of the object is an unbound name), only that nobody has gone back to the
 * whole-store subscription.
 */
import fs from 'fs';
import path from 'path';

const ROOT = path.join(__dirname, '..');
const APP = path.join(ROOT, 'src/app');

// TODO(app-store-link): commission.tsx is converted in that lane this wave; the
// lead removes this exclusion at integration once both have merged.
const SKIP = new Set(['src/app/commission.tsx']);

function tsxFiles(dir: string): string[] {
  const out: string[] = [];
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    const p = path.join(dir, e.name);
    if (e.isDirectory()) out.push(...tsxFiles(p));
    else if (e.name.endsWith('.tsx')) out.push(p);
  }
  return out;
}

const FILES = tsxFiles(APP).map((f) => path.relative(ROOT, f).replace(/\\/g, '/'));

test('the scan actually found the route files', () => {
  // Without this a bad path makes every assertion below pass vacuously.
  expect(FILES.length).toBeGreaterThan(15);
  expect(FILES).toContain('src/app/diagnostics.tsx');
  expect(FILES).toContain('src/app/(tabs)/index.tsx');
});

// ⚠️ AN IDENTITY SELECTOR IS A BARE useApp() IN DISGUISE. `useApp(s => s)` (or
// the same inside useShallow, which then compares every top-level field,
// telemetry included) passes a selector and still subscribes to the whole
// store, so the bare-call check alone could be defeated by it.
const IDENTITY = /\buseApp\s*\(\s*(?:useShallow\s*\(\s*)?\(?\s*(\w+)\s*(?::[^)=]*)?\)?\s*=>\s*\(?\s*\1\s*\)?\s*\)/;

test('the identity-selector pattern catches the spellings it exists for', () => {
  for (const bad of [
    'useApp(s => s)', 'useApp((s) => s)', 'useApp((state) => (state))',
    'useApp(useShallow((s) => s))', 'useApp( (s: AppState) => s )',
  ]) expect(bad).toMatch(IDENTITY);
  for (const ok of [
    'useApp((s) => s.transport)', 'useApp(useShallow((s) => ({ fleet: s.fleet })))',
  ]) expect(ok).not.toMatch(IDENTITY);
});

describe('every useApp call passes a selector', () => {
  for (const rel of FILES) {
    if (SKIP.has(rel)) continue;
    test(rel, () => {
      const src = fs.readFileSync(path.join(ROOT, rel), 'utf8');
      // Comments explain the rule and must not trip the guard that enforces it.
      const code = src.replace(/\/\*[\s\S]*?\*\//g, '').replace(/\/\/.*$/gm, '');
      expect(code).not.toMatch(/\buseApp\s*\(\s*\)/);
      expect(code).not.toMatch(IDENTITY);
    });
  }
});
