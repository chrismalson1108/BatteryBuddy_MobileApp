/**
 * Paging a PostgREST read.
 *
 * ⚠️ THE BUG THIS EXISTS FOR IS SILENT BY CONSTRUCTION. `max_rows = 1000` on
 * this project, so a pull asking for 50 000 rows receives 1 000 and reports
 * success — no error, just a short array. On 2026-09-28 a second phone signed
 * into the same account showed one drive where the first phone showed three:
 * 5 279 samples were in the window, it got the oldest 1 000, and they ended two
 * days earlier. The cranks were all present, so nothing looked missing — the
 * two drives were re-labelled "starts with no drive", because deriveTrips reads
 * the sample log and there was no log to find a drive in.
 */
import { selectPaged } from '../src/lib/paged';

/** A fake server that serves `total` rows and never returns more than `cap`. */
function server(total: number, cap = 1000) {
  const calls: [number, number][] = [];
  const page = async (from: number, to: number) => {
    calls.push([from, to]);
    const want = Math.min(to - from + 1, cap);
    const rows = Array.from({ length: Math.max(0, Math.min(want, total - from)) },
      (_, i) => ({ id: from + i }));
    return { data: rows, error: null };
  };
  return { page, calls };
}

describe('reading past the server row cap', () => {
  it('gets all 5,279 rows — the real case', async () => {
    const { page, calls } = server(5279);
    const rows = await selectPaged(page);
    expect(rows).toHaveLength(5279);
    expect(rows[0]).toEqual({ id: 0 });
    expect(rows[5278]).toEqual({ id: 5278 });
    expect(calls.length).toBe(6);           // 5 full pages + one short
  });

  it('stops on the first short page rather than probing an empty one', async () => {
    const { page, calls } = server(1500);
    expect(await selectPaged(page)).toHaveLength(1500);
    expect(calls.length).toBe(2);
  });

  it('handles an exact multiple without looping forever', async () => {
    // 2000 rows in pages of 1000: the second page is FULL, so it must ask a
    // third time and get nothing. Stopping on a full page would lose nothing
    // here but would lose everything past 2000 on a bigger table.
    const { page, calls } = server(2000);
    expect(await selectPaged(page)).toHaveLength(2000);
    expect(calls.length).toBe(3);
  });

  it('is a single round trip when there is nothing to read', async () => {
    const { page, calls } = server(0);
    expect(await selectPaged(page)).toEqual([]);
    expect(calls.length).toBe(1);
  });

  it('cannot spin for ever if the server always returns a full page', async () => {
    // ⚠️ A RUNAWAY PULL WOULD BE WORSE THAN A TRUNCATED ONE - it never finishes
    // and the sync never completes. The hard cap bounds it.
    const page = async (from: number, to: number) => ({
      data: Array.from({ length: to - from + 1 }, (_, i) => ({ id: from + i })), error: null,
    });
    const rows = await selectPaged(page, 1000, 5000);
    expect(rows).toHaveLength(5000);
  });

  it('surfaces an error instead of returning a short read as success', async () => {
    // The whole failure mode is silence, so a real error must never be
    // swallowed into "that must be all of them".
    const page = async () => ({ data: null, error: new Error('network') });
    await expect(selectPaged(page)).rejects.toThrow('network');
  });

  it('respects a server cap SMALLER than the page size', async () => {
    // If pageSize were compared against what was REQUESTED rather than what was
    // served, a server capping below the page size would look like a short page
    // on the very first call and every table would truncate at the cap again.
    const { page } = server(2500, 500);
    const rows = await selectPaged(page, 500);
    expect(rows).toHaveLength(2500);
  });
});
