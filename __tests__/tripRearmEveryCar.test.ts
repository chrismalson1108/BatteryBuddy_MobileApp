/**
 * E43, Chris 2026-11-15: E42's geofence re-arm from a parked link applies per
 * car, for every car this phone links to - not only the cars this phone has
 * recorded a drive of. In a household, the phone that links to the second car
 * may never have driven it.
 *
 * ⚠️ BUT STILL NEVER A BENCH BOARD (E42's reason stands): the store says `car`
 * only for an active vehicle's board that has recorded an engine start. Without
 * that word the old rule holds: no armed spot on this phone, no geofence.
 */
jest.mock('@react-native-async-storage/async-storage', () =>
  require('@react-native-async-storage/async-storage/jest/async-storage-mock'));
jest.mock('expo-location', () => require('../test-utils/fakeLocation').sharedFakeLocation().location);
jest.mock('expo-task-manager', () => require('../test-utils/fakeLocation').sharedFakeLocation().taskManager);
jest.mock('../src/db', () => {
  const rows: any[] = [];
  let n = 0;
  return {
    recordLocation: jest.fn(async () => {}),
    newId: () => `ev${++n}`,
    insertAppEvent: jest.fn(async (r: any) => { rows.push(r); }),
    insertAppEventSync: () => false,
    pruneAppEvents: jest.fn(async () => 0),
    __rows: rows,
  };
});

import AsyncStorage from '@react-native-async-storage/async-storage';
import { resetEventLogForTests } from '../src/lib/eventLog';
import { _resetTripTrackerForTests, armedParkedEpochs, noteParkedLink } from '../src/lib/tripTracker';
import { HOME, sharedFakeLocation } from '../test-utils/fakeLocation';

const fake = sharedFakeLocation();
const CAR_B = '441d644f733a';

async function settle() {
  for (let i = 0; i < 10; i++) { await fake.flush(); await new Promise<void>((r) => setImmediate(r)); }
}

beforeEach(async () => {
  fake.reset();
  fake.move({ ...HOME });
  await AsyncStorage.clear();
  _resetTripTrackerForTests();
  resetEventLogForTests();
});

it('a household car this phone never drove: with the store\'s word that it is a car, its geofence is armed where the phone is', async () => {
  expect(await noteParkedLink(CAR_B, { car: true })).toBe('armed');
  await settle();
  expect(fake.regions.map((r) => r.identifier)).toEqual([`park:${CAR_B}`]);
  expect(await AsyncStorage.getItem(`trip.geofenceState.${CAR_B}`)).toBe('inside');
  expect(Object.keys(await armedParkedEpochs())).toEqual([CAR_B]);
});

it('without it (a bench board, or a board that has never started an engine): no geofence, exactly as E42', async () => {
  expect(await noteParkedLink(CAR_B)).toBe('never-driven');
  expect(await noteParkedLink('a1b2c3d4be7c', { car: false })).toBe('never-driven');
  await settle();
  expect(fake.regions).toEqual([]);
});
