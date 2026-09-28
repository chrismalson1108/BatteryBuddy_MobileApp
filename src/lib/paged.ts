/**
 * Paged reads for PostgREST, because `.limit()` is a request and not a promise.
 */

/**
 * Read every row a query matches, in pages.
 *
 * ⚠️ `.limit(n)` IS A REQUEST, NOT A GUARANTEE. This project's PostgREST is
 * configured `max_rows = 1000`, so a pull asking for 50 000 silently receives
 * 1 000 and reports success. Nothing errors, the array is simply short - and
 * whichever rows the ORDER BY put last are the ones that vanish.
 *
 * ⚠️ WHICH MADE ASCENDING ORDER THE WORST POSSIBLE CHOICE, and four pulls used
 * it. On 2026-09-28 a second phone signed into the same account showed the
 * Sep 25 drive and neither of Sep 27's: 5 279 samples were in the 30-day
 * window, it received the oldest 1 000, and they stopped at Sep 25 21:41. The
 * cranks were all there - they are a different table - so the two drives did
 * not go missing, they were re-classified as "starts with no drive", because
 * deriveTrips reads the SAMPLE log and there was no log to find a drive in.
 * A second phone that is quietly two days stale is worse than one that is
 * visibly empty.
 *
 * Pages with `.range()` until a short page arrives. `hardCap` stops a runaway
 * loop if the server ever returns a full page forever.
 */
export async function selectPaged<T = any>(
  page: (from: number, to: number) => PromiseLike<{ data: T[] | null; error: any }>,
  pageSize = 1000,
  hardCap = 100_000,
): Promise<T[]> {
  const out: T[] = [];
  for (let from = 0; from < hardCap; from += pageSize) {
    const { data, error } = await page(from, from + pageSize - 1);
    if (error) throw error;
    const got = data ?? [];
    out.push(...got);
    // ⚠️ SHORT PAGE MEANS THE END. Testing `got.length === 0` instead would
    // cost one wasted round trip per table on every sync, and testing against
    // the REQUESTED size rather than the served size would loop for ever the
    // moment the server's cap is lower than pageSize.
    if (got.length < pageSize) break;
  }
  return out;
}

