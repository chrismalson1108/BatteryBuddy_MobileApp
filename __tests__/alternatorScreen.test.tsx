/**
 * The alternator screen MOUNTS and renders its numbers. tsc and the domain
 * tests cannot catch an unbound identifier or a screen that throws on open
 * (CLAUDE.md), so this renders it against a stubbed database.
 */
import React from 'react';
import renderer, { act } from 'react-test-renderer';

jest.mock('expo-router', () => ({
  useLocalSearchParams: () => ({ id: 'veh1' }),
  useNavigation: () => ({ setOptions: jest.fn() }),
  useRouter: () => ({ push: jest.fn() }),
  useFocusEffect: (cb: () => void) => { const R = require('react'); R.useEffect(() => { cb(); }, [cb]); },
}));
jest.mock('../src/state/store', () => ({
  useApp: (sel: any) => sel({
    fleet: [{ vehicle: { id: 'veh1', name: 'Falcon' }, device: { device_id: 'dev1', zeroed: 0 } }],
  }),
}));
jest.mock('../src/db', () => {
  const log: any[] = [];
  for (let i = 0; i <= 60; i++) log.push({ epoch_s: 1000 + i * 10, volts: i === 1 ? 14.52 : 14.1, amps: i === 1 ? 38 : 3, temp_c: 25, soc: null });
  return {
    listSamples: jest.fn(async () => log),
    listCranks: jest.fn(async () => [{ seq: 1, epochS: 990, vMax: 14.61, iMax: 42, vRest: 12.6, vMin: 9, iPeak: -500 }]),
  };
});
jest.mock('../src/app/(tabs)/trips', () => ({
  humanDuration: (s: number) => `${Math.round(s / 60)} min`,
  whenLabel: () => 'Today',
}));

// eslint-disable-next-line @typescript-eslint/no-var-requires
const Screen = require('../src/app/alternator/[id]').default;

const text = (tree: renderer.ReactTestRenderer) =>
  JSON.stringify(tree.toJSON());

test('renders the drive figures, the post-start peaks, and no ripple number', async () => {
  let tree!: renderer.ReactTestRenderer;
  await act(async () => { tree = renderer.create(<Screen />); });
  await act(async () => { await new Promise((r) => setTimeout(r, 0)); });
  const s = text(tree);
  expect(s).toContain('14.52');          // loaded output: volts at peak charge
  expect(s).toContain('38');             // peak charge over the drive
  expect(s).toContain('14.61 V');        // vMax, moved from the crank screen
  expect(s).toContain('42 A');           // iMax, moved from the crank screen
  expect(s).toContain('Not measured yet');
  expect(s).toContain('not zeroed');
});
