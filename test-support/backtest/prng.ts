/**
 * The one seeded random source of the backtest harness (plan B1.2), so every bootstrap and every
 * synthetic draw is byte-deterministic: the same seed gives the same sequence on every machine.
 *
 * mulberry32 (Tommy Ettinger's 32-bit generator, public domain): one 32-bit state, Math.imul for the
 * multiplications, so the result does not depend on floating-point rounding. It is not cryptographic
 * and is not meant to be; it is meant to be reproducible.
 */

/** The harness's default seed. A metric that uses another seed says so in its registry entry. */
export const DEFAULT_SEED = 20261020;

/** A uniform generator on [0, 1). Each call advances the state. */
export function mulberry32(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/** An integer index in [0, n) from a generator. */
export function randIndex(rng: () => number, n: number): number {
  return Math.min(n - 1, Math.floor(rng() * n));
}
