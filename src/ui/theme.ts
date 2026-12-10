/**
 * Design tokens.
 *
 * Two constraints shaped this palette. First, the app gets used outdoors, next
 * to a car, in daylight — so contrast is high and nothing meaningful is carried
 * by a pale tint alone. Second, health state is the most important thing on
 * every screen, so the health colours are the only strongly saturated hues in
 * the system; everything else is neutral and gets out of their way.
 */

import { useColorScheme } from 'react-native';
import type { TextStyle } from 'react-native';

import { SOH_REPLACE_BELOW, SOH_WATCH_BELOW } from '../domain/sohEstimation';
import { SOC_GOOD_FROM_PCT, SOC_LOW_PCT } from '../domain/alerts';
import { displayEdges, type Qualified } from '../domain/qualifier';

/**
 * Impulse Engineering brand.
 *
 * #60BD78 and #231F20 are sampled directly out of the supplied wordmark
 * artwork, not approximated. The brand green doubles as the "healthy" state
 * colour rather than sitting alongside a second, competing green — a battery
 * that is fine should look like the brand, and only a problem should introduce
 * a colour the brand does not own.
 */
export const brand = {
  green: '#60BD78',
  greenBright: '#74D18C',
  greenDeep: '#3E9757',
  black: '#231F20',
} as const;

const palette = {
  // Health. Never carried by colour alone — every state also carries a distinct
  // label, and the vehicle cards carry a full-height edge bar as well.
  good: brand.green,
  goodDim: brand.greenDeep,
  watch: '#E8901A',
  watchDim: '#A2620E',
  bad: '#D93025',
  badDim: '#932018',
  unknown: '#6B7280',

  accent: brand.green,
  accentDim: brand.greenDeep,
} as const;

export const lightTheme = {
  mode: 'light' as const,
  bg: '#F6F7F9',
  surface: '#FFFFFF',
  surfaceAlt: '#EDF1F4',
  border: '#D8DEE7',
  text: brand.black,
  textDim: '#5A6572',
  // E46 A.4.2: re-valued from #8994A3 (3.0:1 on surface) so every caption clears 4.5:1 on surface, bg and surfaceAlt.
  textFaint: '#626D7A',
  ...palette,
  chartGrid: '#E3E8EF',
  chartLine: brand.green,
  shadow: 'rgba(35,31,32,0.10)',
  // E46 A.4.2. The fills above keep their values and meanings; these are the TEXT, TINT, CHART and ON-FILL shades.
  // ⚠️ COLOURED TEXT USES A *Text TOKEN (through textOn), never a fill: light-mode good and watch are 2.3-2.5:1 on
  // surface, allowed only on arcs, bars and the edge bar where the same thing is printed beside them.
  goodText: '#2C7442',
  watchText: '#9A5A0B',
  badText: '#B3261E',
  unknownText: '#5F6773',
  /** = text, weight 600 with a chevron: a link under a red status is never the "healthy" green. */
  link: brand.black,
  // The fill at 14 % over surface, precomputed. ⚠️ Never textFaint on a tint (4.27:1 on badTint); textDim instead.
  goodTint: '#E9F6EC',
  watchTint: '#FCEFDF',
  badTint: '#FAE2E0',
  unknownTint: '#EAEBED',
  // Chart zones: the fill at 10 % over surface.
  chartBandWatch: '#FDF4E8',
  chartBandBad: '#FBEAE9',
  /** The data line (charge, health, resistance, voltage, rest curve): the zones carry status, the line carries data. */
  chartSeries: '#2A78D6',
  /** The starter-current panel. */
  chartSeries2: '#D55181',
  /** = text: resting-reading dots (filled = high confidence, ring = lower). */
  chartRest: brand.black,
  /**
   * The opacity of a chart's shading of chartSeries over surface: `chartRibbon` the charge chart's "how far the monitor's
   * estimate may be off", `chartRibbonInner` the health chart's scatter. ⚠️ DARK MODE NEEDS ITS OWN: the light values on
   * #1C2026 left the State of charge uncertainty nearly invisible (E46 QA defect 21), and that shading is the visible
   * form of the unzeroed current drift, so it must be seen. Both keep the data line at 3:1 or more over the shading
   * (e46QaFixesA.test.tsx).
   */
  chartRibbon: 0.14,
  chartRibbonInner: 0.22,
  onAccent: brand.black,
  onWatch: brand.black,
  dangerFill: '#D93025',
  onDanger: '#FFFFFF',
  /** Light-mode card shadow (#101828 at 5 %); null in dark mode, where cards have a border only. */
  cardShadow: 'rgba(16,24,40,0.05)' as string | null,
};

export const darkTheme = {
  mode: 'dark' as const,
  bg: '#14171B',
  surface: '#1C2026',
  surfaceAlt: '#252A31',
  border: '#31373F',
  text: '#F2F5F9',
  textDim: '#A2ADBB',
  textFaint: '#8A95A5',
  ...palette,
  // Lifted a step so the brand green keeps its contrast on a dark ground.
  good: brand.greenBright,
  watch: '#F2A93B',
  bad: '#F0554B',
  accent: brand.greenBright,
  accentDim: brand.green,
  chartGrid: '#282E36',
  chartLine: brand.greenBright,
  shadow: 'rgba(0,0,0,0.5)',
  goodText: '#74D18C',
  watchText: '#F2A93B',
  badText: '#FF7A70',
  unknownText: '#A0A9B6',
  link: '#F2F5F9',
  // The fill at 16 % over surface.
  goodTint: '#2A3C36',
  watchTint: '#3E3629',
  badTint: '#3E282C',
  unknownTint: '#292D34',
  chartBandWatch: '#312E28',
  chartBandBad: '#31252A',
  chartSeries: '#3987E5',
  chartSeries2: '#D55181',
  chartRest: '#F2F5F9',
  // 0.28 (QA pass 2, was 0.26): the strongest shading at which the line still reads at 3:1 over it (3.05:1); the
  // shading then stands 1.47:1 off the card (was 1.43:1). 0.30 drops the line to 2.95:1 (e46QaFixesC.test.tsx).
  chartRibbon: 0.28,
  chartRibbonInner: 0.28,
  onAccent: brand.black,
  onWatch: brand.black,
  dangerFill: '#D93025',
  onDanger: '#FFFFFF',
  cardShadow: null as string | null,
};

export type Theme = typeof lightTheme;

export function useTheme(): Theme {
  const scheme = useColorScheme();
  return scheme === 'dark' ? (darkTheme as unknown as Theme) : lightTheme;
}

export const space = { xs: 4, sm: 8, md: 12, lg: 16, xl: 24, xxl: 32, xxxl: 48 } as const;
export const radius = { sm: 8, md: 12, lg: 16, xl: 22, pill: 999 } as const;

/**
 * The type scale (E46 A.4.1), with explicit line heights. body is 16 (was 15) and caption 13 (was 12): 13 pt is the
 * minimum for any sentence. subhead (15) keeps KeyValue rows and dense lists as dense as before. Hierarchy is by size
 * and weight, not by grey.
 */
export const type: Record<'display' | 'title' | 'heading' | 'body' | 'subhead' | 'label' | 'caption' | 'mono', TextStyle> = {
  display: { fontSize: 40, lineHeight: 46, fontWeight: '700', letterSpacing: -1 },
  title: { fontSize: 24, lineHeight: 30, fontWeight: '700', letterSpacing: -0.4 },
  heading: { fontSize: 17, lineHeight: 22, fontWeight: '600' },
  body: { fontSize: 16, lineHeight: 22, fontWeight: '400' },
  subhead: { fontSize: 15, lineHeight: 20, fontWeight: '400' },
  label: { fontSize: 13, lineHeight: 18, fontWeight: '600' },
  caption: { fontSize: 13, lineHeight: 18, fontWeight: '500' },
  mono: { fontSize: 13, lineHeight: 18, fontVariant: ['tabular-nums'] },
};

/** A verdict's tone. The colour is still CHOSEN by the existing helpers (chargeColor, healthColor, ...); these only shade it. */
export type Tone = 'good' | 'watch' | 'bad' | 'neutral';

/** The tone of a fill the existing helpers return: good/accent -> good, watch -> watch, bad -> bad, anything else -> neutral. */
export function toneOf(t: Theme, fill: string): Tone {
  if (fill === t.good || fill === t.accent) return 'good';
  if (fill === t.watch) return 'watch';
  if (fill === t.bad) return 'bad';
  return 'neutral';
}

/** Text colour for a tone. */
export function toneText(t: Theme, tone: Tone): string {
  return tone === 'good' ? t.goodText : tone === 'watch' ? t.watchText : tone === 'bad' ? t.badText : t.unknownText;
}

/**
 * The text shade of the same verdict: textOn(t, chargeColor(t, x)) is goodText / watchText / badText / unknownText.
 * ⚠️ IT NEVER RECOMPUTES THE VERDICT: E24's "colour by the number" is the helper's choice; only the shade changes.
 */
export function textOn(t: Theme, fill: string): string {
  return toneText(t, toneOf(t, fill));
}

/** The precomputed tint for a tone (pills, notices, the status strip). */
export function tintOf(t: Theme, tone: Tone): string {
  return tone === 'good' ? t.goodTint : tone === 'watch' ? t.watchTint : tone === 'bad' ? t.badTint : t.unknownTint;
}

/**
 * Health colour and label from the FULL interval of a qualified health figure
 * (plan B4.1, SOH-8, TEM-6(2); D12).
 *
 * ⚠️ THE LABEL NEVER CLAIMS A SIDE OF A LINE ITS INTERVAL SPANS. It used to
 * compare the point value with the two lines, so 64 % read "Replace" while its
 * own range ran 54-77 % - most of it above the replace line. The label now
 * comes from [q.lo, q.hi], the full range (precision, derate, temperature
 * curve, catalogue rating) as the screen shows it (rounded outward on the
 * display grid, see healthInterval), and the lines are SOH_REPLACE_BELOW and
 * SOH_WATCH_BELOW, never literals (oneConstantPerQuantity scans src/ui):
 *   'Good'                            lo >= watch
 *   'At watch line'                   replace <= lo < watch <= hi
 *   'Watch'                           replace <= lo and hi < watch
 *   'At replace line'                 lo < replace <= hi < watch
 *   'Watch or replace - undetermined' lo < replace and hi >= watch
 *   'Replace'                         hi < replace
 *   'Unknown'                         withheld, or no interval
 * The colour is t.bad whenever the interval reaches below the replace line,
 * t.watch when it reaches below the watch line, t.good otherwise.
 */
export type HealthFigure = Pick<Qualified, 'tier' | 'value' | 'lo' | 'hi'>;

/**
 * The interval as health fractions, or null when there is no figure to judge.
 * B4.1 review round 3: the edges are the ones the screen SHOWS beside the label
 * (displayEdges: displayRange's outward rounding - 5 points for Rough, 1
 * otherwise), not the raw band. A Rough [54, 77] is shown "50–80%", which
 * touches the watch line, so it is 'Watch or replace - undetermined', not 'At
 * replace line'. The shown edges contain the band, so this can only make a
 * label less definite (and a colour more severe), never the reverse.
 */
function healthInterval(q: HealthFigure | null | undefined): { lo: number; hi: number } | null {
  if (!q) return null;
  const e = displayEdges({ quantity: 'health_pct', tier: q.tier, value: q.value, lo: q.lo, hi: q.hi });
  return e ? { lo: e.lo / 100, hi: e.hi / 100 } : null;
}

export type HealthLabel =
  | 'Good' | 'At watch line' | 'Watch' | 'At replace line' | 'Watch or replace - undetermined' | 'Replace' | 'Unknown';

export function healthLabel(q: HealthFigure | null | undefined): HealthLabel {
  const iv = healthInterval(q);
  if (!iv) return 'Unknown';
  const { lo, hi } = iv;
  if (lo >= SOH_WATCH_BELOW) return 'Good';
  if (hi < SOH_REPLACE_BELOW) return 'Replace';
  if (lo >= SOH_REPLACE_BELOW) return hi >= SOH_WATCH_BELOW ? 'At watch line' : 'Watch';
  // lo is under the replace line from here on.
  return hi >= SOH_WATCH_BELOW ? 'Watch or replace - undetermined' : 'At replace line';
}

export function healthColor(t: Theme, q: HealthFigure | null | undefined): string {
  const iv = healthInterval(q);
  if (!iv) return t.unknown;
  if (iv.lo < SOH_REPLACE_BELOW) return t.bad;
  if (iv.lo < SOH_WATCH_BELOW) return t.watch;
  return t.good;
}

/**
 * The colour of a state of charge, from the figure shown (0..1), or unknown when none is shown.
 * ⚠️ FROM THE POINT, UNLIKE HEALTH, ON PURPOSE (Chris, 2026-11-04: "if charge is 95%, don't you think it should be
 * green?"). Charge goes back up on the next drive, and this is a colour on a number, not a verdict: a health label
 * claims a side of a line for months, and an alert judges charge by its own rules and its own inputs (alerts.ts). The
 * red line is the alert's, but its legacy and seed rules read other figures, so this is no promise about an alert.
 */
export function chargeColor(t: Theme, value01: number | null | undefined): string {
  if (value01 == null || !Number.isFinite(value01)) return t.unknown;
  const pct = value01 * 100;
  if (pct < SOC_LOW_PCT) return t.bad;
  return pct < SOC_GOOD_FROM_PCT ? t.watch : t.good;
}

/**
 * The colour of a health FIGURE, from its point on the replace and watch lines (Chris, 2026-11-05, OPEN_WORK E24:
 * "just color by the number anyways").
 * ⚠️ THIS IS NOT healthColor. healthColor judges the whole interval and stays grey when the interval spans a line;
 * it still drives the verdict pill, the fleet card's edge bar and anything that claims a side of a line. This
 * colours the big number and its bar only, by the number shown, however wide its range.
 */
/**
 * The fraction of the number the screen PRINTS, e.g. "45%" -> 0.45, else the fallback. E24 colours "by the number",
 * and a Rough figure prints on a 5-point grid: 46.3 % prints "45%", and coloured from 46.3 it would sit amber beside
 * a printed 45 under a 46 % replace line. So the colour and the words follow the printed number.
 */
export function shownFraction(label: string | null | undefined, fallback01: number | null | undefined): number | null {
  const m = /^\s*(\d+(?:\.\d+)?)\s*%/.exec(label ?? '');
  if (m) return Number(m[1]) / 100;
  return fallback01 == null || !Number.isFinite(fallback01) ? null : fallback01;
}

export function healthFigureColor(t: Theme, value01: number | null | undefined): string {
  if (value01 == null || !Number.isFinite(value01)) return t.unknown;
  if (value01 < SOH_REPLACE_BELOW) return t.bad;
  return value01 < SOH_WATCH_BELOW ? t.watch : t.good;
}

/**
 * The one plain-English line under the charge gauge (Chris, 2026-11-05: "easy to read for customers that know
 * nothing about batteries"). ⚠️ THE SAME LINES AS chargeColor, so the words and the colour never disagree. No
 * number, no line: a dash on the dial is explained by the captions already under it.
 * ⚠️ NOT FOR A NUMBER PAST THE ROUGH BAR (E40's wide figure; its range one tap away, E59): the callers print no words for it,
 * so the line never reads firmer than the figure. It used to add " (wide range)"; E56 (Chris, 2026-12-09) took that
 * wording off the screens, so both screens now do what My Vehicles always did.
 */
export function chargeWords(value01: number | null | undefined): string | null {
  if (value01 == null || !Number.isFinite(value01)) return null;
  const pct = value01 * 100;
  return pct < SOC_LOW_PCT ? 'Low - drive or charge it soon' : pct < SOC_GOOD_FROM_PCT ? 'Partly charged' : 'Well charged';
}

/**
 * The plain-English line under the health gauge, by the number shown on the same replace and watch lines as
 * healthFigureColor. `early` (a provisional figure, or one whose qualifier is withheld and is shown anyway as a
 * wide range) says so in the words too, so the line never reads firmer than the figure it describes.
 */
export function healthFigureWords(value01: number | null | undefined, early: boolean): string | null {
  if (value01 == null || !Number.isFinite(value01)) return null;
  const words = value01 < SOH_REPLACE_BELOW ? 'Worn - plan to replace it'
    : value01 < SOH_WATCH_BELOW ? 'Wearing - keep an eye on it' : 'Healthy';
  return early ? `${words} (early estimate)` : words;
}

export function severityColor(t: Theme, s: 'info' | 'warn' | 'critical' | null): string {
  return s === 'critical' ? t.bad : s === 'warn' ? t.watch : s === 'info' ? t.accent : t.unknown;
}
