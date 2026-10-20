/**
 * The same quantity, computed several ways, so the team's algorithm can be
 * judged against the obvious alternatives instead of asserted over them.
 *
 * ⚠️ EVERY METHOD CARRIES ITS OWN "WHY" AND ITS OWN CAVEAT. A screen showing
 * three numbers labelled SOH 82% / 91% / 74% with no explanation is worse than
 * showing one, because it looks like disagreement rather than like three
 * different questions being answered. Each entry says what it measures and
 * where it is weak.
 *
 * ⚠️ AND A METHOD THAT CANNOT BE COMPUTED RETURNS null RATHER THAN A GUESS.
 * Missing inputs are the normal case here - no rating entered yet, no rested
 * OCV recorded, one crank rather than the several a trend needs - and a
 * comparison screen that fills the gaps with plausible numbers is the one place
 * a fabricated value would be taken most seriously.
 */

export * from './methodsCore';
export * from './methodsSoc';
export * from './methodsSoh';
export * from './methodsRest';
