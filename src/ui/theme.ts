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
  textFaint: '#8994A3',
  ...palette,
  chartGrid: '#E3E8EF',
  chartLine: brand.green,
  shadow: 'rgba(35,31,32,0.10)',
};

export const darkTheme = {
  mode: 'dark' as const,
  bg: '#14171B',
  surface: '#1C2026',
  surfaceAlt: '#252A31',
  border: '#31373F',
  text: '#F2F5F9',
  textDim: '#A2ADBB',
  textFaint: '#6C7889',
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
};

export type Theme = typeof lightTheme;

export function useTheme(): Theme {
  const scheme = useColorScheme();
  return scheme === 'dark' ? (darkTheme as unknown as Theme) : lightTheme;
}

export const space = { xs: 4, sm: 8, md: 12, lg: 16, xl: 24, xxl: 32 } as const;
export const radius = { sm: 8, md: 12, lg: 16, xl: 22, pill: 999 } as const;

export const type: Record<'display' | 'title' | 'heading' | 'body' | 'label' | 'caption' | 'mono', TextStyle> = {
  display: { fontSize: 40, fontWeight: '700', letterSpacing: -1 },
  title: { fontSize: 24, fontWeight: '700', letterSpacing: -0.4 },
  heading: { fontSize: 17, fontWeight: '600' },
  body: { fontSize: 15, fontWeight: '400' },
  label: { fontSize: 13, fontWeight: '600' },
  caption: { fontSize: 12, fontWeight: '500' },
  mono: { fontSize: 13, fontVariant: ['tabular-nums'] },
};

/** Map a 0..1 health figure to its colour and plain-English band. */
export function healthColor(t: Theme, soh: number | null | undefined): string {
  if (soh == null) return t.unknown;
  if (soh < 0.65) return t.bad;
  if (soh < 0.8) return t.watch;
  return t.good;
}

export function healthLabel(soh: number | null | undefined): string {
  if (soh == null) return 'Unknown';
  if (soh < 0.65) return 'Replace';
  if (soh < 0.8) return 'Watch';
  return 'Good';
}

export function severityColor(t: Theme, s: 'info' | 'warn' | 'critical' | null): string {
  return s === 'critical' ? t.bad : s === 'warn' ? t.watch : s === 'info' ? t.accent : t.unknown;
}
