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
import type { ColorValue } from 'react-native';
import Svg, { Circle, Path, Rect } from 'react-native-svg';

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
