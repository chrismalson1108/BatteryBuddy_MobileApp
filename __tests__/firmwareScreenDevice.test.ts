import { readFileSync } from 'node:fs';
import { join } from 'node:path';

// The screen module is imported for its two pure helpers only; nothing here
// renders it, so its data and radio dependencies are stubbed out.
jest.mock('../src/db', () => ({}));
jest.mock('../src/state/store', () => ({ useApp: () => null }));
jest.mock('../src/lib/firmwareUpdate', () => ({}));
jest.mock('expo-router', () => ({}));

import { describedDevice, installRefusal } from '../src/app/firmware';

const read = (...p: string[]) => readFileSync(join(__dirname, '..', ...p), 'utf8');
// ⚠️ STRIP COMMENTS FIRST. The first version of this asserted on the raw file
// and failed on the comment EXPLAINING the bug - a test that cannot tell code
// from prose will also pass when the fix is only described.
const strip = (src: string) =>
  src.replace(/\/\*[\s\S]*?\*\//g, '').replace(/^\s*\/\/.*$/gm, '');
const fw      = strip(read('src', 'app', 'firmware.tsx'));
const vehicle = strip(read('src', 'app', 'vehicle', '[id].tsx'));
const db      = read('src', 'db', 'index.ts');

/**
 * ⚠️ THE FIRMWARE SCREEN IS WHERE "UPDATE" IS PRESSED, so showing the wrong
 * board is not a cosmetic mismatch. It fell back to devices[0] when given no
 * deviceId, and listDevices() orders created_at ASC - the OLDEST monitor ever
 * paired, whatever vehicle you came from. Measured 2026-09-26: the vehicle page
 * read v0.15.0 for Millennium Falcon while this screen read v0.14.0, because it
 * was describing the Toyota's board.
 */
describe('the firmware screen describes the board you came from', () => {
  it('listDevices is ordered oldest-first, which is what made the fallback wrong', () => {
    const fn = db.slice(db.indexOf('export async function listDevices'));
    expect(fn.slice(0, 300)).toMatch(/ORDER BY created_at ASC/);
  });

  // ⚠️ CONVERTED (cross:X-11 item 4, lead amendment B16). This was a grep for
  // `deviceId ? devices.find`; the selection is now describedDevice() and is
  // tested on what it returns. The no-devices[0] grep stays as a guard.
  it('describes the board it was asked about, and nothing when asked about none', () => {
    const oldest = { device_id: 'aaaaaaaaaaaa' } as any;   // listDevices puts the oldest first
    const mine = { device_id: '441d645096ae' } as any;
    expect(describedDevice([oldest, mine], '441d645096ae')).toBe(mine);
    expect(describedDevice([oldest, mine], undefined)).toBeNull();
    expect(describedDevice([oldest, mine], '')).toBeNull();
    expect(describedDevice([oldest, mine], 'ffffffffffff')).toBeNull();
    expect(describedDevice([], '441d645096ae')).toBeNull();
  });

  it('[source-text] never falls back to an arbitrary device, and selects through the helper', () => {
    expect(fw).not.toMatch(/devices\[0\]/);
    expect(fw).toMatch(/describedDevice\(devices,\s*deviceId\)/);
  });

  it('every push to /firmware carries a deviceId', () => {
    const pushes = vehicle.match(/router\.push\(\s*\{?[^)]*firmware[^)]*\)/g) ?? [];
    expect(pushes.length).toBeGreaterThan(0);
    for (const p of pushes) expect(p).toMatch(/deviceId/);
  });

  it('nothing pushes the bare route', () => {
    expect(vehicle).not.toMatch(/router\.push\(['"]\/firmware['"]\)/);
  });

  /**
   * ⚠️ AND THE INSTALL ITSELF. `installed` comes from the DB row for the
   * deviceId this screen was opened with; installFirmware writes over the
   * CONNECTED transport. With the wrong deviceId those are different boards,
   * so the version comparison and the flash target diverge - a current board
   * gets reflashed, or an out-of-date one reads "up to date" and never does.
   */
  // ⚠️ CONVERTED (B16): the refusal is installRefusal() and is tested on its
  // answers. It is also TIGHTER than the inline check it replaces, which let an
  // install through when either side was unknown (`device && activeDeviceId &&
  // ...`): with no described board, or no connected id, there is nothing to
  // compare, so it refuses rather than flash blind.
  it('refuses to install when the described board is not the connected one', () => {
    const d = { device_id: '441d645096ae' } as any;
    expect(installRefusal(d, '441d645096ae')).toBeNull();
    expect(installRefusal(d, '441d644f733a')).toMatch(/441d645096ae[\s\S]*441d644f733a/);
    expect(installRefusal(null, '441d645096ae')).not.toBeNull();
    expect(installRefusal(d, null)).not.toBeNull();
  });

  it('[source-text] the guard runs BEFORE any bytes are sent, and returns', () => {
    const fn = fw.slice(fw.indexOf('const runInstall'));
    const body = fn.slice(0, fn.indexOf('const startedAt'));
    expect(body).toMatch(/installRefusal\(device,\s*activeDeviceId/);
    expect(body).toMatch(/return;/);
    expect(fn.indexOf('installRefusal')).toBeLessThan(fn.indexOf('installFirmware'));
  });

  // ⚠️ A STALE CLOSURE DISARMED THE GUARD. runInstall was a useCallback over
  // [transport, reconnectIfIdle, load] only, so it kept the `device` (null) and
  // `activeDeviceId` of the render in which the transport last changed - with
  // the board already connected when the screen opened, the guard compared
  // nothing and let every install through.
  it('[source-text] runInstall re-binds when the described or connected board changes', () => {
    const fn = fw.slice(fw.indexOf('const runInstall'));
    const deps = /\},\s*\[([^\]]*)\]\);/.exec(fn)![1];
    for (const k of ['device', 'activeDeviceId', 'transport']) expect(deps).toMatch(new RegExp(`\\b${k}\\b`));
  });
});
