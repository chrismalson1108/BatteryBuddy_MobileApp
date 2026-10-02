/**
 * What location permission lets trip routes do (build 46).
 *
 * Its own module, importing only expo-location, so the Settings and trip
 * screens can ask without loading the tracker - which registers background
 * tasks and opens storage at import (src/lib/tripTracker.ts).
 */
import * as Location from 'expo-location';

/** 'always': routes record with the phone locked; 'while-using': only on screen; 'off': none. */
export type RoutePermission = 'always' | 'while-using' | 'off';

export async function routePermission(): Promise<RoutePermission> {
  try {
    if ((await Location.getBackgroundPermissionsAsync()).status === 'granted') return 'always';
    if ((await Location.getForegroundPermissionsAsync()).status === 'granted') return 'while-using';
  } catch { /* unknown reads as off */ }
  return 'off';
}
