/**
 * Tab icons, drawn rather than imported.
 *
 * ⚠️ @expo/vector-icons IS NOT INSTALLED HERE, AND ADDING IT WOULD COST EVERY
 * OTA. package.json is an Expo fingerprint input, so a new dependency changes
 * the runtime version — every update published afterwards targets a runtime no
 * installed build has, publishes green, and reaches nobody until a new native
 * build ships and is installed. Three updates were lost to exactly that on this
 * project. react-native-svg is already a dependency, so three icons are cheaper
 * drawn than depended upon.
 *
 * Stroke-only, currentColor-style (the colour is passed in), 24x24 grid, so
 * they sit correctly next to the tab labels at any scale.
 */

import React from 'react';
import { View, type ColorValue } from 'react-native';
import Svg, { Circle, Path, Rect } from 'react-native-svg';

import type { Tone } from './theme';

export interface IconProps {
  // ⚠️ ColorValue, NOT string. react-navigation hands tabBarIcon a ColorValue,
  // which is a string OR an opaque platform colour, so typing this as string
  // makes every call site a type error at the one place the icons are used.
  color: ColorValue;
  size?: number;
  /** Tab bars read better when the active icon is heavier than the inactive one. */
  active?: boolean;
}

function strokeWidthFor(active?: boolean) {
  return active ? 2.1 : 1.7;
}

export function CarIcon({ color, size = 24, active }: IconProps) {
  const strokeWidth = strokeWidthFor(active);
  return (
    <Svg width={size} height={size} viewBox="0 0 24 24" fill="none">
      <Path
        d="M5 11l1.6-4.2A2.2 2.2 0 0 1 8.7 5.4h6.6a2.2 2.2 0 0 1 2.1 1.4L19 11"
        stroke={color} strokeWidth={strokeWidth} strokeLinecap="round" strokeLinejoin="round"
      />
      <Rect x={3} y={11} width={18} height={6.4} rx={2} stroke={color} strokeWidth={strokeWidth} />
      <Circle cx={7.6} cy={17.4} r={1.7} stroke={color} strokeWidth={strokeWidth} />
      <Circle cx={16.4} cy={17.4} r={1.7} stroke={color} strokeWidth={strokeWidth} />
    </Svg>
  );
}

export function BellIcon({ color, size = 24, active }: IconProps) {
  const strokeWidth = strokeWidthFor(active);
  return (
    <Svg width={size} height={size} viewBox="0 0 24 24" fill="none">
      <Path
        d="M6.2 9.4a5.8 5.8 0 0 1 11.6 0c0 5.2 2.2 6.6 2.2 6.6H4s2.2-1.4 2.2-6.6Z"
        stroke={color} strokeWidth={strokeWidth} strokeLinejoin="round"
      />
      <Path d="M10.2 19.2a2.1 2.1 0 0 0 3.6 0" stroke={color} strokeWidth={strokeWidth} strokeLinecap="round" />
    </Svg>
  );
}

export function SlidersIcon({ color, size = 24, active }: IconProps) {
  const strokeWidth = strokeWidthFor(active);
  const line = (y: number) => (
    <Path d={`M3.6 ${y}h16.8`} stroke={color} strokeWidth={strokeWidth} strokeLinecap="round" />
  );
  return (
    <Svg width={size} height={size} viewBox="0 0 24 24" fill="none">
      {line(7)}
      {line(12)}
      {line(17)}
      <Circle cx={9} cy={7} r={2.1} stroke={color} strokeWidth={strokeWidth} fill="none" />
      <Circle cx={15.5} cy={12} r={2.1} stroke={color} strokeWidth={strokeWidth} fill="none" />
      <Circle cx={8} cy={17} r={2.1} stroke={color} strokeWidth={strokeWidth} fill="none" />
    </Svg>
  );
}

/**
 * A route, for the Trips tab.
 *
 * ⚠️ A WINDING LINE WITH A PIN, NOT A MAP PIN ALONE. A pin reads as "find a
 * place"; the tab is a history of journeys, and the line is what distinguishes
 * it from the Vehicles tab at a glance in a 24-pixel square.
 */
export function RouteIcon({ color, size = 24, active }: IconProps) {
  const strokeWidth = strokeWidthFor(active);
  return (
    <Svg width={size} height={size} viewBox="0 0 24 24" fill="none">
      <Path
        d="M6.5 19c0-3.2 4-3.2 4-6.4S6.5 9.4 6.5 6.2"
        stroke={color} strokeWidth={strokeWidth} strokeLinecap="round"
        strokeDasharray="0.1 3.2"
      />
      <Circle cx={6.5} cy={19} r={1.9} stroke={color} strokeWidth={strokeWidth} />
      <Path
        d="M17.5 4.6c1.9 0 3.4 1.5 3.4 3.4 0 2.4-3.4 6-3.4 6s-3.4-3.6-3.4-6c0-1.9 1.5-3.4 3.4-3.4z"
        stroke={color} strokeWidth={strokeWidth} strokeLinejoin="round"
      />
      <Circle cx={17.5} cy={8} r={1.1} fill={color} />
    </Svg>
  );
}

/** A padlock: a network that needs a password (the WiFi setup screen's scan list). Not a tab icon. */
export function LockIcon({ color, size = 16, active }: IconProps) {
  const strokeWidth = strokeWidthFor(active);
  return (
    <Svg width={size} height={size} viewBox="0 0 24 24" fill="none">
      <Rect x={5} y={10.5} width={14} height={10} rx={2} stroke={color} strokeWidth={strokeWidth} />
      <Path d="M8 10.5V7.6a4 4 0 0 1 8 0v2.9" stroke={color} strokeWidth={strokeWidth} strokeLinecap="round" />
    </Svg>
  );
}

/* ------------------------------------------------------------------ status glyphs (E46 spec A.4.4) */

/**
 * The status glyphs. ⚠️ A GLYPH NEVER CARRIES MEANING ALONE: it always sits beside a word, and it is hidden from
 * VoiceOver (the word is read). It encodes CERTAINTY as well as tone: the octagon is a firm "act" verdict (R3, R4), the
 * triangle "check" in either the watch or the bad tone (R5-R11), so StatusLine and Notice take the glyph explicitly
 * and GLYPH_FOR_TONE is only a default for callers with no rule.
 *
 * SVG, not SF Symbols: react-native-svg renders the same in Jest, the simulator and the device, and expo-symbols has
 * never been called from JS in the shipped binary (its v57 API is beta).
 */
export type GlyphName = 'check' | 'triangle' | 'octagon' | 'hourglass' | 'clock' | 'info';

export function Glyph({ name, color, size = 18, testID }: { name: GlyphName; color: string; size?: number; testID?: string }) {
  const sw = 2;
  const common = { stroke: color, strokeWidth: sw, strokeLinecap: 'round' as const, strokeLinejoin: 'round' as const, fill: 'none' };
  let body: React.ReactNode;
  switch (name) {
    case 'check':
      body = (
        <>
          {/* A filled disc under its own outline: no second colour, so it needs no on-colour token. */}
          <Circle cx={12} cy={12} r={9.2} {...common} fill={color} fillOpacity={0.18} />
          <Path d="M7.8 12.3l2.9 2.9 5.5-5.9" {...common} />
        </>
      );
      break;
    case 'triangle':
      body = (
        <>
          <Path d="M12 3.2 21.4 19.6a.9.9 0 0 1-.8 1.4H3.4a.9.9 0 0 1-.8-1.4Z" {...common} />
          <Path d="M12 9.4v5" {...common} />
          <Circle cx={12} cy={17.6} r={1.15} fill={color} />
        </>
      );
      break;
    case 'octagon':
      body = (
        <>
          <Path d="M8.3 2.8h7.4l5.5 5.5v7.4l-5.5 5.5H8.3l-5.5-5.5V8.3Z" {...common} />
          <Path d="M12 7.4v5.6" {...common} />
          <Circle cx={12} cy={16.4} r={1.15} fill={color} />
        </>
      );
      break;
    case 'hourglass':
      body = (
        <>
          <Path d="M6.5 3h11M6.5 21h11" {...common} />
          <Path d="M7.5 3c0 4.5 4.5 6 4.5 9s-4.5 4.5-4.5 9M16.5 3c0 4.5-4.5 6-4.5 9s4.5 4.5 4.5 9" {...common} />
        </>
      );
      break;
    case 'clock':
      body = (
        <>
          <Circle cx={12} cy={12} r={9.2} {...common} />
          <Path d="M12 7v5.3l3.4 2.1" {...common} />
        </>
      );
      break;
    default:
      body = (
        <>
          <Circle cx={12} cy={12} r={9.2} {...common} />
          <Path d="M12 11v5.6" {...common} />
          <Circle cx={12} cy={7.7} r={1.15} fill={color} />
        </>
      );
  }
  return (
    <View
      testID={testID}
      accessible={false}
      accessibilityElementsHidden
      importantForAccessibility="no-hide-descendants"
      style={{ width: size, height: size }}
    >
      <Svg width={size} height={size} viewBox="0 0 24 24" fill="none">{body}</Svg>
    </View>
  );
}

/** A DEFAULT only (A.4.4): good check, watch triangle, bad octagon, neutral hourglass. */
export const GLYPH_FOR_TONE: Readonly<Record<Tone, GlyphName>> = Object.freeze({
  good: 'check', watch: 'triangle', bad: 'octagon', neutral: 'hourglass',
});
