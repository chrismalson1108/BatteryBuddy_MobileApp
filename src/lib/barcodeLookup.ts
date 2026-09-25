/**
 * Barcode -> battery specifications, in three tiers.
 *
 *   1. the shared catalog in Postgres  (free, instant, works for everyone)
 *   2. a public UPC product database   (slow, rate-limited, once per barcode ever)
 *   3. nothing, honestly reported      (most barcodes are not batteries)
 *
 * ⚠️ TIER 2 IS RATE LIMITED TO ROUGHLY SIX REQUESTS PER THIRTY SECONDS, WHICH
 * IS WHY TIER 1 IS NOT AN OPTIMISATION. Without the cache, re-opening the
 * commissioning screen a handful of times exhausts the budget and the lookup
 * starts failing intermittently — which reads as a broken feature rather than a
 * throttled one. Every result is written back, INCLUDING A MISS: a faucet's
 * barcode is a permanent fact about that barcode, and re-spending a request to
 * rediscover it is the same bug as not caching at all.
 *
 * ⚠️ THIS SENDS THE SCANNED CODE TO A THIRD PARTY, AND THE SCANNER SCREEN HAD
 * TO STOP SAYING OTHERWISE. Its copy read "Nothing is uploaded — the code is
 * decoded on this phone", which was true when the scan was purely local and
 * became a false privacy claim the moment this file existed. A barcode is a
 * product identifier and not personal data, but the promise still has to match
 * the behaviour.
 */

import { supabase } from './supabase';
import { parseBatteryFacts, type ProductFacts } from '../domain/productLookup';
import type { Chemistry } from '../device/contract';

export interface LookupResult extends ProductFacts {
  title: string | null;
  /** Where the answer came from, for copy that does not overstate it. */
  source: 'catalog' | 'web';
  /** False means "we looked and this barcode has no specifications". */
  foundSpecs: boolean;
}

const UPC_ENDPOINT = 'https://api.upcitemdb.com/prod/trial/lookup?upc=';
const TIMEOUT_MS = 8000;

/** A UPC/EAN is 8–14 digits. Anything else is a part number, not a retail code. */
function isRetailCode(s: string): boolean {
  return /^\d{8,14}$/.test(s.trim());
}

async function fromCatalog(barcode: string): Promise<LookupResult | null> {
  const sb = supabase();
  if (!sb) return null;
  const { data, error } = await sb
    .from('battery_catalog')
    .select('*')
    .eq('barcode', barcode)
    .maybeSingle();
  if (error || !data) return null;
  return {
    brand: data.brand ?? null,
    title: data.title ?? null,
    groupSize: data.group_size ?? null,
    cca: data.rated_cca ?? null,
    ah: data.rated_ah ?? null,
    reserveMin: data.reserve_min ?? null,
    chemistry: (data.chemistry ?? null) as Chemistry | null,
    found: [],
    source: 'catalog',
    foundSpecs: !!data.found_specs,
  };
}

/** Best-effort write-back. A failure here must never fail the lookup. */
async function remember(barcode: string, r: LookupResult): Promise<void> {
  const sb = supabase();
  if (!sb) return;
  try {
    // The table is append-only and has no update policy, so a row somebody
    // else inserted a moment ago simply wins. That is the intended outcome.
    await sb.from('battery_catalog').insert({
      barcode,
      brand: r.brand,
      title: r.title,
      group_size: r.groupSize,
      rated_cca: r.cca,
      rated_ah: r.ah,
      reserve_min: r.reserveMin,
      chemistry: r.chemistry,
      source: 'upc',
      found_specs: r.foundSpecs,
    });
  } catch { /* cache miss next time is the only cost */ }
}

async function fromWeb(barcode: string): Promise<LookupResult | null> {
  const ctl = new AbortController();
  const timer = setTimeout(() => ctl.abort(), TIMEOUT_MS);
  try {
    const res = await fetch(UPC_ENDPOINT + encodeURIComponent(barcode), { signal: ctl.signal });
    // ⚠️ 429 IS NOT "NO SUCH BATTERY". Reporting a throttle as a miss would
    // cache the wrong answer permanently, so it returns null WITHOUT writing.
    if (!res.ok) return null;
    const json: any = await res.json();
    const item = json?.items?.[0];
    if (!item) {
      // A genuine negative: the database has no such product. Worth caching.
      return {
        brand: null, title: null, groupSize: null, cca: null, ah: null,
        reserveMin: null, chemistry: null, found: [],
        source: 'web', foundSpecs: false,
      };
    }
    const title = String(item.title ?? '');
    const facts = parseBatteryFacts(`${title} ${item.description ?? ''}`, item.brand ?? null);
    return { ...facts, title: title || null, source: 'web', foundSpecs: facts.found.length > 0 };
  } catch {
    return null; // offline, timeout, malformed — all "we could not ask"
  } finally {
    clearTimeout(timer);
  }
}

/**
 * Look a scanned code up. Never throws; returns null when the answer is simply
 * unknown, which the caller must not present as "this battery has no specs".
 */
export async function lookupBarcode(barcode: string): Promise<LookupResult | null> {
  const code = barcode.trim();
  if (!code) return null;

  try {
    const cached = await fromCatalog(code);
    if (cached) return cached;
  } catch { /* fall through to the network */ }

  // Part numbers are not in a retail product database, and asking spends a
  // request from a very small budget to learn nothing.
  if (!isRetailCode(code)) return null;

  const web = await fromWeb(code);
  if (web) void remember(code, web);
  return web;
}
