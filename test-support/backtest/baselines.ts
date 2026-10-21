/**
 * The no-information baselines every method is scored against (plan B1.2). A method that does not beat
 * "assume the battery sits where it usually does" has not shown skill, whatever its RMS (study 2026-10-20
 * 3.1 and 6.3: the constant guess scored 39 mV, the running mean of earlier truths 4.5 points - better
 * than every counter).
 *
 * Each baseline is a Model (metrics.ts), so it runs leave-one-out (metrics.loo) or time-ordered
 * (metrics.timeOrdered) with the same code as the methods it is compared with. The convenience functions
 * below are the CAUSAL forms: item k sees only items 0..k-1.
 */
import { mean, timeOrdered, type Model } from './metrics';

/** One scored item: when it happened and its truth (volts, or SoC points, as the caller chooses). */
export interface TruthItem { t: number; truth: number | null }

/** Constant: the mean of the training truths. */
export const constantModel: Model<TruthItem, number> = {
  fit: (train) => mean(train.map((x) => x.truth)),
  predict: (m) => m,
};

/** Last value: the newest training truth. */
export const lastTruthModel: Model<TruthItem, number> = {
  fit: (train) => {
    for (let i = train.length - 1; i >= 0; i--) {
      const v = train[i].truth;
      if (typeof v === 'number' && Number.isFinite(v)) return v;
    }
    return null;
  },
  predict: (m) => m,
};

function assertTimeOrder(items: readonly TruthItem[]): void {
  for (let i = 1; i < items.length; i++) {
    if (!(items[i].t >= items[i - 1].t)) throw new RangeError(`baseline items must be in time order (item ${i})`);
  }
}

/** Causal running mean: item k is predicted by the mean of the truths before it. Item 0 has none (null). */
export function runningMeanOfEarlierTruths(items: readonly TruthItem[]): (number | null)[] {
  assertTimeOrder(items);
  return timeOrdered(items, constantModel, 1);
}

/** Causal last value: item k is predicted by the newest truth before it. */
export function lastTruth(items: readonly TruthItem[]): (number | null)[] {
  assertTimeOrder(items);
  return timeOrdered(items, lastTruthModel, 1);
}

/**
 * "This battery's mean 12-hour voltage", ignoring the rest being predicted (study 3.1 "Constant").
 * Causal by default (the mean of earlier V12 truths, minTrain 1); 'loo' gives the leave-one-out form the
 * study's 39 mV is quoted in.
 */
export function constantV12(items: readonly TruthItem[], mode: 'causal' | 'loo' = 'causal'): (number | null)[] {
  if (mode === 'causal') return runningMeanOfEarlierTruths(items);
  return items.map((_, i) => constantModel.fit(items.filter((__, j) => j !== i)));
}

/** A rest seen at horizon h: its voltage there (raw or EMA), and its truth. */
export interface HorizonItem extends TruthItem { vh: number | null }

/**
 * The offset ("drop") baseline at one horizon (study 3.1): V12 is predicted as V_h minus the mean slide
 * (V_h - V12) of the training rests. The fit is the mean slide; the prediction refuses (null) when the
 * item has no V_h. Run it through metrics.loo or metrics.timeOrdered.
 */
export function offsetBaseline(h: number): Model<HorizonItem, number> & { horizonS: number } {
  return {
    horizonS: h,
    fit: (train) => mean(train.map((x) => (x.vh != null && x.truth != null ? x.vh - x.truth : null))),
    predict: (slide, item) => (item.vh != null && Number.isFinite(item.vh) ? item.vh - slide : null),
  };
}
