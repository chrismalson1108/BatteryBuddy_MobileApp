/**
 * The CDR row shows what it calculated - V0/V1/V2 - even when it refuses.
 *
 * Chris, 2026-10-07: on a rest the CDR method refuses (Luke's 10-06 rest, two
 * current draws in it) the comparison's CDR row was a bare dash, so the four
 * methods could not be compared against the rested voltage. These pin:
 *   - cdrWorkings() names the gate that actually fired, and its `volts` IS
 *     aitken()'s, so the panel and the number cannot disagree;
 *   - a refused row still carries no value - the windows are inputs, labelled
 *     as such, never a fourth prediction;
 *   - an accepted row shows the same windows beside its answer.
 *
 * Then, the same day: "the predicted OCV voltage must be shown, not blank".
 * `formulaVolts` is the formula's own result, kept on refusal and shown in the
 * headline marked "not accepted"; `volts` (and so MethodResult.value) stays
 * null, and only a missing window or a vanishing second difference leaves no
 * number at all.
 */
import React from 'react';
import TestRenderer, { act } from 'react-test-renderer';

import { aitken, cdrWorkings, CDR_REFUSAL_TEXT, ocvEstimates, type RestPoint } from '../src/domain/ocvFit';
import { ocvMethods } from '../src/domain/methods';
import { MethodComparison } from '../src/ui/MethodComparison';

/** The formula itself, written out independently of ocvFit. */
const formula = (v0: number, v1: number, v2: number) => (v0 * v2 - v1 * v1) / (v0 - 2 * v1 + v2);

/** Five samples per window at the given levels, plus a stretch past 65 min. */
const windows = (v0: number | null, v1: number | null, v2: number | null): RestPoint[] => [
  ...(v0 == null ? [] : [6, 10, 15, 20, 24].map((t) => ({ t, volts: v0, tempC: null }))),
  ...(v1 == null ? [] : [26, 30, 35, 40, 44].map((t) => ({ t, volts: v1, tempC: null }))),
  ...(v2 == null ? [] : [46, 50, 55, 60, 64].map((t) => ({ t, volts: v2, tempC: null }))),
];

describe('cdrWorkings names the rule that refused, and agrees with aitken', () => {
  const cases: [string, RestPoint[], string | null][] = [
    ['accepted, falling', windows(12.3151, 12.2712, 12.2550), null],
    ['accepted, rising (CDR slide)', windows(12.262, 12.298, 12.3085), null],
    ['a window with no readings', windows(12.30, 12.28, null), 'missing'],
    ['equal steps: second difference vanishes', windows(12.30, 12.28, 12.26), 'flat-curvature'],
    ['first step under 4 mV', windows(12.300, 12.297, 12.296), 'first-step'],
    ['changed direction (a draw mid-rest)', windows(12.30, 12.25, 12.27), 'turned'],
    ['decay ratio over 0.70', windows(12.300, 12.260, 12.231), 'not-slowing'],
    ['more than 0.5 V past V2', windows(11.60, 12.00, 12.276), 'too-far'],
    ['speeding up: 2026-09-26 overnight', windows(12.1797, 12.1781, 12.1755), 'first-step'],
  ];
  it.each(cases)('%s', (_name, rest, why) => {
    const w = cdrWorkings(rest, false);
    expect(w.refusal).toBe(why);
    expect(w.volts).toBe(aitken(rest, false));
    if (why) expect(w.volts).toBeNull();
    else expect(w.volts).not.toBeNull();
    // The formula's number exists unless there was nothing to divide.
    if (why === 'missing' || why === 'flat-curvature') expect(w.formulaVolts).toBeNull();
    else expect(w.formulaVolts).not.toBeNull();
    if (!why) expect(w.formulaVolts).toBe(w.volts);
    expect(CDR_REFUSAL_TEXT[(why ?? 'missing') as keyof typeof CDR_REFUSAL_TEXT]).toBeTruthy();
  });

  it('a refused rest keeps the formula\'s own number, and it is the formula', () => {
    const w = cdrWorkings(windows(12.30, 12.25, 12.27), false);
    expect(w.refusal).toBe('turned');
    expect(w.volts).toBeNull();
    expect(w.formulaVolts!).toBeCloseTo(formula(12.30, 12.25, 12.27), 9);
    // 'band': outside 10.5-13.5 V, still a number the formula produced.
    const b = cdrWorkings(windows(12.30, 12.20, 12.1005), false);
    expect(b.refusal).toBe('band');
    expect(b.formulaVolts!).toBeCloseTo(formula(12.30, 12.20, 12.1005), 6);
    expect(b.formulaVolts!).toBeLessThan(10.5);
  });

  it('the refused number reaches no MethodResult.value', () => {
    const ms = ocvMethods(windows(12.30, 12.25, 12.27));
    for (const id of ['cdr-aitken-raw', 'cdr-aitken-25c']) {
      const m = ms.find((x) => x.id === id)!;
      expect(m.value).toBeNull();
      expect(m.cdr!.formulaVolts).not.toBeNull();
    }
  });

  it('keeps the window averages when it refuses', () => {
    const w = cdrWorkings(windows(12.30, 12.25, 12.27), false);
    expect(w.windows.map((x) => [x.fromMin, x.toMin])).toEqual([[5, 25], [25, 45], [45, 65]]);
    expect(w.windows[0].volts).toBeCloseTo(12.30, 6);
    expect(w.windows[1].volts).toBeCloseTo(12.25, 6);
    expect(w.windows[2].volts).toBeCloseTo(12.27, 6);
    expect(w.windows.map((x) => x.n)).toEqual([5, 5, 5]);
  });

  it('a missing window is null with zero readings, not a zero volt average', () => {
    const w = cdrWorkings(windows(12.30, 12.28, null), false);
    expect(w.windows[2]).toEqual({ fromMin: 45, toMin: 65, volts: null, n: 0 });
  });

  it('the 25 C row windows its own corrected samples', () => {
    const rest = windows(12.3151, 12.2712, 12.2550).map((p) => ({ ...p, tempC: 35 }));
    const raw = cdrWorkings(rest, false).windows[0].volts!;
    const c25 = cdrWorkings(rest, true).windows[0].volts!;
    expect(raw).not.toBeCloseTo(c25, 4);
  });

  it('both CDR estimates carry their workings; no other method does', () => {
    const est = ocvEstimates(windows(12.30, 12.25, 12.27));
    expect(est.filter((e) => e.cdr).map((e) => e.id)).toEqual(['cdr-aitken-raw', 'cdr-aitken-25c']);
  });
});

describe('the comparison card', () => {
  const textOf = (node: any): string => {
    if (node == null) return '';
    if (typeof node === 'string' || typeof node === 'number') return String(node);
    if (Array.isArray(node)) return node.map(textOf).join(' ');
    return textOf(node.children ?? null);
  };
  const render = (rest: RestPoint[]) => {
    let tree: TestRenderer.ReactTestRenderer;
    act(() => { tree = TestRenderer.create(<MethodComparison title="Other ways to predict it" methods={ocvMethods(rest)} />); });
    const text = textOf(tree!.toJSON());
    act(() => tree!.unmount());
    return text;
  };

  it('a refused CDR row headlines the formula\'s number, marked not accepted, with the reason and windows', () => {
    const rest = windows(12.30, 12.25, 12.27);
    const methods = ocvMethods(rest);
    expect(methods.find((m) => m.primary)!.value).toBeNull();
    const f = formula(12.30, 12.25, 12.27).toFixed(3);
    const text = render(rest);
    // The headline is the number, not a dash.
    expect(text).toMatch(new RegExp(`Other ways to predict it\\s+${f.replace('.', '\\.')} V\\s+not accepted`));
    expect(text).not.toMatch(/Other ways to predict it\s+—/);
    expect(text).toMatch(/diagnostic inputs, not a prediction/);
    expect(text).toContain('12.3000 V');
    expect(text).toContain('12.2500 V');
    expect(text).toContain('12.2700 V');
    expect(text).toContain(`= ${f} V, not accepted`);
    expect(text).toContain(`Refused because ${CDR_REFUSAL_TEXT.turned}`);
    // The 25 C row (no temperatures, so the same windows) shows it too, with its reason.
    expect(text).toMatch(new RegExp(`CDR three windows, at 25 °C\\s+${f.replace('.', '\\.')} V\\s+not accepted\\s+Not accepted: ${CDR_REFUSAL_TEXT.turned}`));
  });

  it('a 25 C row refused while its number exists is never a dash', () => {
    const rest = windows(12.30, 12.25, 12.27).map((p) => ({ ...p, tempC: 20 }));
    const text = render(rest);
    const f25 = cdrWorkings(rest, true).formulaVolts!.toFixed(3);
    expect(text).toMatch(new RegExp(`CDR three windows, at 25 °C\\s+${f25.replace('.', '\\.')} V\\s+not accepted`));
  });

  it('an accepted CDR row shows the same windows beside its answer', () => {
    const text = render(windows(12.3151, 12.2712, 12.2550));
    expect(text).toMatch(/Other ways to predict it\s+12\.246 V/);
    expect(text).toMatch(/The window averages it used/);
    expect(text).toContain('12.3151 V');
    expect(text).toContain('12.2712 V');
    expect(text).toContain('12.2550 V');
    expect(text).not.toMatch(/diagnostic inputs/);
    expect(text).toMatch(/= 12\.246 V/);
  });

  it('a missing window says so instead of printing a number', () => {
    const text = render(windows(12.30, 12.28, null));
    expect(text).toMatch(/no readings/);
    expect(text).toContain(`No number: ${CDR_REFUSAL_TEXT.missing}`);
    expect(text).toMatch(/Other ways to predict it\s+—/);
    expect(text).not.toMatch(/not accepted/);
  });

  it('flat curvature has no number either, and says why', () => {
    const text = render(windows(12.30, 12.28, 12.26));
    expect(text).toContain(`No number: ${CDR_REFUSAL_TEXT['flat-curvature']}`);
    expect(text).toMatch(/Other ways to predict it\s+—/);
    expect(text).not.toMatch(/not accepted/);
  });
});
