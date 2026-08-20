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

const palette = {
  // Health. Deliberately distinguishable without relying on red/green alone —
  // each state also carries a distinct icon and label everywhere it appears.
  good: '#0F9D58',
  goodDim: '#0B6B3C',
  watch: '#E8901A',
  watchDim: '#A2620E',
  bad: '#D93025',
  badDim: '#932018',
  unknown: '#6B7280',

  accent: '#2F6FED',
  accentDim: '#1B4CB8',
} as const;

export const lightTheme = {
  mode: 'light' as const,
  bg: '#F6F7F9',
  surface: '#FFFFFF',
  surfaceAlt: '#EEF1F5',
  border: '#D8DEE7',
  text: '#111418',
  textDim: '#5A6572',
  textFaint: '#8994A3',
  ...palette,
  chartGrid: '#E3E8EF',
  chartLine: '#2F6FED',
  shadow: 'rgba(16,24,40,0.10)',
};

export const darkTheme = {
  mode: 'dark' as const,
  bg: '#0E1116',
  surface: '#171B22',
  surfaceAlt: '#1F242D',
  border: '#2C333E',
  text: '#F2F5F9',
  textDim: '#A2ADBB',
  textFaint: '#6C7889',
  ...palette,
  good: '#25C277',
  watch: '#F2A93B',
  bad: '#F0554B',
  accent: '#5B92FF',
  chartGrid: '#252B34',
  chartLine: '#5B92FF',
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
