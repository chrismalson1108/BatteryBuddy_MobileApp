/**
 * The two rest-clock lengths shared by restReadings.ts and ocvEma.ts. In their
 * own module so ocvEma (which restReadings now uses for its log readings) can
 * read them without a circular import. restReadings re-exports both.
 */
import { OCV_TARGET_MINUTES } from './ocvFit';

/** The board's 12-hour rest, in seconds - the CDR's definition of rested. */
export const TRUE_REST_S = OCV_TARGET_MINUTES * 60;
/**
 * A hole in the log longer than this ends what can be said about a rest: the
 * board may have been unplugged, and a battery may have been changed.
 */
export const LOG_GAP_S = 20 * 60;
