/**
 * Interleaved log streams, told apart by cadence and continuity (plan B4.6,
 * TEM-11). Pure: rows in, a verdict per row out. lib/dq/detectInterleave.ts
 * turns the verdict into INTERLEAVED annotations.
 *
 * ⚠️ WHAT THE FAULT IS. A board that reboots and restores its clock from a
 * persisted floor writes a SECOND stream of rows over time it has already
 * logged. Sorted by the stored (board) epoch, the two streams interleave: a row
 * every 10 s becomes two rows 2-6 s apart, at two temperatures and two
 * voltages. A rest fit, a coulomb integral or a temperature feature read across
 * them averages two clocks' worth of physics. On 733a it happened in 4 overlap
 * windows before 2026-10-02 04:39Z; on the Millennium Falcon (7402) it ran for
 * 451 minutes on 09-26 (dataset README fault 7).
 *
 * ⚠️ A PORT, NOT A NEW RULE. This is the dataset's tracker
 * (analysis2/dataset/scripts/build.py `clean`, committed as
 * scripts/backtest/build_dataset.py), constant for constant, so the drop set it
 * produces is the one every analysis in this plan was computed on:
 *   1. a row joins the live stream whose last row is one cadence back
 *      (10 s or 60 s, ±3 s), whose temperature is within 1.5 °C, and - when
 *      both rows are quiet - whose voltage is within 30 mV; the cheapest such
 *      stream wins (cost = cadence error + ΔV/5 mV + ΔT/0.1 °C); no candidate
 *      starts a new stream; a stream with no row for 130 s is no longer live;
 *   2. two streams of 3 rows or more that overlap with 3 rows each inside the
 *      overlap: keep the one that CONTINUES PAST THE OVERLAP (its last row
 *      more than 30 s later; the board's later records use its clock), else
 *      the longer; the other stream's rows within the overlap ± 5 s are dropped;
 *   3. up to three passes drop isolated interlopers: a row whose temperature
 *      sits more than 2.0 °C from both neighbours on the same side (the
 *      neighbours agreeing to within half that), or - all three quiet - whose
 *      voltage sits more than 12 mV from both on the same side (neighbours
 *      within 6 mV); both neighbour gaps at most 120 s. A step is never
 *      flagged.
 *   4. (detectInterleave v2, 2026-11-10 - NOT in the dataset's tracker) the
 *      quiet-voltage branch of step 3 never flags a SAME-STREAM STEP: a row
 *      whose temperature is a measurement continuous with both neighbours
 *      (inside their range widened by SPIKE_PASS_SAME_STREAM_TEMP_C, the
 *      neighbours within TRACKER_TEMP_TOL_C of each other) AND whose timing is
 *      the board's own sequence (one cadence, +/- SPIKE_PASS_SAME_STREAM_CADENCE_S,
 *      from either neighbour). See "SAME-STREAM STEPS" below.
 *   5. (detectInterleave v3 - NOT in the dataset's tracker) an overlap whose
 *      rows together are one firmware sequence with edge rows is not two
 *      streams: nothing in it is dropped. See "SAME-STREAM STEPS" below.
 *      v5 (2026-11-20, E44/E45): an edge row at the overlap's end is checked against the row after the overlap,
 *      and a step at a parked load edge is accepted; see "LOAD EDGES" below.
 *   6. (detectInterleave v4 - NOT in the dataset's tracker) an overlap whose two
 *      streams do not alternate inside it - all of one stream's rows, then all
 *      of the other's - with a measured temperature continuous where they
 *      meet, is one stream after a gap: nothing in it is dropped. See "A
 *      HANDOVER" below.
 *
 * ⚠️ THE PLAN TEXT SAYS 1 °C AND 20 mV; THE DATASET'S TRACKER USES 1.5 °C AND
 * 30 mV. The acceptance is the dataset's drop set (227 rows on 733a, 2,062 on
 * 7402), and only the dataset's constants reproduce it: on board time, 1.5 °C /
 * 30 mV gives 229 / 2,068 with every reference row found (2 / 6 extra);
 * 1 °C / 20 mV gives 228 / 2,070 but misses 7 / 1 reference rows and adds
 * 8 / 9 others (measured with this code, undecided rule included; B4.6 build
 * notes). The constants are therefore the dataset's.
 *
 * ⚠️ SAME-STREAM STEPS ARE NOT A SECOND STREAM (rules 4 and 5; OPEN_WORK.md E31).
 * Since firmware 0.34.0 (B5.2, FW-LOG, src/LogTrigger.h) the board writes an
 * extra row at every parked load edge, >= 1.1 s after the row before it, and
 * restarts its cadence from that row (edges rate-limited to one per 10 s); its
 * classifier calls a dip of 0.20 V below the rest level a load
 * (CarState.h keyOnDipVolts) even when the shunt sees none of the current. On
 * Luke's car (1c8f5733cfae, 0.44.3, and on a bench supply) step 3's voltage
 * branch read 38 such rows, 12-110 mV off both neighbours, at the board's 10 s
 * cadence or its cadence restart, temperature within 0.07 C of the neighbours'
 * range, as interlopers (16 INTERLEAVED windows, up to 28 minutes clustered);
 * and step 2 read a flapping load's edge rows as a second stream (11-06 06:47,
 * 12 rows 'undecided', all 12.553 V).
 *
 * Rule 4 (spike pass, voltage branch only): a row is a same-stream step when
 * its temperature is a measurement within SPIKE_PASS_SAME_STREAM_TEMP_C of both
 * neighbours' range AND it is one cadence (+/- SPIKE_PASS_SAME_STREAM_CADENCE_S)
 * from a neighbour. Evidence on the reference sets (733a 25, 7402 64 reference
 * spike rows; __tests__/interleaveSameStream.test.ts): the real interloper with
 * the board's timing nearest in temperature is 1.12 C out (7402 09-27 14:44:36),
 * and the one nearest a cadence within 0.5 C is 2 s off (09-27 14:44:57).
 * WHAT THAT DOES NOT SAY:
 *   - the 1.12 C margin is among interlopers that are ALREADY on the cadence.
 *     A randomly timed interloper passes the timing test by chance about 2 in 9
 *     times at the 10 s cadence (a 2 s window either side of either
 *     neighbour's cadence) and about 8 in 59 at 60 s; the temperature test is
 *     then its only guard;
 *   - a +/-1 s SetTime step between two rows can put a row on the cadence;
 *   - a frozen sensor not yet annotated reads as perfectly continuous: the
 *     caller blanks only temperatures under a STORED TEMP_FROZEN /
 *     TEMP_STUCK_REPORTED / BOOT_BURST, and detectFrozen runs after
 *     detectInterleave in the same pass;
 *   - only isolated 1-2-row interlopers reach the spike pass at all; a stream
 *     of 3 rows or more goes through step 2.
 *
 * Rule 5 (step 2): an overlap is not two streams when every tracked row inside
 * it, together, is ONE firmware sequence - each gap one cadence (+/- 1 s), or
 * a short gap (an edge row) followed at once by one cadence from that row
 * (the restart); every temperature a measurement, consecutive rows within
 * SPIKE_PASS_SAME_STREAM_TEMP_C and TRACKER_QUIET_V_TOL; and edge rows at most
 * ONE_STREAM_MAX_EDGE_SHARE of the rows. That is four legs ANDed: a measured
 * temperature on every row, continuity (temperature and voltage), the cadence,
 * and the edge share. A real second stream is rejected by whichever leg it
 * happens to fail; it is not rejected by all of them. What the production
 * history (every device, to 2026-11-10) shows:
 *   - Rule 5 decides exactly one overlap: cfae 11-06 06:47:43-06:49:20, 13
 *     rows, 3 of them edge rows (share 0.231; 4 of the stored interval's 14,
 *     0.286), 0.07 C and 0 mV between consecutive rows. Nothing else changes
 *     (733a 229 and 7402 2,068 dropped rows, as before).
 *   - A real second stream does NOT reliably double the row rate or sit 2-8 s
 *     off the cadence. 733a 10-01 01:57:23-01:58:34 is a real stream (12.715 V,
 *     44-45 C, against the main stream's 12.76-12.80 V, 47 C) 1 s BEFORE the
 *     main stream: 3 of the overlap's 11 rows are edge rows (share 0.273), every
 *     other gap is on the cadence, so it passes the cadence and share legs.
 *     Only continuity rejects it: 3.06 C and 82 mV between consecutive rows.
 *   - 7402 09-26 00:33:58-00:34:23 is a real stream that is continuous in
 *     temperature and voltage: 0.12 C (the limit is 0.13) and 18 mV (30)
 *     between consecutive rows. Only its 5 s phase rejects it (the cadence
 *     leg: six rows, every gap 5 s).
 *   - The share limit is fitted to that one overlap. 1/3 sits over cfae's
 *     0.231; it is not a measured boundary between one stream and two. 733a
 *     10-22 01:14 (real, every temperature null) is exactly 2 of 6 = 1/3 and
 *     passes the share leg. The real overlaps above 1/3 - 733a 09-29 17:36
 *     (0.492), 7402 09-27 14:48 (0.467), 733a 10-21 01:43 (0.455, every
 *     temperature null), 7402 09-26 01:01-01:26 (0.34-0.38) - all also fail on
 *     temperature, voltage or a null temperature: no real second stream has
 *     been rejected by the share leg alone.
 * RESIDUAL RISK. Each half of the blind spot has occurred separately on real
 * boards - a sparse stream 1 s off the main one (733a 10-01) and a stream
 * continuous in temperature and voltage (7402 09-26) - and rule 5 would accept
 * a stream with both. A second stream that is +/- 1 s off the cadence AND
 * within 0.13 C and 30 mV of its neighbours, with at most 1/3 of the rows
 * edge rows, is read as one stream and nothing in it is dropped. By these rows
 * it cannot be told from a load flapping at the edge rate limit. None has
 * been seen; the two real streams above were each stopped by a single leg, so
 * the legs are separate filters, not a margin. (Tests:
 * __tests__/interleaveSameStream.test.ts, 'rule 5: which leg rejects a real
 * second stream'.)
 *
 * ⚠️ LOAD EDGES (rule 5 v5; OPEN_WORK.md E44/E45). Two v4 INTERLEAVED rows were the E31 pattern again, a parked load
 * flapping at the classifier's 0.5 A with the firmware's edge rows 1 s after a cadence row:
 *   - 1c8f5733cfae 2026-11-17 05:53:04-05:54:37 (5 'overlap' rows): every step a cadence or an edge row restarting
 *     it, except the overlap's LAST row - an edge row whose restarted cadence lies past hi, which v4 never looked at;
 *   - 1c8f5733ce4a 2026-11-14 22:59:41-23:01:02 (8 'undecided'): a load coming on at 23:00:04 (-1.4 A) and the
 *     next rows 19 s and 5 s later (-0.7, -0.6 A), the voltage 87 mV down under the load: off the cadence and over
 *     the 30 mV leg, though every temperature is within 0.06 C.
 * v5 reads the row after hi for the first, and for the second accepts a step at a LOAD EDGE - the current crossing
 * REST.currentThresholdA between two parked rows at that step or the next one - when it is at most
 * ONE_STREAM_LOAD_GAP_MAX_S, skipping the voltage leg on it when a load is on one side. Every other leg stands: a
 * measured temperature on every row, 0.13 C between consecutive rows, the voltage between quiet rows, the edge
 * share. On every board's full history (all 8 boards with rows, to 2026-11-20 16:30Z), whole and in truncated views
 * (6 h with 2 h before, 1 h with 1 h before, 10 min with 4 h before), only those two windows change; the real
 * overlaps (cfae 11-20 14:40:17 and 11-09 16:29:53, a SetTime stepping the clock back while charging) are decided
 * as before. The E40 handover's 25 s gap is longer than ONE_STREAM_LOAD_GAP_MAX_S and stays rule 6's.
 * RESIDUAL RISK (added to rule 5's; E45 review). A second stream that is within 0.13 C of the first row by row,
 * whose steps off the cadence all sit next to a crossing of 0.5 A and are at most 21 s, is read as one stream and
 * nothing in it is dropped. The likely real case is a floor-stamped stream drawing a parked load (>= 0.5 A) written
 * over a quiet right-clock stream (< 0.5 A) at nearly the same temperature: every merged step then crosses the
 * threshold. Its boot row (no temperature) fails the measured-temperature leg ONLY when the overlap includes it,
 * and step 2's overlap starts where both streams have rows - the boot row is outside it whenever it lands 7-8 s
 * after a right-clock row (synthetic: a -1.0 A floor stream 8 s behind a -0.2 A stream, 0.05 C apart, 40 rows:
 * v4 drops 41 rows, v5 none; pinned as a known limitation in interleaveLoadEdge.test.ts). Rule 3 (clockShift)
 * still annotates such a block as CLOCK_SHIFTED when the phone saw the boot; INTERLEAVED does not. Exposure:
 * 1.7-2.9 % of parked steps on the live boards are load-edge steps (E45 review).
 *
 * ⚠️ A HANDOVER IS NOT A SECOND STREAM (rule 6; OPEN_WORK.md E40). Step 1 lets a
 * row join a stream one PARKED cadence (60 s +/- 3 s) after that stream's last
 * row, whatever was logged in between, and tests the 30 mV voltage step only
 * between quiet rows (|I| under REST.currentThresholdA, 0.5 A). At the start of
 * Luke's rest after an engine run (1c8f5733cfae, 2026-11-11, 10 s cadence), one
 * stream with two irregular gaps became two crossing streams:
 *   - 17:51:05Z is 15 s after 17:50:50 (|15 - 10| > 3): a new stream B, which
 *     takes 17:51:15 and 17:51:25;
 *   - 17:51:50 is 25 s after B's last row (off both cadences) but exactly 60 s
 *     after 17:50:50, A's last; at -0.6 A neither row is quiet, so the 143 mV
 *     between them is not tested: it joins A, which takes 17:52:00-17:52:27;
 *   - 17:52:28 is 1 s after A's last row but 63 s after B's: it joins B, which
 *     runs on at 10 s.
 * Step 2 read A and B as an overlap over 17:51:05-17:52:27 (B 3 rows, A 5) and
 * dropped A's 5 rows; rule 5 did not apply (the 25 s gap is off the cadence and
 * the voltage settles 101 mV across it). A phone running v3 wrote it
 * (1c8f5733cfae:INTERLEAVED:1794419510, retracted by hand) and the rest's
 * charge was withheld.
 * Inside that overlap the two streams never alternate: B's 3 rows, then A's 5.
 * Each reaches across the other's rows by one parked-cadence link, not by
 * writing among them. A real second stream is a second clock writing over time
 * already logged, so where both are alive their rows ALTERNATE: in turn, 1-9 s
 * between consecutive rows (733a 09-29 01:04, 7402 09-26 00:33:58, cfae 11-05
 * 21:58, ce6a 10-29 18:49), or a sparse stream's rows each with the other's on
 * both sides (733a 10-01 01:57:23).
 * Rule 6: inside [lo, hi] the tracked rows - every stream's, as rule 5 reads
 * them - form fewer than ALTERNATION_MIN_RUNS (3) runs of one stream in time
 * order, and at the junction both temperatures are measurements within
 * SPIKE_PASS_SAME_STREAM_TEMP_C. Every stream's rows, not the pair's alone:
 * inside a real interleave the tracker can leave two FRAGMENTS of streams whose
 * own rows fall in two blocks while a third stream's rows alternate with them
 * in the same span (a synthetic twin 4 s behind one stream across a gap does
 * this; interleaveHandover.test.ts). Read pair by pair, that would exempt rows
 * of a real second stream; read as the whole span, the third stream's rows
 * make it alternate. The voltage is not tested across the junction: a battery
 * relaxing after a drive moves 100 mV in half a minute (101 mV in 25 s here),
 * and two streams of one battery at rest read the same current, so current
 * does not tell them apart.
 * WHAT A HANDOVER NEEDS, and so what rule 6 can accept. Each stream has at
 * least TRACKER_MIN_OVERLAP_ROWS (3) rows in the overlap, no other stream has
 * one, and one stream's rows there all come first. Those 3 rows span two links
 * of 7 s or more, so the other stream's link across them is longer than a 10 s
 * cadence (+/- 3 s) can be: a parked-cadence link, 57-63 s. The same holds the
 * other way. Two real streams would show this only if each fell silent for a
 * parked cadence while the other wrote 3 rows or more, in turn, within 0.13 C
 * where they meet.
 * What the production history shows (every device, to 2026-11-11, v3 against v4
 * over each whole history and over every truncated view a phone judges): rule 6
 * exempts exactly one overlap, the one above, and nothing else on any board
 * changes. Of the 96 overlaps v3 decides, every other one has 3 runs or more.
 * The one with 3 alternates row by row (cfae 11-09 16:29:51-16:30:03, rows 2 s
 * apart at 15.6 / 16.5 C, E31's 'unclear' window) and stays decided; the next
 * have 5 (733a 10-22 01:13:59) and 6 (733a 10-01, 7402 09-26 00:33:58).
 * RESIDUAL RISK. A real second stream whose rows in the overlap fall in two runs
 * - each silent for 57-63 s while the other writes 3 rows or more, continuous in
 * temperature at the junction - is read as one stream and nothing in it is
 * dropped. None has been seen. (Tests: __tests__/interleaveHandover.test.ts.)
 *
 * ⚠️ NO DECISION ON FEWER THAN 20 ROWS (plan B4.6 refusals). Fewer than
 * TRACKER_MIN_ROWS rows in the input: nothing is judged. An overlap whose two
 * streams hold fewer than TRACKER_MIN_ROWS rows between them: the tracker does
 * not choose which one continues - BOTH streams' rows in the overlap are
 * marked ('undecided'), since by epoch alone neither can be trusted and
 * marking both excludes more, the safe direction.
 *
 * ⚠️ TEMPERATURE IS ONLY A CONTINUITY CUE WHERE IT IS A MEASUREMENT. The caller
 * passes temp_c = null for rows whose temperature is garbage or stuck (a boot
 * burst's 36-69 °C, a frozen sensor). It must NOT null a lone spike: a row
 * several degrees off both neighbours is precisely the evidence of a second
 * stream. (Nulling detectSpike's rows drops 733a's set from 227 to 216 rows.)
 *
 * NOTHING HERE DELETES A ROW. "Dropped" means "belongs to a discarded stream";
 * the caller annotates it, and the row stays in the table, the mirror and the
 * export exactly as the board logged it.
 */
import { CHARGING_VOLTS } from '../device/contract';
import { REST } from './chemistry';
import { MIN_PLAUSIBLE_VOLTS } from './plausibility';

/** The board's two log cadences (driving / parked), seconds. */
export const TRACKER_CADENCES_S: readonly number[] = Object.freeze([10, 60]);
/** A row continues a stream when its step is within this of a cadence. */
export const TRACKER_CADENCE_TOL_S = 3;
/** Temperature continuity between consecutive rows of one stream, °C (dataset tracker). */
export const TRACKER_TEMP_TOL_C = 1.5;
/** Voltage continuity between two consecutive QUIET rows of one stream, V (dataset tracker). */
export const TRACKER_QUIET_V_TOL = 0.030;
/** A stream with no row for longer than this is no longer live. */
export const TRACKER_ACTIVE_S = 130;
/** Streams shorter than this take no part in overlap decisions (the spike pass sees them). */
export const TRACKER_MIN_STREAM_ROWS = 3;
/** Each stream needs this many rows inside an overlap for it to count. */
export const TRACKER_MIN_OVERLAP_ROWS = 3;
/** "Continues past the overlap": its last row is more than this much later than the other's. */
export const TRACKER_CONTINUES_S = 30;
/** The discarded stream's rows are dropped within the overlap widened by this, each side. */
export const TRACKER_DROP_MARGIN_S = 5;
/** No decision on fewer rows than this: the whole input, or the two streams of one overlap. */
export const TRACKER_MIN_ROWS = 20;
/** Spike pass: temperature step from both neighbours, °C. */
export const SPIKE_PASS_TEMP_C = 2.0;
/** Spike pass: quiet-voltage step from both neighbours, V. */
export const SPIKE_PASS_V = 0.012;
/** Spike pass: the two quiet neighbours agree to within this, V. */
export const SPIKE_PASS_NEIGHBOUR_V = 0.006;
/** Spike pass: both neighbours within this many seconds. */
export const SPIKE_PASS_GAP_S = 120;
/** Spike pass: at most this many rounds. */
export const SPIKE_PASS_ROUNDS = 3;
/**
 * Rule 4 (same-stream step): the row's temperature lies within the neighbours' range widened by this, °C.
 * Two LSBs of the board's sensor (0.0625 °C). Luke's 38 same-stream rows: at most 0.07; the nearest real
 * interloper whose timing matches the board's sequence: 1.12 (7402 09-27 14:44:36).
 */
export const SPIKE_PASS_SAME_STREAM_TEMP_C = 0.13;
/**
 * Rule 4: the row is one cadence (TRACKER_CADENCES_S) from a neighbour to within this, s. The firmware's
 * rows land 9-11 s apart at the 10 s cadence; the nearest real interloper within 0.5 C of its neighbours'
 * range sits 2 s from a cadence (7402 09-27 14:44:57, 2 s / 8 s), so every one of them fails this alone.
 */
export const SPIKE_PASS_SAME_STREAM_CADENCE_S = 1;

/**
 * Rule 5: at most this share of an overlap's rows may be edge rows (a short gap, then the cadence restarted).
 * FITTED TO ONE CASE: the one stream with edge rows, cfae 11-06 06:47:43-06:49:20, has 3 edge rows of the overlap's 13
 * (0.231; 4 of the stored interval's 14, 0.286), and 1/3 is a limit above it, not a measured boundary between one
 * stream and two. A real second stream does not reliably double the rows: 733a 10-01 01:57:23-01:58:34 (1 s before
 * the main stream) has 3 of 11 (0.273) and passes this leg; 733a 10-22 01:14 sits at exactly 2 of 6 = 1/3 and passes
 * it. The real overlaps above 1/3 (0.34-0.49) all fail on temperature, voltage or a null temperature too (header).
 */
export const ONE_STREAM_MAX_EDGE_SHARE = 1 / 3;

/**
 * Rule 6: the fewest runs of one stream, the tracked rows inside an overlap taken in time order, that show streams
 * ALTERNATE there - one stream's row, then another's, then the first's again (a row of one stream between two rows of
 * another). Fewer is a handover: all of one stream's rows, then all of the other's. 3 is the definition of
 * alternation, not a fitted number. The production history (every device, to 2026-11-11) has 96 overlaps v3 decides:
 * one with 2 runs (cfae 11-11 17:51:05-17:52:27, the handover rule 6 exists for), one with 3 (cfae 11-09 16:29:53,
 * E31's 'unclear' window, whose first rows alternate 2 s apart at 15.6 / 16.5 C), then 5 (733a 10-22 01:13:59) and 6
 * (733a 10-01 01:57:23, 7402 09-26 00:33:58). Raising it to 4 would accept cfae 11-09.
 */
export const ALTERNATION_MIN_RUNS = 3;

/**
 * Rule 5 v5 (OPEN_WORK.md E44/E45): the longest off-cadence step a load edge explains, s. The firmware writes a row
 * at a parked load edge and defers one that falls inside its rate limit by up to kRestLogIntervalS (10 s,
 * LogTrigger.h), so around a flapping load at the 10 s rest cadence a step is at most one cadence plus that limit,
 * plus the 1 s the edge row waits (21 s). Observed: 1c8f5733ce4a 2026-11-14 23:00:04 -> 23:00:23, 19 s. A longer
 * step is not explained by an edge (the E40 handover's 25 s gap stays unexplained: rule 6 decides it).
 */
export const ONE_STREAM_LOAD_GAP_MAX_S = TRACKER_CADENCES_S[0] + 10 + 1;

/** Rule 5 v5's load-edge constants, as one value for the guard ratchet ('any-change': wider exempts more steps). */
export const TRACKER_LOAD_EDGE = Object.freeze({ ONE_STREAM_LOAD_GAP_MAX_S, PARKED_LOAD_A: REST.currentThresholdA });

/**
 * Rules 4, 5 and 6's constants, as one value for the guard ratchet ('any-change': wider exempts more rows; a higher
 * ALTERNATION_MIN_RUNS exempts overlaps that alternate, a lower one turns rule 6 off).
 */
export const TRACKER_SAME_STREAM = Object.freeze({
  SPIKE_PASS_SAME_STREAM_TEMP_C, SPIKE_PASS_SAME_STREAM_CADENCE_S, ONE_STREAM_MAX_EDGE_SHARE, ALTERNATION_MIN_RUNS,
});

/**
 * The tracker's structural constants (which streams and overlaps count, the
 * cadences, the spike pass's neighbour rule and rounds), as one value for the
 * guard ratchet ('any-change'). The drop set is not monotonic in them either:
 * raising TRACKER_MIN_OVERLAP_ROWS, say, decides fewer overlaps and so writes
 * fewer INTERLEAVED exclusions.
 */
export const TRACKER_STRUCTURE = Object.freeze({
  TRACKER_CADENCES_S, TRACKER_MIN_STREAM_ROWS, TRACKER_MIN_OVERLAP_ROWS,
  SPIKE_PASS_NEIGHBOUR_V, SPIKE_PASS_GAP_S, SPIKE_PASS_ROUNDS,
});

/** The tracker's continuity constants, as one value for the guard ratchet ('any-change'). */
export const TRACKER_TOLERANCES = Object.freeze({
  TRACKER_CADENCE_TOL_S, TRACKER_TEMP_TOL_C, TRACKER_QUIET_V_TOL, TRACKER_ACTIVE_S, TRACKER_CONTINUES_S,
  TRACKER_DROP_MARGIN_S, SPIKE_PASS_TEMP_C, SPIKE_PASS_V,
});

/**
 * One log row as the tracker reads it. epoch_s is the STORED (board) epoch.
 * temp_c is null where the temperature is not a measurement (see header).
 */
export interface TrackRow { epoch_s: number; volts: number | null; amps: number | null; temp_c: number | null }

export type DropReason = 'overlap' | 'undecided' | 'spike';

export interface StreamOverlap {
  /** The overlap, in the rows' epoch. */
  lo: number;
  hi: number;
  /** The two stream ids (indices into TrackResult.streams), the earlier-starting first. */
  pair: [number, number];
  /** The stream that continues; null when undecided. */
  keep: number | null;
  /** The discarded stream; null when undecided (both streams' rows in the overlap are marked). */
  drop: number | null;
  /** Rows in the two streams together. */
  rows: number;
}

export interface TrackResult {
  /** Every stream, as indices into the input, ascending. Rows not tracked (implausible volts) are in none. */
  streams: number[][];
  /** Input index -> stream id, or -1 for a row not tracked. */
  streamOf: number[];
  overlaps: StreamOverlap[];
  /** Input index -> why the row belongs to a discarded stream. Absent = kept. */
  dropped: Map<number, DropReason>;
  /** True when the input had fewer than TRACKER_MIN_ROWS tracked rows and nothing was judged. */
  refused: boolean;
}

const tracked = (r: TrackRow) => r.volts != null && Number.isFinite(r.volts) && r.volts >= MIN_PLAUSIBLE_VOLTS
  && Number.isFinite(r.epoch_s);
const tempOf = (r: TrackRow) => (r.temp_c != null && Number.isFinite(r.temp_c) ? r.temp_c : null);
/** Resting: below charging voltage and under the rest current (REST.currentThresholdA). */
const quiet = (r: TrackRow) => r.volts! < CHARGING_VOLTS && (r.amps == null || Math.abs(r.amps) < REST.currentThresholdA);
/** A parked load: below charging voltage, drawing at least the rest current (the firmware's edge rows sit around these). */
const parkedLoad = (r: TrackRow) => r.volts! < CHARGING_VOLTS && r.amps != null && Math.abs(r.amps) >= REST.currentThresholdA;

/**
 * Rule 4 of the header: is r, between its live neighbours p and n, a step of the board's own stream rather
 * than a row of another one? Its temperature is a measurement continuous with both neighbours, and it is one
 * board cadence from either of them. Exported for the tests; the spike pass's voltage branch is its only caller.
 */
export function sameStreamStep(p: TrackRow, r: TrackRow, n: TrackRow): boolean {
  const tp = tempOf(p);
  const tr = tempOf(r);
  const tn = tempOf(n);
  if (tp == null || tr == null || tn == null) return false;
  if (Math.abs(tp - tn) > TRACKER_TEMP_TOL_C) return false;
  if (tr < Math.min(tp, tn) - SPIKE_PASS_SAME_STREAM_TEMP_C || tr > Math.max(tp, tn) + SPIKE_PASS_SAME_STREAM_TEMP_C) return false;
  const onCadence = (dt: number) => TRACKER_CADENCES_S.some((c) => Math.abs(dt - c) <= SPIKE_PASS_SAME_STREAM_CADENCE_S);
  return onCadence(r.epoch_s - p.epoch_s) || onCadence(n.epoch_s - r.epoch_s);
}

/**
 * Rule 5 of the header: are the tracked rows of [lo, hi] (every stream's) one firmware sequence with edge rows,
 * rather than two streams? `rows` ascending by epoch_s. Exported for the tests; step 2 is its only caller.
 *
 * v5 (OPEN_WORK.md E44/E45), two additions, both read from the rows just outside [lo, hi] as well:
 *   - an edge row at hi is checked against the row AFTER hi (the cadence it restarts runs past the overlap; v4 read
 *     the last row as unexplained, 1c8f5733cfae 2026-11-17 05:53:04-05:54:37);
 *   - a LOAD EDGE explains a step: the current crosses REST.currentThresholdA between two parked rows (below
 *     CHARGING_VOLTS) at that step or at the step next to it. The firmware writes a row at each parked load edge and a
 *     deferred one up to its 10 s rate limit later (LogTrigger.h), so the steps around a flapping load are off the
 *     cadence (1c8f5733ce4a 2026-11-14 23:00:04 -> 23:00:23, 19 s), and the voltage moves by the load (87 mV there):
 *     on such a step the voltage leg is not tested (as the tracker tests it only between quiet rows) and the gap is
 *     accepted. Not counted in the edge share. Rows that are ALL above the threshold have no crossing and get no
 *     exemption (the E40 handover at -0.6 A, and a second stream 4 s behind it, are decided as before).
 */
export function oneStreamOverlap(rows: readonly TrackRow[], lo: number, hi: number): boolean {
  const all = rows.filter(tracked);
  const first = all.findIndex((r) => r.epoch_s >= lo);
  if (first < 0) return false;
  let last = first;
  while (last + 1 < all.length && all[last + 1].epoch_s <= hi) last++;
  const u = all.slice(first, last + 1);
  if (u.length < 2 || u.some((r) => tempOf(r) == null)) return false;
  const tol = SPIKE_PASS_SAME_STREAM_CADENCE_S;
  const onCadence = (dt: number) => TRACKER_CADENCES_S.some((c) => Math.abs(dt - c) <= tol);
  // Step k of all[] is all[k - 1] -> all[k]; a load edge there is a crossing of the rest current between parked rows.
  const crossing = (k: number) => k >= 1 && k < all.length && all[k - 1].volts! < CHARGING_VOLTS
    && all[k].volts! < CHARGING_VOLTS && parkedLoad(all[k - 1]) !== parkedLoad(all[k]);
  const atLoadEdge = (k: number) => crossing(k - 1) || crossing(k) || crossing(k + 1);
  let edges = 0;
  for (let k = first + 1; k <= last; k++) {
    const p = all[k - 1];
    const r = all[k];
    if (Math.abs(tempOf(r)! - tempOf(p)!) > SPIKE_PASS_SAME_STREAM_TEMP_C) return false;
    const load = atLoadEdge(k);
    // The voltage leg is skipped only for a step at a load edge with a load on one side of it (I x R moves it).
    const skipV = load && (parkedLoad(p) || parkedLoad(r));
    if (!skipV && Math.abs(r.volts! - p.volts!) > TRACKER_QUIET_V_TOL) return false;
    const g = r.epoch_s - p.epoch_s;
    if (onCadence(g)) continue;
    // An edge row: at least a second after the row before it, and the next row (past hi too) one cadence after IT.
    const n = all[k + 1];
    if (g >= 1 && n != null && TRACKER_CADENCES_S.some((c) => g < c - tol && Math.abs(n.epoch_s - r.epoch_s - c) <= tol)) {
      edges++;
      continue;
    }
    if (g >= 1 && g <= ONE_STREAM_LOAD_GAP_MAX_S && load) continue;
    return false;
  }
  return edges <= ONE_STREAM_MAX_EDGE_SHARE * u.length;
}

/**
 * Rule 6 of the header: is the overlap [lo, hi] a HANDOVER - one stream after a gap - rather than two streams? Inside
 * [lo, hi] the tracked rows - every stream's, as rule 5 reads them; `streamOf` is trackStreams' - form fewer than
 * ALTERNATION_MIN_RUNS runs of one stream in time order (nothing alternates: the stream whose rows come first has none
 * after the other's begin, and no third stream has a row there), and at every junction between runs both rows'
 * temperatures are measurements within SPIKE_PASS_SAME_STREAM_TEMP_C of each other. `rows` ascending by epoch_s.
 * Exported for the tests; step 2 is its only caller.
 */
export function handoverOverlap(rows: readonly TrackRow[], streamOf: readonly number[], lo: number, hi: number): boolean {
  let runs = 0;
  let prev = -1;
  for (let i = 0; i < rows.length; i++) {
    if (streamOf[i] < 0 || rows[i].epoch_s < lo || rows[i].epoch_s > hi) continue;
    if (prev >= 0 && streamOf[i] === streamOf[prev]) { prev = i; continue; }
    if (prev >= 0) {
      const tp = tempOf(rows[prev]);
      const tn = tempOf(rows[i]);
      if (tp == null || tn == null || Math.abs(tn - tp) > SPIKE_PASS_SAME_STREAM_TEMP_C) return false;
    }
    runs++;
    prev = i;
  }
  return runs >= 2 && runs < ALTERNATION_MIN_RUNS;
}

/**
 * Assign every plausible row (volts >= MIN_PLAUSIBLE_VOLTS) to a stream, step 1
 * of the header. `rows` must be ascending by epoch_s (ties keep input order).
 */
export function trackStreams(rows: readonly TrackRow[]): { streams: number[][]; streamOf: number[] } {
  const streamOf = new Array<number>(rows.length).fill(-1);
  const streams: number[][] = [];
  let active: number[] = [];
  for (let i = 0; i < rows.length; i++) {
    const r = rows[i];
    if (!tracked(r)) continue;
    active = active.filter((s) => r.epoch_s - rows[streams[s][streams[s].length - 1]].epoch_s <= TRACKER_ACTIVE_S);
    let best = -1;
    let bestCost = Infinity;
    for (const s of active) {
      const l = rows[streams[s][streams[s].length - 1]];
      const dt = r.epoch_s - l.epoch_s;
      if (dt <= 0) continue;
      const c = Math.min(...TRACKER_CADENCES_S.map((k) => Math.abs(dt - k)));
      if (c > TRACKER_CADENCE_TOL_S) continue;
      const tl = tempOf(l);
      const tr = tempOf(r);
      if (tl != null && tr != null && Math.abs(tr - tl) > TRACKER_TEMP_TOL_C) continue;
      const dv = Math.abs(r.volts! - l.volts!);
      if (quiet(l) && quiet(r) && dv > TRACKER_QUIET_V_TOL) continue;
      const cost = c + dv / 0.005 + (tl != null && tr != null ? Math.abs(tr - tl) / 0.1 : 0);
      if (cost < bestCost) { best = s; bestCost = cost; }
    }
    if (best < 0) {
      best = streams.length;
      streams.push([]);
      active.push(best);
    }
    streams[best].push(i);
    streamOf[i] = best;
  }
  return { streams, streamOf };
}

/**
 * The whole tracker (steps 1-3 of the header): which rows belong to a
 * discarded stream, and why. `rows` ascending by epoch_s.
 */
export function trackInterleave(rows: readonly TrackRow[]): TrackResult {
  const { streams, streamOf } = trackStreams(rows);
  const dropped = new Map<number, DropReason>();
  const overlaps: StreamOverlap[] = [];
  const nTracked = streamOf.filter((s) => s >= 0).length;
  if (nTracked < TRACKER_MIN_ROWS) return { streams, streamOf, overlaps, dropped, refused: true };

  // Step 2: overlaps between streams of TRACKER_MIN_STREAM_ROWS or more.
  const t = (i: number) => rows[i].epoch_s;
  const big = streams.map((s, id) => ({ id, s })).filter((x) => x.s.length >= TRACKER_MIN_STREAM_ROWS)
    .sort((a, b) => t(a.s[0]) - t(b.s[0]) || a.id - b.id);
  for (let i = 0; i < big.length; i++) {
    const A = big[i];
    const a0 = t(A.s[0]);
    const a1 = t(A.s[A.s.length - 1]);
    for (let j = i + 1; j < big.length; j++) {
      const B = big[j];
      const b0 = t(B.s[0]);
      const b1 = t(B.s[B.s.length - 1]);
      if (b0 > a1) break;
      const lo = Math.max(a0, b0);
      const hi = Math.min(a1, b1);
      const na = A.s.filter((k) => t(k) >= lo && t(k) <= hi).length;
      const nb = B.s.filter((k) => t(k) >= lo && t(k) <= hi).length;
      if (na < TRACKER_MIN_OVERLAP_ROWS || nb < TRACKER_MIN_OVERLAP_ROWS) continue;
      // Rule 5: one stream that edge rows split in two is not an overlap.
      if (oneStreamOverlap(rows, lo, hi)) continue;
      // Rule 6: two streams that do not alternate inside the overlap are one stream after a gap.
      if (handoverOverlap(rows, streamOf, lo, hi)) continue;
      const n = A.s.length + B.s.length;
      let keep: number | null;
      let drop: number | null;
      if (n < TRACKER_MIN_ROWS) { keep = null; drop = null; }
      else if (Math.abs(a1 - b1) > TRACKER_CONTINUES_S) [keep, drop] = a1 > b1 ? [A.id, B.id] : [B.id, A.id];
      else [keep, drop] = A.s.length >= B.s.length ? [A.id, B.id] : [B.id, A.id];
      overlaps.push({ lo, hi, pair: [A.id, B.id], keep, drop, rows: n });
    }
  }
  for (const ov of overlaps) {
    const lo = ov.lo - TRACKER_DROP_MARGIN_S;
    const hi = ov.hi + TRACKER_DROP_MARGIN_S;
    const ids = ov.drop == null ? ov.pair : [ov.drop];
    for (const id of ids) {
      for (const k of streams[id]) {
        if (t(k) >= lo && t(k) <= hi && !dropped.has(k)) dropped.set(k, ov.drop == null ? 'undecided' : 'overlap');
      }
    }
  }

  // Step 3: isolated interlopers among the rows still kept.
  for (let round = 0; round < SPIKE_PASS_ROUNDS; round++) {
    const live: number[] = [];
    for (let i = 0; i < rows.length; i++) if (streamOf[i] >= 0 && !dropped.has(i)) live.push(i);
    const hit: number[] = [];
    for (let k = 1; k < live.length - 1; k++) {
      const p = rows[live[k - 1]];
      const r = rows[live[k]];
      const n = rows[live[k + 1]];
      if (r.epoch_s - p.epoch_s > SPIKE_PASS_GAP_S || n.epoch_s - r.epoch_s > SPIKE_PASS_GAP_S) continue;
      let spike = false;
      const tp = tempOf(p);
      const tr = tempOf(r);
      const tn = tempOf(n);
      if (tp != null && tr != null && tn != null) {
        const d1 = tr - tp;
        const d2 = tr - tn;
        if (Math.abs(d1) > SPIKE_PASS_TEMP_C && Math.abs(d2) > SPIKE_PASS_TEMP_C && (d1 > 0) === (d2 > 0)
          && Math.abs(tp - tn) < Math.max(Math.abs(d1), Math.abs(d2)) / 2) spike = true;
      }
      if (!spike && quiet(p) && quiet(r) && quiet(n)) {
        const d1 = r.volts! - p.volts!;
        const d2 = r.volts! - n.volts!;
        if (Math.abs(d1) > SPIKE_PASS_V && Math.abs(d2) > SPIKE_PASS_V && (d1 > 0) === (d2 > 0)
          && Math.abs(p.volts! - n.volts!) < SPIKE_PASS_NEIGHBOUR_V && !sameStreamStep(p, r, n)) spike = true;
      }
      if (spike) hit.push(live[k]);
    }
    if (!hit.length) break;
    for (const i of hit) dropped.set(i, 'spike');
  }
  return { streams, streamOf, overlaps, dropped, refused: false };
}
