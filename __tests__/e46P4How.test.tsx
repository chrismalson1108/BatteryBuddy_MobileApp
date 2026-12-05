/**
 * E46 P4 (spec C.6, optional): "How BatteryBuddy measures", reached from Settings › Advanced. Every sentence on the
 * page is pinned here, word for word, so a change to what the app says about its own method is a deliberate one (and
 * Chris reads it in the PR). The tiers are rendered from TIER_LABEL / TIER_TEXT, never retyped, and the page carries no
 * number at all: no live one, and no fixed current offset (the deprecated 0.2 A understates the unzeroed band).
 */
import React from 'react';
import { StyleSheet } from 'react-native';
import TestRenderer, { act, type ReactTestRenderer } from 'react-test-renderer';

jest.mock('expo-router', () => ({ useNavigation: () => ({ setOptions: jest.fn() }) }));

import { TIER_LABEL, TIER_TEXT } from '../src/domain/qualifier';
import { MEASURE } from '../src/ui/layout';
import { setWindow } from '../test-utils/window';

function textOf(node: any): string {
  if (node == null || typeof node === 'boolean') return '';
  if (typeof node === 'string' || typeof node === 'number') return String(node);
  if (Array.isArray(node)) return node.map(textOf).join('');
  return textOf(node.props?.children ?? null);
}
const texts = (r: ReactTestRenderer) => r.root.findAll((n) => (n.type as unknown) === 'Text').map((n) => textOf(n));

const PAGE = [
  'Engine start',
  'Voltage and current are sampled at the same instant, so R = ΔV ÷ ΔI.',
  'State of charge',
  'The resting voltage after the battery settles, and between rests the monitor\'s count of current in and out, which drifts over time, most of all before the monitor is zeroed.',
  'A resting reading is refused when the settling curve does not look like a battery\'s.',
  'How sure each number is',
  'Confirmed', 'Measured directly at its reference condition with every input calibrated.',
  'Good', 'Measured directly; an uncalibrated input is included in the range.',
  'Estimated', 'Calculated by a model or away from its reference condition; the range is what validation supports.',
  'Rough', 'An indication only; the true value may lie outside the range on this battery.',
  'Withheld', 'No number.',
  'What we don\'t claim yet',
  'Current readings carry an offset that depends on the monitor and its temperature. Zeroing the monitor makes it smaller; it does not remove it.',
  'A new battery\'s health starts as an early estimate, and the app says how sure it is each time.',
];

let tree: ReactTestRenderer | null = null;
afterEach(async () => { if (tree) { const t = tree; tree = null; await act(async () => { t.unmount(); }); } });

describe('How BatteryBuddy measures', () => {
  it('says exactly these sentences, in this order, and nothing else', async () => {
    const How = require('../src/app/how').default;
    await act(async () => { tree = TestRenderer.create(<How />); });
    expect(texts(tree!)).toEqual(PAGE);
  });

  it('the tiers come from the domain, not a copy of it', () => {
    const { HOW_TIERS, howTierSentence } = require('../src/app/how');
    for (const tier of HOW_TIERS.filter((x: string) => x !== 'withheld')) {
      expect(howTierSentence(tier)).toBe(TIER_TEXT[tier as keyof typeof TIER_TEXT]);
      expect(PAGE).toContain(TIER_LABEL[tier as keyof typeof TIER_LABEL]);
    }
    expect(TIER_TEXT.withheld.startsWith('No number')).toBe(true);
    expect(howTierSentence('withheld')).toBe('No number.');
  });

  it('no number on the page: not live, and no fixed current offset (bands.ts sizes it per monitor and temperature)', () => {
    expect(PAGE.join(' ').match(/\d/g)).toBeNull();
    expect(PAGE.join(' ')).not.toMatch(/±|\bmA\b/);
  });

  it('E52: nothing about a parked or idle draw - the parked current cannot be measured, so the page claims none', () => {
    expect(PAGE.join(' ')).not.toMatch(/park|idle|draw|parasitic|drain/i);
  });

  it('never says zeroing ends the current error: a zeroed board keeps a band (bands.ts) and a drift (zeroDriftCaveat)', () => {
    const { HOW_CHARGE, HOW_NOT_CLAIMED } = require('../src/app/how');
    const all = [...HOW_CHARGE, ...HOW_NOT_CLAIMED].join(' ');
    expect(all).not.toMatch(/until the monitor is zeroed/);
    expect(all).toContain('it does not remove it');
  });

  it('the reading column, every sentence capped at MEASURE, at 1032', async () => {
    setWindow(1032, 1376);
    const How = require('../src/app/how').default;
    await act(async () => { tree = TestRenderer.create(<How />); });
    const sc = tree!.root.findAll((n) => n.props?.testID === 'how-scroll' && n.props?.contentContainerStyle != null)[0];
    expect(StyleSheet.flatten(sc.props.contentContainerStyle).maxWidth).toBe(680 + 64);
    for (const n of tree!.root.findAll((x) => (x.type as unknown) === 'Text' && textOf(x).length >= 40)) {
      let capped = false;
      for (let p: any = n; p; p = p.parent) {
        if (typeof p.type === 'string' && (StyleSheet.flatten(p.props.style)?.maxWidth ?? Infinity) <= MEASURE) { capped = true; break; }
      }
      expect([textOf(n), capped]).toEqual([textOf(n), true]);
    }
  });
});
