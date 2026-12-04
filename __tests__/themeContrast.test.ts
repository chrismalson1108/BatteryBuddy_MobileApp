/**
 * E46 spec A.4.2 and B.2: every colour pair the design relies on, recomputed from the theme's own tokens with the
 * WCAG 2.x formula, and failed below its minimum (text 4.5, data-bearing graphics 3). The ratios are the spec's table,
 * so a token that drifts fails here with the pair it broke, not on a screenshot.
 *
 * ⚠️ LIGHT-MODE good AND watch FILLS ARE BELOW 3:1 ON PURPOSE. They are allowed only on arcs, progress bars and the
 * edge bar, where the same information is printed as text beside them (WCAG 1.4.11 exempts redundant graphics); they
 * are never text and never a chart line. Those two rows are pinned at their values, with no minimum, so the exemption
 * is visible rather than silent.
 */
import { darkTheme, lightTheme, textOn, tintOf, toneOf, toneText, type Theme, type Tone } from '../src/ui/theme';

const rgb = (hex: string): [number, number, number] => {
  const m = /^#([0-9a-f]{6})$/i.exec(hex);
  if (!m) throw new Error(`not a #RRGGBB colour: ${hex}`);
  const n = parseInt(m[1], 16);
  return [(n >> 16) & 255, (n >> 8) & 255, n & 255];
};
const channel = (c: number) => { const s = c / 255; return s <= 0.04045 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4; };
const luminance = (hex: string) => { const [r, g, b] = rgb(hex).map(channel); return 0.2126 * r + 0.7152 * g + 0.0722 * b; };
const ratio = (a: string, b: string) => {
  const [hi, lo] = [luminance(a), luminance(b)].sort((x, y) => y - x);
  return (hi + 0.05) / (lo + 0.05);
};
/** fg at `alpha` over bg, rounded per channel: how the tints and chart bands were precomputed. */
const over = (fg: string, bg: string, alpha: number) => `#${rgb(fg).map((c, i) => Math.round(c * alpha + rgb(bg)[i] * (1 - alpha))
  .toString(16).padStart(2, '0')).join('').toUpperCase()}`;

const THEMES = { light: lightTheme, dark: darkTheme as unknown as Theme } as const;
type Mode = keyof typeof THEMES;
type Key = keyof Theme;
const TEXT = 4.5;
const GRAPHIC = 3;

/** [fg, bg, light ratio, dark ratio (null: not a pair in that mode), minimum (null: exempt, pinned only)]. */
const PAIRS: readonly [Key, Key, number, number | null, number | null][] = [
  ['text', 'surface', 16.30, 14.96, TEXT], ['text', 'bg', 15.21, 16.44, TEXT], ['text', 'surfaceAlt', 14.35, 13.21, TEXT],
  ['textDim', 'surface', 5.93, 7.19, TEXT], ['textDim', 'bg', 5.54, 7.90, TEXT], ['textDim', 'surfaceAlt', 5.22, 6.35, TEXT],
  ['textFaint', 'surface', 5.27, 5.39, TEXT], ['textFaint', 'bg', 4.91, 5.93, TEXT], ['textFaint', 'surfaceAlt', 4.64, 4.76, TEXT],
  ['goodText', 'surface', 5.70, 8.76, TEXT], ['goodText', 'bg', 5.32, 9.62, TEXT], ['goodText', 'surfaceAlt', 5.02, 7.73, TEXT], ['goodText', 'goodTint', 5.12, 6.25, TEXT],
  ['watchText', 'surface', 5.47, 8.19, TEXT], ['watchText', 'bg', 5.10, 9.00, TEXT], ['watchText', 'surfaceAlt', 4.81, 7.23, TEXT], ['watchText', 'watchTint', 4.83, 5.96, TEXT],
  ['badText', 'surface', 6.54, 6.44, TEXT], ['badText', 'bg', 6.10, 7.08, TEXT], ['badText', 'surfaceAlt', 5.76, 5.69, TEXT], ['badText', 'badTint', 5.30, 5.35, TEXT],
  ['unknownText', 'surface', 5.72, 6.89, TEXT], ['unknownText', 'bg', 5.33, 7.57, TEXT], ['unknownText', 'surfaceAlt', 5.03, 6.08, TEXT], ['unknownText', 'unknownTint', 4.79, 5.82, TEXT],
  ['text', 'goodTint', 14.64, 10.68, TEXT], ['text', 'watchTint', 14.40, 10.88, TEXT], ['text', 'badTint', 13.21, 12.43, TEXT], ['text', 'unknownTint', 13.66, 12.64, TEXT],
  ['textDim', 'goodTint', 5.33, 5.13, TEXT], ['textDim', 'watchTint', 5.24, 5.23, TEXT], ['textDim', 'badTint', 4.81, 5.98, TEXT], ['textDim', 'unknownTint', 4.97, 6.08, TEXT],
  // Band labels, and the ticks drawn over a zone.
  ['watchText', 'chartBandWatch', 5.02, 6.77, TEXT], ['badText', 'chartBandBad', 5.62, 5.79, TEXT],
  ['textDim', 'chartBandWatch', 5.45, 5.95, TEXT], ['textDim', 'chartBandBad', 5.10, 6.46, TEXT],
  // Labels on fills: the primary button, the warn badge, the danger button and critical badge.
  ['onAccent', 'accent', 7.02, 8.73, TEXT], ['onWatch', 'watch', 6.55, 8.16, TEXT], ['onDanger', 'dangerFill', 4.77, 4.77, TEXT],
  // Data-bearing graphics.
  ['chartSeries', 'surface', 4.42, 4.49, GRAPHIC], ['chartSeries', 'chartBandBad', 3.79, 4.04, GRAPHIC], ['chartSeries', 'chartBandWatch', 4.05, null, GRAPHIC],
  ['chartSeries2', 'surface', 3.94, 4.15, GRAPHIC],
  ['bad', 'surface', 4.77, 4.76, GRAPHIC],
];
/** The redundant-graphic exemption (arcs, bars, edge bar), light mode only; dark mode clears 3:1 and is held to it. */
const EXEMPT_LIGHT: readonly [Key, Key, number, number][] = [['good', 'surface', 2.32, 8.76], ['watch', 'surface', 2.49, 8.19]];

const r2 = (x: number) => Math.round(x * 100) / 100;

describe('every A.4.2 pair, recomputed from the tokens', () => {
  for (const [fg, bg, light, dark, min] of PAIRS) {
    it(`${fg} on ${bg}: ${light} light / ${dark ?? '-'} dark, minimum ${min}`, () => {
      const l = ratio(lightTheme[fg] as string, lightTheme[bg] as string);
      expect(r2(l)).toBe(light);
      if (min != null) expect(l).toBeGreaterThanOrEqual(min);
      const d = ratio(THEMES.dark[fg] as string, THEMES.dark[bg] as string);
      if (dark != null) expect(r2(d)).toBe(dark);
      // A pair the table leaves blank in dark mode is still held to the minimum.
      if (min != null) expect(d).toBeGreaterThanOrEqual(min);
    });
  }
  for (const [fg, bg, light, dark] of EXEMPT_LIGHT) {
    it(`${fg} fill on ${bg}: ${light} light (exempt: redundant graphic only), ${dark} dark (held to 3)`, () => {
      expect(r2(ratio(lightTheme[fg] as string, lightTheme[bg] as string))).toBe(light);
      expect(light).toBeLessThan(GRAPHIC);
      const d = ratio(THEMES.dark[fg] as string, THEMES.dark[bg] as string);
      expect(r2(d)).toBe(dark);
      expect(d).toBeGreaterThanOrEqual(GRAPHIC);
    });
  }
});

describe('text on a tint is always readable', () => {
  const tones: Tone[] = ['good', 'watch', 'bad', 'neutral'];
  for (const mode of Object.keys(THEMES) as Mode[]) {
    const t = THEMES[mode];
    it(`${mode}: every tone's text shade, text and textDim on that tone's tint clear 4.5`, () => {
      for (const tone of tones) {
        const tint = tintOf(t, tone);
        for (const fg of [toneText(t, tone), t.text, t.textDim]) expect(ratio(fg, tint)).toBeGreaterThanOrEqual(TEXT);
      }
    });
    it(`${mode}: the measured failures behind "textFaint is never on a tint" and "no *Text on another tone's tint"`, () => {
      // If these ever clear 4.5 the rule can be relaxed; until then they are why it exists (A.4.2).
      expect(ratio(t.textFaint, t.badTint)).toBeLessThan(TEXT);
      if (mode === 'dark') expect(ratio(t.textFaint, t.watchTint)).toBeLessThan(TEXT);
      if (mode === 'light') expect(ratio(t.watchText, t.badTint)).toBeLessThan(TEXT);
    });
  }
});

describe('the tints and bands are what they say they are', () => {
  it('tints are the fill at 14 % (light) / 16 % (dark) over surface; bands the fill at 10 %', () => {
    for (const mode of Object.keys(THEMES) as Mode[]) {
      const t = THEMES[mode];
      const a = mode === 'light' ? 0.14 : 0.16;
      expect([t.goodTint, t.watchTint, t.badTint, t.unknownTint])
        .toEqual([over(t.good, t.surface, a), over(t.watch, t.surface, a), over(t.bad, t.surface, a), over(t.unknown, t.surface, a)]);
      expect([t.chartBandWatch, t.chartBandBad]).toEqual([over(t.watch, t.surface, 0.1), over(t.bad, t.surface, 0.1)]);
    }
  });
});

describe('the helpers carry the verdict, never recompute it', () => {
  for (const mode of Object.keys(THEMES) as Mode[]) {
    const t = THEMES[mode];
    it(`${mode}: toneOf / textOn / tintOf / toneText`, () => {
      expect([toneOf(t, t.good), toneOf(t, t.accent), toneOf(t, t.watch), toneOf(t, t.bad), toneOf(t, t.unknown), toneOf(t, '#123456')])
        .toEqual(['good', 'good', 'watch', 'bad', 'neutral', 'neutral']);
      expect([textOn(t, t.good), textOn(t, t.watch), textOn(t, t.bad), textOn(t, t.unknown)])
        .toEqual([t.goodText, t.watchText, t.badText, t.unknownText]);
      expect([tintOf(t, 'good'), tintOf(t, 'watch'), tintOf(t, 'bad'), tintOf(t, 'neutral')])
        .toEqual([t.goodTint, t.watchTint, t.badTint, t.unknownTint]);
      expect([toneText(t, 'good'), toneText(t, 'watch'), toneText(t, 'bad'), toneText(t, 'neutral')])
        .toEqual([t.goodText, t.watchText, t.badText, t.unknownText]);
    });
  }
  it('link is the text colour (a link under a red status is never the healthy green)', () => {
    expect(lightTheme.link).toBe(lightTheme.text);
    expect(darkTheme.link).toBe(darkTheme.text);
  });
  it('chartRest is the text colour (A.4.2: resting-reading dots)', () => {
    expect(lightTheme.chartRest).toBe(lightTheme.text);
    expect(darkTheme.chartRest).toBe(darkTheme.text);
  });
});
