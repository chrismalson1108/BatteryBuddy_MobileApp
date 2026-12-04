/**
 * How wide one of the Drive summary's Stats must be before its figure row fits (E46 QA defect 3).
 *
 * At the largest text size the summary read "Distance about mi": three Stats shared one row, and in each the prefix
 * ("about") and the unit ("mi") keep their width while the number shrinks (components.tsx `Stat`), so the number was
 * squeezed to nothing. Each Stat in the row is given this as its flex basis, so the row WRAPS before a number can
 * vanish, and two or three Stats share a row only when every figure fits.
 *
 * The estimate is deliberately generous: it uses the number at full size, not the 0.7 that `adjustsFontSizeToFit`
 * may shrink it to, and wide glyph widths. A Stat wrapping a row early costs a line; a number that disappears is a
 * figure the screen claims to show and does not.
 *
 * Pure: the screen passes PixelRatio.getFontScale(), so no hook is added to the screen.
 */

/** components.tsx: MAX_FONT_SCALE (captions) and MAX_FONT_SCALE_FIGURE (the number). Kept in step by a test. */
export const STAT_CAPTION_SCALE_MAX = 2;
export const STAT_FIGURE_SCALE_MAX = 1.3;
/** theme.ts T.caption.fontSize and Stat's default figure size. */
const CAPTION_PT = 13;
const FIGURE_PT = 22;
/** Average advance per character, as a fraction of the font size (generous for digits and lower case). */
const CAPTION_EM = 0.6;
const FIGURE_EM = 0.66;   // not 0.65: that literal is reserved for the health line (oneConstantPerQuantity)
/** Stat's own floor (components.tsx: minWidth 72). */
export const STAT_MIN_W = 72;

export function statFigureWidth(
  parts: { prefix?: string; value: string; unit?: string },
  fontScale: number,
): number {
  const fs = Number.isFinite(fontScale) && fontScale > 0 ? fontScale : 1;
  const cap = CAPTION_PT * CAPTION_EM * Math.min(fs, STAT_CAPTION_SCALE_MAX);
  const fig = FIGURE_PT * FIGURE_EM * Math.min(fs, STAT_FIGURE_SCALE_MAX);
  const prefix = parts.prefix ? cap * parts.prefix.length + 4 : 0;   // Stat: marginRight 4
  const unit = parts.unit ? cap * parts.unit.length + 3 : 0;         // Stat: marginLeft 3
  return Math.max(STAT_MIN_W, Math.ceil(prefix + fig * parts.value.length + unit));
}
