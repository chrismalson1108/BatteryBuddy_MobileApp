import { readFileSync } from 'node:fs';
import { join } from 'node:path';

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

  it('never falls back to an arbitrary device', () => {
    expect(fw).not.toMatch(/devices\[0\]/);
    expect(fw).toMatch(/deviceId\s*\?\s*devices\.find/);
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
  it('refuses to install when the described board is not the connected one', () => {
    const fn = fw.slice(fw.indexOf('const runInstall'));
    const body = fn.slice(0, fn.indexOf('const startedAt'));
    expect(body).toMatch(/device\.device_id\s*!==\s*activeDeviceId/);
    expect(body).toMatch(/return;/);
  });

  it('the guard runs BEFORE any bytes are sent', () => {
    const fn = fw.slice(fw.indexOf('const runInstall'));
    expect(fn.indexOf('activeDeviceId')).toBeLessThan(fn.indexOf('installFirmware'));
  });
});
