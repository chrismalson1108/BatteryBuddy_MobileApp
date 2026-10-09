/**
 * Luke-feedback audit #8: "Rest not found" from the vehicle screen's card.
 *
 * The vehicle screen builds its rests from the last 24 h of the log; the
 * detail screen from all of it. A rest's id is its start, so for a rest the
 * window cuts the two disagree. findRest() follows the reading's own time.
 */
import { buildRests, findRest, type BoardOcv, type BoardRead, type RestLogRow, type StoredOcv } from '../src/domain/restReadings';
import F from './fixtures/rests_2026-10-02.json';

type Board = { deviceId: string; log: number[][]; board: BoardOcv[]; stored: StoredOcv[]; reads: BoardRead[] };
const rowsOf = (l: number[][]): RestLogRow[] => l.map(([e, v, a, t]) => ({ epoch_s: e, volts: v, amps: a, temp_c: t }));

describe.each(['lukesmobile', 'falcon'])('%s: a link from a 24 h window lands on the full-log rest', (name) => {
  const b = (F as any)[name] as Board;
  const log = rowsOf(b.log);
  const full = buildRests({ log, board: b.board, stored: b.stored, reads: b.reads });
  // Cut the log so the window edge falls inside the data, as the vehicle screen's does.
  const lastS = Math.max(...log.map((r) => r.epoch_s));
  const windowed = buildRests({ log: log.filter((r) => r.epoch_s >= lastS - 86400), board: b.board, stored: b.stored, reads: b.reads });
  const linked = windowed.filter((w) => w.best);

  it('has rests to link from', () => { expect(linked.length).toBeGreaterThan(0); });

  it('finds every rest the vehicle screen could link to', () => {
    for (const w of linked) {
      const r = findRest(full, w.id, w.best!.atS);
      expect(r).not.toBeNull();
      expect(r!.startS).toBeLessThanOrEqual(w.best!.atS);
      // The same measured reading is in it: not merely a rest nearby.
      const at = w.best!.atS;
      expect(r!.direct.some((d) => d.atS === at) || r!.readings65.some((x) => x.atS === at) || r!.best?.atS === at).toBe(true);
    }
  });

  it('an exact id still wins', () => {
    for (const r of full) expect(findRest(full, r.id, 0)).toBe(r);
  });
});

it('the window really does change ids (the control: without findRest this 404s)', () => {
  const mismatched = ['lukesmobile', 'falcon'].flatMap((name) => {
    const b = (F as any)[name] as Board;
    const log = rowsOf(b.log);
    const full = buildRests({ log, board: b.board, stored: b.stored, reads: b.reads });
    const lastS = Math.max(...log.map((r) => r.epoch_s));
    const windowed = buildRests({ log: log.filter((r) => r.epoch_s >= lastS - 86400), board: b.board, stored: b.stored, reads: b.reads });
    return windowed.filter((w) => w.best && !full.some((r) => r.id === w.id));
  });
  expect(mismatched.length).toBeGreaterThan(0);
});

it('no reading time and no id match: not found, rather than a guess', () => {
  expect(findRest([], 'x', 5)).toBeNull();
  const b = (F as any).lukesmobile as Board;
  const full = buildRests({ log: rowsOf(b.log), board: b.board, stored: b.stored, reads: b.reads });
  expect(findRest(full, 'nope', null)).toBeNull();
});
