/**
 * ⚠️ THE ONE PARASITIC THRESHOLD TABLE, in a module that imports nothing.
 *
 * parasitic.ts re-exports these and is where callers import them from (the
 * guard ratchet pins them there). They live here, in a leaf, because
 * parasitic.ts now imports bands.ts for the offset band (B3.4), bands.ts
 * imports chemistry.ts, provenance.ts and sohEstimation.ts, and chemistry.ts
 * derives its milliamp table from these numbers AT MODULE LOAD. With
 * chemistry.ts importing parasitic.ts, loading any module of that cycle first
 * handed another a half-loaded module (PARASITIC as NaN, or bands.ts crashing
 * on an undefined SOH_BOX). chemistry.ts imports this leaf instead, so there
 * is no cycle; __tests__/parasitic.test.ts loads the modules in several
 * orders to prove it.
 *
 * The alert (alerts.ts), the parked-draw verdict (parasitic.ts parkedDraw) and
 * chemistry.ts PARASITIC all read these. They used to be two tables that agreed
 * on two numbers and not the third, so the alert could accuse a car the card
 * called normal.
 */

/** Below this a draw is unremarkable on a modern car (the ~50 mA industry budget). */
export const PARASITIC_NORMAL_A = 0.050;
/**
 * The common workshop line: above this a key-off draw is worth investigating.
 * The alert's point rule raises WARN here (D52 keeps it as an OR), and the
 * parked-draw band's 'high' needs its lower edge to clear it (C14).
 */
export const PARASITIC_CONCERN_A = 0.085;
/** Above this a parked car is drawing more than it should: band 'high', alert CRITICAL. */
export const PARASITIC_ELEVATED_A = 0.150;
