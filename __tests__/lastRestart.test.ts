/**
 * The reconnecting banner's "Last reported restart" line (vehicle/[id].tsx).
 *
 * ⚠️ THE STORED CODE IS THE CAUSE OF AN EARLIER BOOT, NOT OF THIS DROP.
 * devices.last_error_code is STATUS byte 28 from the last sync, kept by
 * upsertDevice's COALESCE. Shown bare while reconnecting, a task-watchdog
 * reset from days ago read as the reason for today's drop - a cause nobody
 * measured. So the line says "reported", says WHEN that boot was, and is
 * shown only for firmware that is KNOWN to report the byte.
 */
import { lastReportedRestart } from '../src/domain/lastRestart';

const NOW = 1_790_000_000;
const dev = (over: Partial<Parameters<typeof lastReportedRestart>[0]> = {}) => ({
  last_error_code: 6, firmware: '0.28.0', clock_epoch_s: NOW - 7200, clock_uptime_ms: 3_600_000, ...over,
});

test('names a reported fault and when that boot happened', () => {
  const r = lastReportedRestart(dev(), NOW);
  expect(r).not.toBeNull();
  expect(r!.label).toBe('task watchdog');
  // synced 2 h ago with 1 h of uptime: that boot was 3 h ago
  expect(r!.bootEpochS).toBe(NOW - 7200 - 3600);
  expect(r!.text).toBe('Last reported restart: task watchdog, 3.0 h ago');
});

test('never names which task starved (unproven)', () => {
  expect(lastReportedRestart(dev(), NOW)!.text).not.toMatch(/main loop|sampler|blocked/);
});

test('unknown firmware is not assumed to report the byte', () => {
  expect(lastReportedRestart(dev({ firmware: null }), NOW)).toBeNull();
  expect(lastReportedRestart(dev({ firmware: 'garbage' }), NOW)).toBeNull();
});

test('firmware before 0.26.0 sends 0 at byte 28: nothing is named', () => {
  expect(lastReportedRestart(dev({ firmware: '0.25.0' }), NOW)).toBeNull();
});

test('a power-on or a software restart is not news', () => {
  expect(lastReportedRestart(dev({ last_error_code: 1 }), NOW)).toBeNull();
  expect(lastReportedRestart(dev({ last_error_code: 3 }), NOW)).toBeNull();
  expect(lastReportedRestart(dev({ last_error_code: null }), NOW)).toBeNull();
});

test('without a clock and uptime the line still says "reported" and gives no time', () => {
  const r = lastReportedRestart(dev({ clock_uptime_ms: null }), NOW);
  expect(r!.bootEpochS).toBeNull();
  expect(r!.text).toBe('Last reported restart: task watchdog');
});
