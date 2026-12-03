/**
 * The clock as STATE (E46 spec B.3a).
 *
 * ⚠️ THE REACT COMPILER CACHES A VALUE DERIVED FROM Date.now() ON ITS REACTIVE INPUTS ONLY. It is on in production
 * (app.json experiments.reactCompiler, panicThreshold NONE), and Jest never runs it: the compiled AlertsScreen caches
 * alertsEmptyBody(alertsCheckedAt, Date.now()) on [alertsCheckedAt, showAll], so "Last checked 5 min ago" never moves on
 * a device while every test passes. A time kept in state is a reactive input, so whatever is computed from it is
 * computed again when it moves.
 *
 * Rule (spec C.0): only a screen's default export calls useNowS(), once, and passes `nowS` down as a prop. Nothing below
 * a screen reads the clock.
 */
import { useCallback, useEffect, useState } from 'react';

import { useOnResume } from '../lib/clock';

const nowSeconds = () => Math.floor(Date.now() / 1000);

/** Epoch seconds kept in STATE: refreshed on useOnResume (src/lib/clock.ts) and every tickMs (default one minute). */
export function useNowS(tickMs: number = 60_000): number {
  const [nowS, setNowS] = useState(nowSeconds);
  // An unchanged second is an unchanged state, so a resume within the same second renders nothing again.
  const refresh = useCallback(() => setNowS(nowSeconds()), []);
  useOnResume(refresh);
  useEffect(() => {
    if (!(tickMs > 0) || !Number.isFinite(tickMs)) return undefined;
    const id = setInterval(refresh, tickMs);
    return () => clearInterval(id);
  }, [tickMs, refresh]);
  return nowS;
}
