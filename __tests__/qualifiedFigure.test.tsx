/**
 * QualifiedFigure renders the number, the range, the tier pill and - on tap -
 * the term sheet with each term's size, source kind and citation, and the
 * "To improve" line (B1.5). ArcGauge draws the band under the value arc.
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
  const q = qualify('charge_pct', r.value, r.terms, r.caps);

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

  test('term sizes in the figure\'s units (a sigma shown at 2 sigma)', () => {
    expect(termText({ quantity: 'rest_volts' }, { id: 'relax-beyond-12h', label: 'x', kind: 'bound', lo: 0.162, hi: 0, resolved: false })).toBe('−162 mV / +0 mV');
    expect(termText({ quantity: 'r_mohm' }, { id: 'r-repeat', label: 'x', kind: 'sigma', lo: 0.1, hi: 0.1, resolved: true })).toBe('±0.20 mΩ');
  });
});

describe('ArcGauge band', () => {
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
