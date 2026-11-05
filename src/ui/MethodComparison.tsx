/**
 * The same quantity by several methods, side by side.
 *
 * ⚠️ THE HEADLINE IS THE TEAM'S METHOD AND THE OTHERS ARE SUBORDINATE TO IT
 * VISUALLY. Three equal-weight numbers read as "the app cannot decide"; one
 * figure with its workings underneath reads as a measurement with evidence.
 * The comparison exists to validate the algorithm, not to hedge about it.
 */
import React, { useState } from 'react';
import { plainFigure } from '../domain/vehicleView';
import { View, Text, Pressable } from 'react-native';

import type { MethodResult } from '../domain/methods';
import { cdrRefusalText, type CdrWorkings } from '../domain/ocvFit';
import { displayRange, displayText, TIER_LABEL, tierText } from '../domain/qualifier';
import { Body, Caption, Card, Divider, Row } from './components';
import { radius, space, type as T, useTheme } from './theme';

/**
 * Is this row's figure withheld by its own qualifier (B4.1, the B3.2 hand-off)?
 * Then the row shows '—' and the qualifier's reason, whatever `value` holds:
 * a number its own qualifier refuses is never printed (the board's coulomb
 * row used to print its count while its band was withheld). A refused CDR or
 * projection formula keeps its "not accepted" display (value is null there).
 */
export function qualifiedWithheld(m: MethodResult): boolean {
  const q = m.qualified;
  return !!q && (q.tier === 'withheld' || q.value == null) && refusedFormula(m) == null && shownForComparison(m) == null;
}

/**
 * B5.4 review round 2 (D14): the reason a rejected method's number is shown untiered, "not used", or null. Only
 * for a row that sets `comparisonOnly`, has a value, and whose own qualifier is withheld: a tiered row never takes
 * this path, and a row withheld for a refused input never sets it.
 */
export function shownForComparison(m: MethodResult): string | null {
  const q = m.qualified;
  return m.comparisonOnly && m.value != null && Number.isFinite(m.value) && (!q || q.tier === 'withheld' || q.value == null)
    ? m.comparisonOnly : null;
}

/** The line under a shown-for-comparison row: "Shown for comparison, not used: <reason>." */
export function comparisonOnlyText(m: MethodResult): string | null {
  const r = shownForComparison(m);
  if (r == null) return null;
  return `Shown for comparison, not used: ${r.replace(/^rejected by this battery's data \(D14\), shown for comparison and not used: /, 'rejected by this battery\'s data (D14); ')}.`;
}

/**
 * The reason a qualified row is withheld, for the line under it.
 *
 * ⚠️ B5.4: NEVER "Not shown: no value." qualify()'s generic reason for a missing number says nothing; the row's
 * own caveat says which input is missing, so it is the reason given then.
 */
export function withheldText(m: MethodResult): string | null {
  return qualifiedWithheld(m) ? `Not shown: ${withheldReason(m)}.` : null;
}

/** The row's withheld reason in words: the qualifier's own, unless it is the generic 'no value' (or empty). */
export function withheldReason(m: MethodResult): string {
  const r = (m.qualified?.reason ?? '').trim();
  if (r && r !== 'no value') return r;
  const c = (m.caveat ?? '').trim().replace(/\.$/, '');
  if (!c) return 'no qualified figure';
  // Lower-case the first letter of a sentence, never of an acronym ("CDR ...", "BCI ...").
  return /^[A-Z][a-z]/.test(c) ? `${c.charAt(0).toLowerCase()}${c.slice(1)}` : c;
}

/** The tier word of a row's qualified figure, or null (no qualifier, or withheld). */
export function tierWordOf(m: MethodResult): string | null {
  const q = m.qualified;
  // A shown-for-comparison row has no tier at all, not "Withheld" beside a number (B5.4 review round 2).
  if (!q || qualifiedWithheld(m) || m.value == null || q.tier === 'withheld' || q.value == null) return null;
  return TIER_LABEL[q.tier];
}

/** A row's label with its tier word when it has a qualified figure: every row, not only the primary (B4.1 review). */
export function labelWithTier(m: MethodResult): string {
  const w = tierWordOf(m);
  return w ? `${m.label} · ${w}` : m.label;
}

export function fmt(m: MethodResult): string {
  if (m.value == null || qualifiedWithheld(m)) return '—';
  // A shown-for-comparison figure has no qualifier grid: whole percent, two-decimal milliohms, never more.
  if (shownForComparison(m) != null && m.unit === '%') return `${Math.round(m.value)}%`;
  // ⚠️ A QUALIFIED PERCENTAGE IS SHOWN ON ITS QUALIFIER'S GRID (B4.1 review): "≈65%" for a Rough figure,
  // never "64.6%", which claims a precision the range does not carry.
  const q = m.qualified;
  // Only when the qualifier is OF this value (within half a point); otherwise the row's own value stands.
  if (q && m.unit === '%' && (q.quantity === 'health_pct' || q.quantity === 'charge_pct') && q.value != null
    && Math.abs(q.value - m.value) <= 0.5) return displayText(q);
  if (m.unit === 'days') {
    return m.value >= 365 ? `${(m.value / 365).toFixed(1)} yr` : `${Math.round(m.value)} d`;
  }
  // Milliohms carry two decimals: a crank R0 is around 5 mOhm and the whole
  // point of showing two temperature curves side by side is the gap between
  // them, which one decimal would round away.
  if (m.unit === 'mohm') return `${m.value.toFixed(2)} mΩ`;
  // ⚠️ THREE DECIMALS. These methods differ by tens of millivolts and the
  // flooded OCV curve runs about 8 mV per 1 % SoC, so rounding to two would
  // collapse a 3-point disagreement in state of charge into a shared number.
  if (m.unit === 'volts') return `${m.value.toFixed(3)} V`;
  return `${m.value.toFixed(1)}%`;
}

/**
 * A refused row's formula result, or null: the CDR's own formulaVolts, or a
 * row's shownNotUsed (the 6-hour projection, refusals 7-8 only, C19).
 *
 * ⚠️ DISPLAY ONLY. Chris, 2026-10-07: a refused CDR row must still show the
 * voltage the formula calculated, "not blank". It is printed in the watch
 * colour with "not accepted" beside it and the reason underneath; `m.value`
 * stays null, so nothing that reads a method's value - SoC, scoring, the
 * export's prediction column - ever sees it.
 */
export function refusedFormula(m: MethodResult): number | null {
  return m.value == null ? (m.cdr?.refusal != null ? m.cdr.formulaVolts : m.shownNotUsed?.volts ?? null) : null;
}

/** The line under a refused row with a formula value: the CDR's reason, or "(formula X.XXX V - not accepted: <reason>)". */
export function refusedFormulaText(m: MethodResult): string | null {
  const f = refusedFormula(m);
  if (f == null) return null;
  if (m.cdr?.refusal != null) return `Not accepted: ${cdrRefusalText(m.cdr.refusal, m.id === 'cdr-aitken-raw', m.cdr.windows)}.`;
  return `(formula ${f.toFixed(3)} V - not accepted: ${m.shownNotUsed!.reason})`;
}

function a11yValue(m: MethodResult, plain = false): string {
  const f = refusedFormula(m);
  if (f != null) return `formula gives ${f.toFixed(3)} volts, not accepted`;
  const v = plain ? plainFigure(fmt(m)) : fmt(m);
  return shownForComparison(m) != null ? `${v}, shown for comparison, not used` : v;
}

/** The qualified figure's line in a row's sheet: the tier and range, or why there is none. */
function qualifiedLine(m: MethodResult, plain = false): string | null {
  const q = m.qualified;
  if (!q) return null;
  if (q.tier === 'withheld' || q.value == null) return `No qualified figure: ${withheldReason(m)}.`;
  // No health range on screen (E21).
  const r = q.quantity === 'health_pct' ? null : displayRange(q);
  const v = plain ? plainFigure(displayText(q)) : displayText(q);
  return `${v}${r ? `, ${r}` : ''} · ${q.tier[0].toUpperCase()}${q.tier.slice(1)}. ${tierText(q)}`;
}

export function MethodComparison({
  title, methods, hint, plain = false,
}: {
  title: string; methods: MethodResult[]; hint?: string;
  /** Print figures without the approximate sign (plainFigure): the vehicle screen, whose rows say their tier beside them. */
  plain?: boolean;
}) {
  const t = useTheme();
  const shown = (m: MethodResult) => (plain ? plainFigure(fmt(m)) : fmt(m));
  const [openId, setOpenId] = useState<string | null>(null);
  const primary = methods.find((m) => m.primary) ?? methods[0];
  const others = methods.filter((m) => m !== primary);
  const primaryFormula = refusedFormula(primary);

  return (
    <Card>
      <Row style={{ justifyContent: 'space-between', alignItems: 'baseline' }}>
        <Caption>{title}</Caption>
        {primaryFormula != null ? (
          <View style={{ alignItems: 'flex-end' }} accessibilityLabel={a11yValue(primary, plain)}>
            <Text style={[T.title, { color: t.watch }]}>{`${primaryFormula.toFixed(3)} V`}</Text>
            <NotAccepted />
          </View>
        ) : (
          <Text style={[T.title, { color: primary.value == null ? t.textDim : t.text }]}>
            {shown(primary)}
          </Text>
        )}
      </Row>
      <Caption style={{ marginTop: 2 }}>{labelWithTier(primary)}</Caption>
      {/* ⚠️ WHY IT IS BLANK, NOT JUST THAT IT IS. A dash with no explanation on
          a health screen reads as a broken app; the caveat says which input is
          missing, which is usually something the user can supply. */}
      {primary.value == null && !primary.cdr ? (
        <Caption style={{ marginTop: space.xs, color: t.watch }}>{primary.caveat}</Caption>
      ) : null}
      {primary.value != null && withheldText(primary) ? (
        <Caption style={{ marginTop: space.xs, color: t.watch }}>{withheldText(primary)}</Caption>
      ) : null}
      {primary.cdr ? <CdrWindows w={primary.cdr} at25={primary.id.endsWith('25c')} /> : null}

      {others.length ? (
        <>
          <Divider />
          <Caption style={{ marginBottom: space.xs }}>Compared with</Caption>
          {others.map((m) => {
            const open = openId === m.id;
            const formula = refusedFormula(m);
            return (
              <Pressable
                key={m.id}
                onPress={() => setOpenId(open ? null : m.id)}
                accessibilityRole="button"
                accessibilityLabel={`${m.label}, ${a11yValue(m, plain)}. Tap for how it is calculated.`}
                style={{ paddingVertical: 8 }}
              >
                {/* ⚠️ THE LABEL SHRINKS, THE NUMBER NEVER DOES. flexShrink
                    defaults to 0 in React Native, so without this a long label
                    is laid out at its intrinsic width and pushes the value off
                    the right edge. MEASURED on an iPhone 16e: the card's inner
                    width is 326pt (390 − 2x16 screen − 2x16 card) and
                    "Resistance vs rating, CDR temperature curve" alone is
                    306.9pt at 15pt — this is Luke's "text runs off page with
                    16e for resistance section". With flexShrink the label
                    re-measures to 259.7pt, wraps to two lines, and the value
                    sits flush at the edge.
                    alignItems flex-start so a wrapped label top-aligns with its
                    number instead of centring against it. */}
                <Row style={{ justifyContent: 'space-between', alignItems: 'flex-start' }}>
                  <Body dim style={{ flexShrink: 1 }}>{labelWithTier(m)}</Body>
                  {formula != null ? (
                    <View style={{ alignItems: 'flex-end', flexShrink: 0 }}>
                      <Body style={{ color: t.watch, fontWeight: '600' }}>{`${formula.toFixed(3)} V`}</Body>
                      <NotAccepted />
                    </View>
                  ) : shownForComparison(m) != null ? (
                    <View style={{ alignItems: 'flex-end', flexShrink: 0 }}>
                      <Body style={{ color: t.watch, fontWeight: '600' }}>{shown(m)}</Body>
                      <Caption style={{ color: t.watch, fontWeight: '600' }}>not used</Caption>
                    </View>
                  ) : (
                    <Body style={{ color: m.value == null ? t.textDim : t.text, fontWeight: '600', flexShrink: 0 }}>
                      {shown(m)}
                    </Body>
                  )}
                </Row>
                {/* A refused CDR row says why on the row itself, not only when
                    tapped: a number marked "not accepted" with no reason is
                    half an answer. */}
                {formula != null && !open ? (
                  <Caption style={{ marginTop: 2, color: t.watch }}>
                    {refusedFormulaText(m)}
                  </Caption>
                ) : null}
                {withheldText(m) ? (
                  <Caption style={{ marginTop: 2, color: t.watch }}>{withheldText(m)}</Caption>
                ) : null}
                {/* B5.4 review round 2 (D14): a rejected method's untiered number says on the row that it is not used. */}
                {comparisonOnlyText(m) ? (
                  <Caption style={{ marginTop: 2, color: t.watch }}>{comparisonOnlyText(m)}</Caption>
                ) : null}
                {open ? (
                  <View style={{
                    marginTop: 6, padding: 10, borderRadius: radius.md, backgroundColor: t.surfaceAlt,
                  }}>
                    <Caption>{m.basis}</Caption>
                    <Caption style={{ marginTop: 4, color: t.watch }}>{m.caveat}</Caption>
                    {formula != null && !m.cdr ? (
                      <Caption style={{ marginTop: 4, color: t.watch }}>{refusedFormulaText(m)}</Caption>
                    ) : null}
                    {qualifiedLine(m, plain) ? <Caption style={{ marginTop: 4 }}>{qualifiedLine(m, plain)}</Caption> : null}
                    {m.cdr ? <CdrWindows w={m.cdr} at25={m.id.endsWith('25c')} inset /> : null}
                  </View>
                ) : null}
              </Pressable>
            );
          })}
        </>
      ) : null}
      {hint ? <Caption style={{ marginTop: space.sm }}>{hint}</Caption> : null}
    </Card>
  );
}

function NotAccepted() {
  const t = useTheme();
  return <Caption style={{ color: t.watch, fontWeight: '600' }}>not accepted</Caption>;
}

/**
 * What the CDR method actually computed: its three window averages, and the
 * rule that refused them if one did.
 *
 * ⚠️ INPUTS, NOT A PREDICTION. Chris, 2026-10-07: on a rest the CDR refuses
 * (Luke's 10-06 rest, two current draws in it) the row was a bare dash and
 * the method could not be compared at all. The averages are shown so it can
 * be - but a refused row is headed as diagnostic inputs and says why, and
 * the windows are dimmed rather than in the bold the methods' answers use.
 *
 * Then, the same day: "the predicted OCV voltage must be shown, not blank".
 * Where the formula produced a number it is in the headline, in the watch
 * colour and marked "not accepted"; this panel shows the formula with that
 * number and the rule that refused it. Only a missing window or a vanishing
 * second difference leaves no number, and then the panel says which.
 */
export function CdrWindows({ w, at25, inset }: { w: CdrWorkings; at25: boolean; inset?: boolean }) {
  const t = useTheme();
  const [v0, v1, v2] = w.windows.map((x) => x.volts);
  const d1 = v0 != null && v1 != null ? (v1 - v0) * 1000 : null;
  const d2 = v1 != null && v2 != null ? (v2 - v1) * 1000 : null;
  const refused = w.refusal != null;
  return (
    <View
      accessibilityLabel={refused ? 'CDR window averages, diagnostic inputs, not a prediction' : 'CDR window averages'}
      style={inset
        ? { marginTop: space.sm }
        : { marginTop: space.sm, padding: 10, borderRadius: radius.md, backgroundColor: t.surfaceAlt }}
    >
      <Caption style={{ color: t.text, fontWeight: '600' }}>
        {refused ? 'What it calculated - diagnostic inputs, not a prediction' : 'The window averages it used'}
      </Caption>
      <Caption style={{ marginBottom: 2 }}>
        {`${at25 ? 'Averaged at 25 °C' : 'Averaged on the raw terminal voltage'}, minutes since the start of this quiet stretch`}
      </Caption>
      {w.windows.map((x, i) => (
        <Row key={i} style={{ justifyContent: 'space-between', marginTop: 2 }}>
          <Body dim style={{ flexShrink: 1 }}>{`V${i} · ${x.fromMin}–${x.toMin} min${x.n ? ` · ${x.n} readings` : ''}`}</Body>
          <Body dim style={{ flexShrink: 0, fontVariant: ['tabular-nums'] }}>
            {x.volts != null ? `${x.volts.toFixed(4)} V` : 'no readings'}
          </Body>
        </Row>
      ))}
      {d1 != null && d2 != null ? (
        <Caption style={{ marginTop: space.xs }}>
          {`Steps ${fmtMv(d1)}, then ${fmtMv(d2)}`}
          {Math.abs(d1) > 1e-9 ? ` · the second is ${(Math.abs(d2) / Math.abs(d1)).toFixed(2)} of the first` : ''}
        </Caption>
      ) : null}
      {refused && w.formulaVolts != null ? (
        <>
          <Caption style={{ marginTop: space.xs }}>
            {`(V0·V2 − V1²) / (V0 − 2·V1 + V2) = ${w.formulaVolts.toFixed(3)} V, not accepted`}
          </Caption>
          <Caption style={{ marginTop: 2, color: t.watch }}>
            {`Refused because ${cdrRefusalText(w.refusal!, !at25, w.windows)}. The number is what the formula gives on these windows, not a prediction the app stands behind.`}
          </Caption>
        </>
      ) : refused ? (
        <Caption style={{ marginTop: space.xs, color: t.watch }}>
          {`No number: ${cdrRefusalText(w.refusal!, !at25, w.windows)}. These averages are what it had to work with, not a fourth estimate.`}
        </Caption>
      ) : (
        <Caption style={{ marginTop: space.xs }}>
          {`(V0·V2 − V1²) / (V0 − 2·V1 + V2) = ${w.volts!.toFixed(3)} V`}
        </Caption>
      )}
    </View>
  );
}

function fmtMv(mv: number): string {
  return `${mv > 0 ? '+' : ''}${mv.toFixed(1)} mV`;
}
