/**
 * QualifiedFigure renders the number, the range, the tier pill and - on tap -
 * the term sheet with each term's size, source kind and citation, and the
 * "To improve" line (B1.5). ArcGauge draws the band under the value arc and
 * its two edges as ticks over it.
 */
import React from 'react';
import TestRenderer, { act } from 'react-test-renderer';

import { Chemistry } from '../src/device/contract';
import { beyond12hTerm, settlingTerm, socFromVoltsBand, tempcoTerm, voltsTerms } from '../src/domain/bands';
import { PROVENANCE } from '../src/domain/provenance';
import { qualify, type Band } from '../src/domain/qualifier';
import { QualifiedFigure, termText } from '../src/ui/QualifiedFigure';
import { ArcGauge } from '../src/ui/components';

const merge = (...bs: Band[]): Band => ({ terms: bs.flatMap((x) => x.terms), caps: [...new Set(bs.flatMap((x) => x.caps))] });
const texts = (tree: TestRenderer.ReactTestRenderer) =>
  tree.root.findAll((n) => (n.type as unknown) === 'Text').map((n) => (n.children as unknown[]).join('')).join('\n');

describe('QualifiedFigure', () => {
  const v = merge(voltsTerms({ voltsCalibrated: false, volts: 12.62, isEma: false }), settlingTerm(12), beyond12hTerm(), tempcoTerm(45, 12));
  const r = socFromVoltsBand(12.62, v, Chemistry.Flooded, 45);
  const q = qualify('charge_pct', r.value, r.terms, r.caps, { constituents: r.constituents });

  test('the number, the range and the pill; the sheet opens on tap', () => {
    let tree: TestRenderer.ReactTestRenderer;
    act(() => { tree = TestRenderer.create(<QualifiedFigure q={q} label="Charge" />); });
    const before = texts(tree!);
    expect(q.tier).toBe('rough');
    expect(before).toMatch(/≈\d+%/);
    expect(before).toMatch(/Range \d+–\d+%/);
    expect(before).toMatch(/Rough/);
    expect(tree!.root.findAll((n) => n.props.testID === 'qualified-sheet')).toHaveLength(0);
    act(() => { tree!.root.findByProps({ accessibilityRole: 'button' }).props.onPress(); });
    const after = texts(tree!);
    expect(after).toMatch(/Resting voltage band through the OCV table/);
    expect(after).toMatch(/not yet resolved/);
    expect(after).toContain(`${PROVENANCE['ocv-band'].kind}: ${PROVENANCE['ocv-band'].citation}`);
    expect(after).toMatch(/To improve: /);
    expect(after).toMatch(/An indication only/);
    // B1.5 review: the 'ocv-band' citation promises its constituents; the sheet lists them in volts.
    expect(tree!.root.findAll((n) => n.props.testID === 'qualified-constituents').length).toBeGreaterThan(0);
    expect(after).toMatch(/Battery temperature and its OCV tempco/);
    expect(after).toMatch(/The voltage keeps falling after 12 h/);
    expect(after).toMatch(/−162 mV \/ \+0 mV/);
    expect(after).toContain(`${PROVENANCE['ocv-tempco'].kind}: ${PROVENANCE['ocv-tempco'].citation}`);
    expect(after).toContain(PROVENANCE['ocv-tempco'].remedy!);
    act(() => tree!.unmount());
  });

  test('a withheld figure shows a dash and the reason, no range', () => {
    let tree: TestRenderer.ReactTestRenderer;
    const w = qualify('charge_pct', 80, [], ['no-rating']);
    act(() => { tree = TestRenderer.create(<QualifiedFigure q={w} />); });
    const t = texts(tree!);
    expect(t).toMatch(/^—$/m);
    expect(t).toMatch(/No number: no battery rating\./);
    expect(t).not.toMatch(/Range/);
    expect(t).toMatch(/Withheld/);
    act(() => tree!.unmount());
  });

  test('E12 (Chris, 2026-11-04): a health_pct withheld only for a range wider than the Rough bar still shows its number, with no range since E21', () => {
    let tree: TestRenderer.ReactTestRenderer;
    // health_pct is on LINEAR_FALLBACK: one term's lo/hi (31/5) pass straight through as the combined
    // half-widths. max(31, 5) = 31 exceeds the 30-point Rough bar, so this is the width-withheld path.
    const wShown = qualify('health_pct', 60, [{ id: 'derate', label: 'x', kind: 'bound', lo: 31, hi: 5, resolved: true }]);
    expect(wShown.tier).toBe('withheld');
    expect(wShown.wideRangeFigure).toEqual({ value: 60, lo: 29, hi: 65 });
    act(() => { tree = TestRenderer.create(<QualifiedFigure q={wShown} />); });
    const t = texts(tree!);
    expect(t).not.toMatch(/^—$/m);
    expect(t).toMatch(/≈60%/);
    // E21 (Chris, 2026-11-05): the number stays, the range does not.
    expect(t).not.toMatch(/25–65%/);
    expect(t).toMatch(/An estimate: what a new battery reads has not been measured/);
    // Still pilled "Withheld": the tier itself did not change, only the number's visibility.
    expect(t).toMatch(/Withheld/);
    act(() => tree!.unmount());
  });

  test('term sizes in the figure\'s units (a sigma shown at 2 sigma)', () => {
    expect(termText({ quantity: 'rest_volts' }, { id: 'relax-beyond-12h', label: 'x', kind: 'bound', lo: 0.162, hi: 0, resolved: false })).toBe('−162 mV / +0 mV');
    expect(termText({ quantity: 'r_mohm' }, { id: 'r-repeat', label: 'x', kind: 'sigma', lo: 0.1, hi: 0.1, resolved: true })).toBe('±0.20 mΩ');
  });
});

describe('ArcGauge caption', () => {
  // "Rough, as of 15 min ago" painted across the arc (Chris, 2026-11-04): the caption sat inside the ring's fixed box.
  it('renders outside the ring box, so no caption can overlap the dial', () => {
    let tree: TestRenderer.ReactTestRenderer;
    act(() => { tree = TestRenderer.create(<ArcGauge value={0.95} color="#0a0" label="≈95%" size={140} caption="Rough, as of 15 min ago" />); });
    const ring = tree!.root.findAll((n) => (n.type as unknown as string) === 'View' && n.props.style?.height === 140)[0];
    expect(ring).toBeDefined();
    expect(ring.findAll((n) => n.props.children === 'Rough, as of 15 min ago')).toHaveLength(0);
    expect(tree!.root.findAll((n) => (n.type as unknown as string) === 'Text' && n.props.children === 'Rough, as of 15 min ago')).toHaveLength(1);
  });
  it('the band edge ticks can be turned off; the band itself stays', () => {
    let tree: TestRenderer.ReactTestRenderer;
    act(() => { tree = TestRenderer.create(<ArcGauge value={0.85} color="#0a0" label="85%" band={[0.6, 0.9]} showBandEdges={false} />); });
    expect(tree!.root.findAll((n) => n.props.testID === 'arc-band-edge')).toHaveLength(0);
    expect(tree!.root.findAll((n) => n.props.testID === 'arc-band').length).toBeGreaterThan(0);
  });
});

describe('ArcGauge band', () => {
  test('both band edges are drawn AFTER the opaque value arc, so the low edge is never covered (B1.5 review)', () => {
    let tree: TestRenderer.ReactTestRenderer;
    act(() => { tree = TestRenderer.create(<ArcGauge value={0.85} color="#0a0" label="85%" band={[0.6, 0.95]} />); });
    const paths = tree!.root.findAll((n) => (n.type as unknown) === 'Path' || (typeof n.type === 'function' && n.type.name === 'Path'), { deep: true })
      .filter((n, i, a) => a.findIndex((m) => m.props === n.props) === i);
    const order = paths.map((n) => n.props.testID ?? (n.props.strokeOpacity == null && n.props.strokeWidth === 12 && n.props.stroke === '#0a0' ? 'value' : 'other'));
    const value = order.indexOf('value');
    const edges = order.map((x, i) => (x === 'arc-band-edge' ? i : -1)).filter((i) => i >= 0);
    expect(value).toBeGreaterThanOrEqual(0);
    expect(edges).toHaveLength(2);
    for (const i of edges) expect(i).toBeGreaterThan(value);
    act(() => { tree!.update(<ArcGauge value={0.85} color="#0a0" label="85%" />); });
    expect(tree!.root.findAll((n) => n.props.testID === 'arc-band-edge')).toHaveLength(0);
    act(() => tree!.unmount());
  });
  test('draws the band arc only when a band is given', () => {
    let tree: TestRenderer.ReactTestRenderer;
    act(() => { tree = TestRenderer.create(<ArcGauge value={0.7} color="#0a0" label="70%" band={[0.6, 0.8]} />); });
    const band = tree!.root.findAll((n) => n.props.testID === 'arc-band' && n.props.strokeOpacity === 0.3);
    expect(band.length).toBeGreaterThan(0);
    act(() => { tree!.update(<ArcGauge value={0.7} color="#0a0" label="70%" />); });
    expect(tree!.root.findAll((n) => n.props.testID === 'arc-band')).toHaveLength(0);
    act(() => tree!.unmount());
  });
});
