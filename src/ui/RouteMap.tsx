/**
 * The drive drawn on a map, coloured by what the battery was doing.
 *
 * !! THE NATIVE MODULE IS REQUIRED LAZILY AND THE FAILURE IS RENDERED, NOT
 * THROWN. react-native-maps only exists in a binary built since it was added,
 * and an OTA update reaches older installs. A module-scope import there is not
 * a missing map - it is a blank screen on a route the rest of the app links to.
 * The same reason mapsAvailable() exists in the other project.
 */

import React, { useMemo } from 'react';
import { View } from 'react-native';
import { Caption } from './components';
import { radius, space, useTheme } from './theme';
import { boundsOf, routeRuns, type RoutePoint } from '../domain/route';

type MapsModule = {
  default: React.ComponentType<any>;
  Polyline: React.ComponentType<any>;
  Marker: React.ComponentType<any>;
  PROVIDER_DEFAULT?: unknown;
};

let maps: MapsModule | null = null;
let mapsError: string | null = null;
try {
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  maps = require('react-native-maps') as MapsModule;
} catch (e) {
  mapsError = e instanceof Error ? e.message : String(e);
}

/** Whether this build can draw a map at all. Exported so callers can branch. */
export function mapsAvailable(): boolean {
  return maps != null && typeof maps.default === 'function';
}

export interface RouteMapProps {
  points: RoutePoint[];
  /**
   * Places to pin: where the drive started and where the car was left. A pin
   * draws a map on its own (build 46) - a drive the phone saw only at its ends
   * still says where it went from and to.
   */
  starts?: { lat: number; lng: number; label: string; kind?: 'start' | 'end' }[];
  height?: number;
  /** What to say when there is nothing to draw, instead of "No location was recorded" (E48: a refused route). */
  emptyText?: string;
}

export function RouteMap({ points, starts = [], height = 240, emptyText }: RouteMapProps) {
  const t = useTheme();
  const region = useMemo(() => boundsOf([...points, ...starts]), [points, starts]);
  const runs = useMemo(() => routeRuns(points), [points]);

  if (!mapsAvailable()) {
    return (
      <View style={{ padding: space.md, backgroundColor: t.surfaceAlt, borderRadius: radius.md }}>
        <Caption>
          This build cannot draw maps. Install the latest build of the app to see the route; the
          drive itself is recorded either way.
        </Caption>
      </View>
    );
  }
  if (!region || (points.length < 2 && starts.length === 0)) {
    return (
      <View style={{ padding: space.md, backgroundColor: t.surfaceAlt, borderRadius: radius.md }}>
        <Caption>
          {emptyText ?? 'No location was recorded for this drive. The route comes from the phone\'s location, so a '
            + 'bench test, or a drive taken without the phone, has none.'}
        </Caption>
      </View>
    );
  }

  const MapView = maps!.default;
  const { Polyline, Marker } = maps!;

  return (
    <View style={{ height, borderRadius: radius.md, overflow: 'hidden' }}>
      <MapView
        style={{ flex: 1 }}
        initialRegion={region}
        showsUserLocation={false}
        toolbarEnabled={false}
        accessibilityLabel="Route of this drive, coloured green where the battery was charging and red where it was being drawn down"
      >
        {/* !! EACH PAIR KEEPS ITS OWN COLOUR. Two long polylines split at zero
            current leave a gap at every crossing and put the colour on the
            wrong side of it - the same reason CurrentTrace colours per pair.
            An unknown stretch is drawn in the muted colour rather than guessed.
            Consecutive pairs of one colour are ONE polyline (routeRuns): one
            per pair was 14,403 native overlays on a long drive, and froze the
            phone (perf/smooth-screens). */}
        {runs.map((s, i) => (
          <Polyline
            key={i}
            coordinates={s.points.map((p) => ({ latitude: p.lat, longitude: p.lng }))}
            strokeColor={s.charging == null ? t.textDim : s.charging ? t.good : t.bad}
            strokeWidth={5}
          />
        ))}
        {starts.map((m, i) => (
          <Marker
            key={`m${i}`}
            coordinate={{ latitude: m.lat, longitude: m.lng }}
            title={m.label}
            pinColor={m.kind === 'end' ? t.watch : t.accent}
          />
        ))}
      </MapView>
    </View>
  );
}
