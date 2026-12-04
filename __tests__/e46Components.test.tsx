/**
 * E46 spec B.3 / B.4 / A.4: the shared components F1 adds or changes.
 *
 * ⚠️ Columns IS ALWAYS THE SAME ELEMENT TREE. Crossing 900 pt (a Stage Manager resize, a rotation) must not remount
 * what is inside: an open "About this chart", a running recovery, the live 60-s buffer. An opened MoreText that is still
 * open after the resize is the proof.
 *
 * ⚠️ textFaint IS NEVER ON A TINT (4.27:1 on badTint): the StatusLine strip and Notice use textDim.
 */
import React from 'react';
import * as RN from 'react-native';
import TestRenderer, { act, type ReactTestInstance, type ReactTestRenderer } from 'react-test-renderer';

import type { BatteryStatus, StatusTone } from '../src/domain/batteryStatus';
import { ChartFrame, ChartLegend, SHORT_FRAME_MAX } from '../src/ui/ChartFrame';
import {
  ArcGauge, Body, Button, Caption, Card, ChoiceChips, Columns, ContentColumn, Disclosure, EmptyState, GridRows, Heading,
  KeyValue, MAX_FONT_SCALE, MAX_FONT_SCALE_FIGURE, MoreText, Notice, Pill, ProgressBar, Section, SectionRow, Skeleton, Stat,
  StatusLine, Title,
} from '../src/ui/components';
import { Glyph, GLYPH_FOR_TONE } from '../src/ui/icons';
import { layoutFor, MEASURE } from '../src/ui/layout';
import { animateLayout, usePulse } from '../src/ui/motion';
import { darkTheme, lightTheme, space, tintOf, toneText, type Theme } from '../src/ui/theme';
import { setWindow } from '../test-utils/window';

const flat = (s: any): Record<string, any> => RN.StyleSheet.flatten(typeof s === 'function' ? s({ pressed: false }) : s) ?? {};
/** The host element with this testID (not the composite that was handed the prop). */
const host = (r: ReactTestRenderer, testID: string) => r.root.findAll((n) => typeof n.type === 'string' && n.props.testID === testID)[0];
/** The nearest host View above an element (a Text's .parent is the composite Text). */
const viewAbove = (n: ReactTestInstance): ReactTestInstance => {
  let p = n.parent;
  while (p && !(p.type === ('View' as unknown))) p = p.parent;
  return p!;
};
const typeName = (n: ReactTestInstance) => (typeof n.type === 'string' ? n.type : (n.type as any).displayName ?? (n.type as any).name);
/** Dark mode through the theme hook (RN's useColorScheme is a getter on the module and cannot be restored once spied). */
const darkMode = () => jest.spyOn(require('../src/ui/theme'), 'useTheme').mockReturnValue(darkTheme);
const textNodes = (r: ReactTestRenderer) => r.root.findAll((n) => (n.type as unknown) === 'Text');
const textOf = (n: ReactTestInstance | string): string => (typeof n === 'string' ? n : n.children.map(textOf).join(''));

const mounted: ReactTestRenderer[] = [];
async function render(el: React.ReactElement): Promise<ReactTestRenderer> {
  let r: ReactTestRenderer | null = null;
  await act(async () => { r = TestRenderer.create(el); });
  mounted.push(r as unknown as ReactTestRenderer);
  return r as unknown as ReactTestRenderer;
}

// Unmount everything a test left mounted: a later Dimensions.set (the default-window reset) must not update it.
afterEach(async () => {
  for (const r of mounted.splice(0)) await act(async () => { try { r.unmount(); } catch { /* already unmounted */ } });
  jest.restoreAllMocks();
});

function status(tone: StatusTone, over: Partial<BatteryStatus> = {}): BatteryStatus {
  return {
    tone, glyph: tone === 'bad' ? 'octagon' : tone === 'watch' ? 'triangle' : tone === 'good' ? 'check' : 'hourglass',
    headline: 'Battery looks healthy', detail: 'Well charged', rule: 'R14', why: [], note: null, ...over,
  };
}

/* ------------------------------------------------------------------ Columns */

describe('Columns', () => {
  const tree = () => (
    <Columns
      testID="cols" splitTestID="cols-split"
      left={<MoreText testID="vehicle-about-toggle"><Body>About text</Body></MoreText>}
      right={<Body>Right side</Body>}
    />
  );
  /** The outer View and the shape under it: exactly two child Views. */
  const shape = (r: ReactTestRenderer) => {
    const outer = r.root.findAll((n) => (n.type as unknown) === 'View' && (n.props.testID === 'cols' || n.props.testID === 'cols-split'))[0];
    return { outer, kids: outer.children.filter((c): c is ReactTestInstance => typeof c !== 'string') };
  };

  it('keeps the same element tree at 899 and 900: an opened MoreText is still open after the resize', async () => {
    await act(async () => { setWindow(899, 1200); });
    const r = await render(tree());
    let s = shape(r);
    expect(s.outer.props.testID).toBe('cols');
    expect(flat(s.outer.props.style).flexDirection).toBe('column');
    expect(s.kids.map(typeName)).toEqual(['View', 'View']);
    const shapeJson = () => JSON.stringify(r.toJSON(), (k, v) => (k === 'style' || k === 'testID' ? undefined : v));
    const toggle = r.root.findAll((n) => n.props.testID === 'vehicle-about-toggle' && typeof n.props.onPress === 'function' && n.props.accessibilityState)[0];
    await act(async () => { toggle.props.onPress(); });
    expect(textNodes(r).map(textOf)).toContain('About text');
    const open899 = shapeJson();

    await act(async () => { setWindow(900, 1200); });
    s = shape(r);
    expect(s.outer.props.testID).toBe('cols-split');
    expect(flat(s.outer.props.style).flexDirection).toBe('row');
    expect(s.kids.map(typeName)).toEqual(['View', 'View']);
    expect(s.kids.map((k) => flat(k.props.style).flex)).toEqual([1, 1]);
    // Still open: nothing under it was remounted. Ignoring styles and testIDs, the rendered tree is identical.
    expect(textNodes(r).map(textOf)).toContain('About text');
    expect(shapeJson()).toBe(open899);
    // And back across, the same.
    await act(async () => { setWindow(899, 1200); });
    expect(shape(r).outer.props.testID).toBe('cols');
    expect(textNodes(r).map(textOf)).toContain('About text');
    expect(shapeJson()).toBe(open899);
    await act(async () => { r.unmount(); });
  });

  it("when='medium' goes side by side from 600", async () => {
    await act(async () => { setWindow(744, 1133); });
    const r = await render(<Columns when="medium" testID="c" splitTestID="c-split" left={<Body>L</Body>} right={<Body>R</Body>} />);
    expect(r.root.findAll((n) => n.props.testID === 'c-split').length).toBeGreaterThan(0);
    await act(async () => { r.unmount(); });
  });
});

/* ------------------------------------------------------------------ StatusLine */

const THEMES: readonly ['light' | 'dark', Theme][] = [['light', lightTheme], ['dark', darkTheme as unknown as Theme]];

describe('StatusLine', () => {

  it.each(THEMES)('%s: tinted never uses textFaint; the strip is the tone\'s tint, radius 12, padding 12; the headline is the tone\'s text', async (mode, t) => {
    if (mode === 'dark') darkMode();
    for (const tone of ['bad', 'watch'] as const) {
      for (const size of ['hero', 'card'] as const) {
        const r = await render(<StatusLine status={status(tone, { headline: 'Charge is low', detail: 'Drive or charge it soon' })} size={size} tinted updatedText="Updated 6 min ago" />);
        const strip = flat(host(r, 'status-line').props.style);
        expect([tone, size, strip.backgroundColor, strip.borderRadius, strip.padding]).toEqual([tone, size, tintOf(t, tone), 12, 12]);
        const colors = textNodes(r).map((n) => flat(n.props.style).color);
        expect(colors).not.toContain(t.textFaint);
        expect(flat(host(r, 'status-line-headline').props.style).color).toBe(toneText(t, tone));
        expect(flat(host(r, 'status-line-detail').props.style).color).toBe(t.textDim);
        expect(flat(host(r, 'status-line-updated').props.style).color).toBe(t.textDim);
        await act(async () => { r.unmount(); });
      }
    }
  });

  it('a good or neutral status is never tinted, whatever is passed', async () => {
    for (const tone of ['good', 'neutral'] as const) {
      const r = await render(<StatusLine status={status(tone)} size="hero" tinted />);
      expect(flat(host(r, 'status-line').props.style).backgroundColor).toBeUndefined();
      await act(async () => { r.unmount(); });
    }
  });

  it('one accessible element, read as "Status: ...", with the explicit glyph; the detail is capped at MEASURE', async () => {
    const r = await render(<StatusLine status={status('good')} size="hero" updatedText="Updated 6 min ago" testID="vehicle-status" />);
    const el = host(r, 'vehicle-status');
    expect(el.props.accessible).toBe(true);
    expect(el.props.accessibilityLabel).toBe('Status: Battery looks healthy. Well charged. Updated 6 min ago.');
    expect(r.root.findAll((n) => n.props.testID === 'vehicle-status-glyph' && n.props.accessibilityElementsHidden === true).length).toBeGreaterThan(0);
    expect(r.root.findByType(Glyph).props.name).toBe('check');
    expect(flat(host(r, 'vehicle-status-detail').props.style).maxWidth).toBe(MEASURE);
    // The hero headline is L.type.status (20 at the 390-pt Jest window).
    expect(flat(host(r, 'vehicle-status-headline').props.style).fontSize).toBe(layoutFor(390, 844).type.status);
    await act(async () => { r.unmount(); });
    // A triangle in the bad tone stays a triangle: the glyph is the rule's, not the tone's default.
    const tri = await render(<StatusLine status={status('bad', { glyph: 'triangle' })} size="card" />);
    expect(tri.root.findByType(Glyph).props.name).toBe('triangle');
    expect(host(tri, 'status-line').props.accessibilityLabel).toBe('Status: Battery looks healthy. Well charged.');
    await act(async () => { tri.unmount(); });
  });
});

/* ------------------------------------------------------------------ Stat, Pill, Button, Card */

describe('Stat', () => {
  it('three Stats fit a 320-pt window: minWidth 72, and 3 x 72 + 2 gaps <= 256', async () => {
    const r = await render(<RN.View><Stat label="Voltage" value="12.61" unit="V" /><Stat label="Current" value="-0.10" unit="A" /><Stat label="Monitor temp" value="21" unit="°C" /></RN.View>);
    const stats = r.root.findAllByType(Stat);
    const mins = stats.map((s) => flat(s.children.filter((c): c is ReactTestInstance => typeof c !== 'string')[0].props.style).minWidth);
    expect(mins).toEqual([72, 72, 72]);
    const L = layoutFor(320, 1000);
    const inner = L.innerWidth('dashboard');
    expect(inner).toBe(256);
    const gap = L.width < 360 ? space.md : space.lg;
    expect(3 * 72 + 2 * gap).toBeLessThanOrEqual(inner);
    // The figure keeps the 1.3 cap; size defaults to 22 and can be set.
    const fig = textNodes(r).find((n) => textOf(n) === '12.61')!;
    expect(fig.props.maxFontSizeMultiplier).toBe(MAX_FONT_SCALE_FIGURE);
    expect(flat(fig.props.style).fontSize).toBe(22);
    await act(async () => { r.unmount(); });
    const big = await render(<Stat label="Voltage" value="12.61" size={34} />);
    expect(flat(textNodes(big).find((n) => textOf(n) === '12.61')!.props.style).fontSize).toBe(34);
  });
});

describe('Pill', () => {
  it('keeps its color prop; the label is the verdict\'s text shade on its tint', async () => {
    const r = await render(<RN.View><Pill label="Weak" color={lightTheme.watch} /><Pill label="Normal" color={lightTheme.good} /><Pill label="Lost" color={lightTheme.bad} filled={false} /><Pill label="Dim" color={lightTheme.textDim} /></RN.View>);
    const pill = (label: string) => r.root.findAll((n) => n.type === Pill && n.props.label === label)[0];
    expect(pill('Weak').props.color).toBe(lightTheme.watch);
    expect(pill('Normal').props.color).toBe(lightTheme.good);
    const label = (l: string) => textNodes(r).find((n) => textOf(n) === l)!;
    expect(flat(label('Weak').props.style).color).toBe(lightTheme.watchText);
    expect(flat(label('Normal').props.style).color).toBe(lightTheme.goodText);
    expect(flat(label('Dim').props.style).color).toBe(lightTheme.unknownText);
    const box = (l: string) => flat(viewAbove(label(l)).props.style);
    expect(box('Weak').backgroundColor).toBe(lightTheme.watchTint);
    expect(box('Lost')).toMatchObject({ backgroundColor: 'transparent', borderWidth: 1, borderColor: lightTheme.badText });
    expect(label('Weak').props.numberOfLines).toBe(2);
    expect(box('Weak').borderRadius).toBe(999);
    // B.3 does not change a pill's padding: today's 10 x 4.
    expect(box('Weak')).toMatchObject({ paddingHorizontal: 10, paddingVertical: 4 });
    // Two lines: a tag, not a squashed capsule.
    await act(async () => { label('Weak').props.onTextLayout({ nativeEvent: { lines: [{}, {}] } }); });
    expect(box('Weak').borderRadius).toBe(10);
    // No string-concatenated alpha tint is left.
    expect(Object.values(box('Weak'))).not.toContain(`${lightTheme.watch}22`);
  });
  it('a tone without a fill', async () => {
    const r = await render(<Pill label="Check soon" tone="watch" />);
    expect(flat(textNodes(r)[0].props.style).color).toBe(lightTheme.watchText);
  });
});

describe('Button', () => {
  const styleOf = (r: ReactTestRenderer) => flat(r.root.findAll((n) => typeof n.props.onPress === 'function' && n.props.accessibilityRole === 'button')[0].props.style);
  const labelColor = (r: ReactTestRenderer, l: string) => flat(textNodes(r).find((n) => textOf(n) === l)!.props.style).color;
  it('primary is the green fill with dark words; danger is dangerFill / onDanger; link is t.link, 44 pt, no fill', async () => {
    const p = await render(<Button label="Connect" onPress={() => {}} />);
    expect(styleOf(p)).toMatchObject({ backgroundColor: lightTheme.accent, minHeight: 44 });
    expect(labelColor(p, 'Connect')).toBe(lightTheme.onAccent);
    expect(flat(textNodes(p)[0].props.style)).toMatchObject({ fontSize: 16, fontWeight: '600' });
    const d = await render(<Button label="Forget" variant="danger" onPress={() => {}} />);
    expect(styleOf(d).backgroundColor).toBe(lightTheme.dangerFill);
    expect(labelColor(d, 'Forget')).toBe(lightTheme.onDanger);
    const l = await render(<Button label="See all" variant="link" chevron onPress={() => {}} />);
    expect(styleOf(l)).toMatchObject({ backgroundColor: 'transparent', minHeight: 44, borderWidth: 0 });
    expect(labelColor(l, 'See all')).toBe(lightTheme.link);
    expect(labelColor(l, 'See all')).not.toBe(lightTheme.goodText);
    const c = await render(<Button label="Retry" size="compact" fullWidth={false} onPress={() => {}} />);
    expect(styleOf(c)).toMatchObject({ minHeight: 36, alignSelf: 'flex-start', maxWidth: 360 });
  });
});

describe('Card', () => {
  it('L.cardPad / L.cardRadius, a hairline in both modes, a shadow in light mode only, never a tone background', async () => {
    const r = await render(<Card testID="c"><Body>x</Body></Card>);
    const s = flat(host(r, 'c').props.style);
    expect(s).toMatchObject({ backgroundColor: lightTheme.surface, padding: 16, borderRadius: 16, shadowColor: lightTheme.cardShadow, shadowRadius: 3 });
    expect(s.borderWidth).toBeGreaterThan(0);
    darkMode();
    const d = await render(<Card testID="d"><Body>x</Body></Card>);
    const ds = flat(host(d, 'd').props.style);
    expect(ds.shadowColor).toBeUndefined();
    expect(ds.backgroundColor).toBe(darkTheme.surface);
    await act(async () => { setWindow(1032, 1376); });
    const w = await render(<Card testID="w"><Body>x</Body></Card>);
    expect(flat(host(w, 'w').props.style)).toMatchObject({ padding: 24, borderRadius: 20 });
  });
});

/* ------------------------------------------------------------------ Disclosure, Notice, ChoiceChips, GridRows, misc */

describe('Disclosure', () => {
  it('a 44-pt toggle with expanded state, its body capped at MEASURE; controlled and uncontrolled', async () => {
    const r = await render(<Disclosure testID="vehicle-why-toggle" title="How sure is this?"><Body>Why</Body></Disclosure>);
    const toggle = () => r.root.findAll((n) => n.props.testID === 'vehicle-why-toggle' && typeof n.props.onPress === 'function')[0];
    expect(toggle().props.accessibilityRole).toBe('button');
    expect(toggle().props.accessibilityState).toEqual({ expanded: false });
    expect(flat(toggle().props.style({ pressed: false })).minHeight).toBe(44);
    expect(textNodes(r).map(textOf)).not.toContain('Why');
    await act(async () => { toggle().props.onPress(); });
    expect(toggle().props.accessibilityState).toEqual({ expanded: true });
    expect(textNodes(r).map(textOf)).toContain('Why');
    expect(flat(viewAbove(textNodes(r).find((n) => textOf(n) === 'Why')!).props.style).maxWidth).toBe(MEASURE);

    const onToggle = jest.fn();
    const c = await render(<Disclosure testID="trip-x-toggle" title="Details" open={false} onToggle={onToggle}><Body>Body</Body></Disclosure>);
    const ct = c.root.findAll((n) => n.props.testID === 'trip-x-toggle' && typeof n.props.onPress === 'function')[0];
    await act(async () => { ct.props.onPress(); });
    expect(onToggle).toHaveBeenCalledWith(true);
    expect(textNodes(c).map(textOf)).not.toContain('Body'); // controlled: the parent decides
  });
});

describe('Notice', () => {
  // Both themes: the documented contrast failure (textFaint on watchTint, 3.92:1) is a dark-mode one (spec A.4.2, B.2).
  const CASES = (['good', 'watch', 'bad', 'neutral'] as const).flatMap((tone) => THEMES.map(([mode, t]) => [tone, mode, t] as const));
  it.each(CASES)('%s, %s: the tone\'s tint, its text shade, a body in textDim, never textFaint', async (tone, mode, t) => {
    if (mode === 'dark') darkMode();
    const r = await render(<Notice tone={tone} title="Resistance rose" testID="n">Check that the terminals are clean and tight.</Notice>);
    expect(flat(host(r, 'n').props.style).backgroundColor).toBe(tintOf(t, tone));
    const colors = textNodes(r).map((n) => flat(n.props.style).color);
    expect(colors).toEqual([toneText(t, tone), t.textDim]);
    expect(colors).not.toContain(t.textFaint);
    expect(r.root.findByType(Glyph).props.name).toBe(GLYPH_FOR_TONE[tone]);
    expect(flat(textNodes(r)[1].props.style).maxWidth).toBe(MEASURE);
  });
  it('an explicit glyph wins over the default', async () => {
    const r = await render(<Notice tone="bad" title="t" glyph="triangle" />);
    expect(r.root.findByType(Glyph).props.name).toBe('triangle');
  });
});

describe('ChoiceChips', () => {
  it('radio chips, 44 pt effective, selected in the good tint', async () => {
    const onChange = jest.fn();
    const r = await render(<ChoiceChips testID="commission-chem" accessibilityLabel="Battery type" value="agm" onChange={onChange}
      options={[{ value: 'flooded', label: 'Flooded' }, { value: 'agm', label: 'AGM' }]} />);
    const chip = (v: string) => r.root.findAll((n) => n.props.testID === `commission-chem-${v}` && typeof n.props.onPress === 'function')[0];
    expect(chip('agm').props).toMatchObject({ accessibilityRole: 'radio', accessibilityState: { selected: true } });
    expect(chip('flooded').props.accessibilityState).toEqual({ selected: false });
    const st = flat(chip('agm').props.style({ pressed: false }));
    expect(st).toMatchObject({ backgroundColor: lightTheme.goodTint, borderColor: lightTheme.goodText, borderWidth: 1, minHeight: 36 });
    expect(st.minHeight + chip('agm').props.hitSlop.top + chip('agm').props.hitSlop.bottom).toBe(44);
    await act(async () => { chip('flooded').props.onPress(); });
    expect(onChange).toHaveBeenCalledWith('flooded');
  });
});

describe('GridRows, Section, ContentColumn, Skeleton, EmptyState, ProgressBar, ArcGauge, KeyValue', () => {
  it('GridRows chunks row-major and keeps order; the last row is padded to equal cells', async () => {
    const r = await render(<GridRows columns={2} gap={20} rowTestID="trips-row">{['a', 'b', 'c'].map((x) => <Body key={x}>{x}</Body>)}</GridRows>);
    const rows = r.root.findAll((n) => (n.type as unknown) === 'View' && n.props.testID === 'trips-row');
    expect(rows.map((row) => row.findAll((n) => (n.type as unknown) === 'Text').map(textOf))).toEqual([['a', 'b'], ['c']]);
    expect(rows[1].children.length).toBe(2);
    const one = await render(<GridRows columns={1} gap={12} rowTestID="trips-row">{['a', 'b'].map((x) => <Body key={x}>{x}</Body>)}</GridRows>);
    expect(one.root.findAll((n) => n.props.testID === 'trips-row')).toEqual([]);
    expect(textNodes(one).map(textOf)).toEqual(['a', 'b']);
  });
  it('the rest', async () => {
    const r = await render(
      <ContentColumn kind="reading" testID="col">
        <Section title="Sync" testID="sec"><Skeleton height={180} testID="sk" /></Section>
        <EmptyState title="No drives yet" body="A drive appears after the engine has run." />
        <ProgressBar fraction={0.5} height={10} />
        <ArcGauge value={0.5} label="50%" color={lightTheme.good} accessibilityLabel="State of charge 50 percent" testID="g" />
        <KeyValue k="Installed" v="Nov 16" />
      </ContentColumn>,
    );
    expect(flat(host(r, 'col').props.style)).toMatchObject({ maxWidth: 680 + 2 * 16, alignSelf: 'center', paddingHorizontal: 16 });
    expect(flat(host(r, 'sk').props.style)).toMatchObject({ height: 180, borderRadius: 8, backgroundColor: lightTheme.surfaceAlt });
    expect(flat(textNodes(r).find((n) => textOf(n).startsWith('A drive'))!.props.style).maxWidth).toBe(440);
    expect(r.root.findAll((n) => typeof n.type === 'string' && n.props.testID === 'g' && n.props.accessible === true && n.props.accessibilityLabel === 'State of charge 50 percent').length).toBe(1);
    expect(flat(textNodes(r).find((n) => textOf(n) === 'Installed')!.props.style).fontSize).toBe(15);
    const bar = r.root.findAll((n) => n.type === ('View' as unknown) && flat(n.props.style).height === 10);
    expect(bar.length).toBe(1);
  });
});

describe('Dynamic Type caps, motion and glyphs', () => {
  it('every Text a shared component draws is capped: 1.3 on figures and gauges, 2.0 elsewhere', async () => {
    const r = await render(
      <RN.View>
        <Title>t</Title><Heading>h</Heading><Body>b</Body><Caption>c</Caption><Pill label="p" color={lightTheme.good} />
        <Button label="b" onPress={() => {}} /><Button label="l" variant="link" chevron onPress={() => {}} />
        <SectionRow testID="vehicle-s-toggle" title="Last start" summary="Normal" open={false} onToggle={() => {}} />
        <KeyValue k="k" v="v" /><Stat label="s" value="1" unit="V" hint="h" prefix="about" />
        <ArcGauge value={0.4} label="40%" sublabel="Rough" caption="as of now" color={lightTheme.watch} />
        <StatusLine status={status('watch')} size="hero" tinted updatedText="Updated now" />
        <Disclosure testID="d-toggle" title="Details" defaultOpen><Body>x</Body></Disclosure>
        <Notice tone="watch" title="n">body</Notice>
        <ChoiceChips accessibilityLabel="a" value={1} onChange={() => {}} options={[{ value: 1, label: 'One' }]} />
        <MoreText testID="m-toggle"><Body>m</Body></MoreText>
        <EmptyState title="e" body="b" />
        <ChartLegend items={[{ kind: 'line', color: lightTheme.chartSeries, label: 'Monitor\'s running estimate' }]} />
      </RN.View>,
    );
    for (const n of textNodes(r)) {
      const cap = n.props.maxFontSizeMultiplier;
      expect([textOf(n), typeof cap]).toEqual([textOf(n), 'number']);
      expect(cap).toBeLessThanOrEqual(MAX_FONT_SCALE);
    }
  });

  it('QA pass 2: a SectionRow\'s summary wraps; it is never cut to a line count', async () => {
    const summary = 'Rename, replace the battery or monitor, or archive';
    const tree = await render(<SectionRow testID="row" title="Manage this vehicle" summary={summary} open={false} onToggle={() => {}} />);
    const line = tree.root.findAll((n) => (n.type as unknown) === 'Text' && n.props.children === summary);
    expect(line).toHaveLength(1);
    expect(line[0].props.numberOfLines).toBeUndefined();
  });

  it('animateLayout is a no-op in Jest; SectionRow and MoreText still toggle', async () => {
    const spy = jest.spyOn(RN.LayoutAnimation, 'configureNext');
    animateLayout();
    const onToggle = jest.fn();
    const r = await render(<SectionRow testID="vehicle-x-toggle" title="Parked current" open={false} onToggle={onToggle} />);
    await act(async () => { r.root.findAll((n) => n.props.testID === 'vehicle-x-toggle' && typeof n.props.onPress === 'function')[0].props.onPress(); });
    expect(onToggle).toHaveBeenCalledTimes(1);
    expect(spy).not.toHaveBeenCalled();
    // The SectionRow title is heading weight at 16.
    expect(flat(textNodes(r).find((n) => textOf(n) === 'Parked current')!.props.style)).toMatchObject({ fontSize: 16, fontWeight: '600' });
  });

  it('usePulse is a constant 1 in Jest', async () => {
    let v: RN.Animated.Value | null = null;
    function Probe({ on }: { on: boolean }) { v = usePulse(on); return null; }
    const r = await render(<Probe on />);
    expect((v as unknown as { __getValue(): number }).__getValue()).toBe(1);
    await act(async () => { r.update(<Probe on={false} />); });
    expect((v as unknown as { __getValue(): number }).__getValue()).toBe(1);
  });

  it('glyphs are hidden from VoiceOver; GLYPH_FOR_TONE is the A.4.4 default', async () => {
    expect(GLYPH_FOR_TONE).toEqual({ good: 'check', watch: 'triangle', bad: 'octagon', neutral: 'hourglass' });
    for (const name of ['check', 'triangle', 'octagon', 'hourglass', 'clock', 'info'] as const) {
      const r = await render(<Glyph name={name} color={lightTheme.badText} testID="g" />);
      expect(host(r, 'g').props).toMatchObject({ accessible: false, accessibilityElementsHidden: true, importantForAccessibility: 'no-hide-descendants' });
    }
  });
});

/* ------------------------------------------------------------------ ChartFrame */

describe('ChartFrame', () => {
  const legend = [{ kind: 'line' as const, color: lightTheme.chartSeries, label: 'Monitor\'s running estimate' }, { kind: 'dot' as const, color: lightTheme.chartRest, label: 'Resting reading, measured directly' }];
  const frame = (state: 'loading' | 'ready' | 'empty' | 'failed', extra: Record<string, unknown> = {}) => (
    <ChartFrame testID="vehicle-soc-chart" title="State of charge" unit="%" caption="How full the battery has been." state={state}
      height={180} estimateWidth={326} loadingText="Loading history…" emptyText="Not enough readings for a chart yet. It needs two or more."
      failedText="Couldn't load this vehicle's history." legend={legend} about={<Body>Measured directly means the Confirmed or Good tier.</Body>}
      aboutTestID="vehicle-soc-about-toggle" {...extra}>
      {(w) => <RN.View testID="plot" style={{ width: w, height: 180 }} />}
    </ChartFrame>
  );

  it('ready: the title row, the plot at the estimate width, the legend (hidden from VoiceOver), About under it on compact; no readout', async () => {
    const r = await render(frame('ready'));
    expect(textNodes(r).map(textOf).slice(0, 2)).toEqual(['State of charge, %', 'How full the battery has been.']);
    expect(flat(host(r, 'plot').props.style).width).toBe(326);
    expect(host(r, 'vehicle-soc-chart-legend').props).toMatchObject({ accessibilityElementsHidden: true, importantForAccessibility: 'no-hide-descendants' });
    expect(r.root.findAll((n) => typeof n.props.testID === 'string' && /-selected$/.test(n.props.testID))).toEqual([]);
    // Compact: the About link comes after the legend.
    const order = r.root.findAll((n) => typeof n.type === 'string' && (n.props.testID === 'vehicle-soc-chart-legend' || n.props.testID === 'vehicle-soc-about-toggle'))
      .map((n) => n.props.testID);
    expect(order).toEqual(['vehicle-soc-chart-legend', 'vehicle-soc-about-toggle']);
    const about = r.root.findAll((n) => n.props.testID === 'vehicle-soc-about-toggle' && n.props.accessibilityState)[0];
    await act(async () => { about.props.onPress(); });
    const text = textNodes(r).find((n) => textOf(n).startsWith('Measured directly'))!;
    expect(flat(viewAbove(text).props.style).maxWidth).toBe(MEASURE);
  });

  it('from medium up the About link sits in the title row, before the plot; an open About survives the move', async () => {
    await act(async () => { setWindow(744, 1133); });
    const r = await render(frame('ready'));
    const order = r.root.findAll((n) => typeof n.type === 'string' && (n.props.testID === 'plot' || n.props.testID === 'vehicle-soc-about-toggle')).map((n) => n.props.testID);
    expect(order).toEqual(['vehicle-soc-about-toggle', 'plot']);
    const about = () => r.root.findAll((n) => n.props.testID === 'vehicle-soc-about-toggle' && n.props.accessibilityState)[0];
    await act(async () => { about().props.onPress(); });
    await act(async () => { setWindow(390, 844); });
    expect(about().props.accessibilityState).toEqual({ expanded: true });
    expect(textNodes(r).map(textOf).some((x) => x.startsWith('Measured directly'))).toBe(true);
  });

  it('loading keeps the full height; empty and failed are short, with a glyph, capped text and Try again', async () => {
    const l = await render(frame('loading'));
    expect(flat(host(l, 'vehicle-soc-chart-skeleton').props.style).height).toBe(180);
    expect(textNodes(l).map(textOf)).toContain('Loading history…');
    expect(l.root.findAll((n) => n.props.testID === 'plot')).toEqual([]);
    expect(l.root.findAll((n) => n.props.testID === 'vehicle-soc-chart-legend')).toEqual([]);

    const e = await render(frame('empty', { height: 280 }));
    const box = flat(host(e, 'vehicle-soc-chart-empty').props.style);
    expect(box.minHeight).toBe(SHORT_FRAME_MAX);
    expect(box.height).toBeUndefined();
    expect(e.root.findByType(Glyph).props.name).toBe('hourglass');
    const et = textNodes(e).find((n) => textOf(n).startsWith('Not enough'))!;
    expect(flat(viewAbove(et).props.style).maxWidth).toBe(MEASURE);
    expect(textNodes(e).map(textOf)).not.toContain('Try again');

    const onRetry = jest.fn();
    const f = await render(frame('failed', { height: 90, onRetry }));
    expect(flat(host(f, 'vehicle-soc-chart-failed').props.style).minHeight).toBe(90);
    expect(f.root.findByType(Glyph).props.name).toBe('info');
    expect(textNodes(f).map(textOf)).toContain("Couldn't load this vehicle's history.");
    const retry = f.root.findAll((n) => n.props.accessibilityRole === 'button' && typeof n.props.onPress === 'function' && textOf(n) === 'Try again')[0];
    await act(async () => { retry.props.onPress(); });
    expect(onRetry).toHaveBeenCalledTimes(1);
  });
});
