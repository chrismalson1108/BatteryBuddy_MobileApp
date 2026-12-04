/**
 * The vehicle screen's status hero (E46 spec A.7 "Where it shows", A.8.2 "Status hero"): the status line, an open
 * info alert's Note, the connection row, the two gauges with their words, and "How sure is this?".
 *
 * ⚠️ THE CARD STAYS `surface` IN EVERY TONE. Only the status strip is tinted (StatusLine tinted, bad and watch): a whole
 * tinted hero failed contrast for every caption in it, and the gauge track is invisible on a tint.
 *
 * ⚠️ ONE ELEMENT TREE AT EVERY WIDTH. At L.heroRow the status block and the dials sit in one row; below it they stack.
 * Only styles and the outer testID change (`vehicle-hero-row` while it is a row), so an open "How sure is this?"
 * survives a resize across the breakpoint. The one thing that moves is the stateless toggle: at L.heroRow it is the
 * last line of the status column (the A.8.2 expanded wireframe, and A.3.2's 340-pt hero budget), below it the line
 * under the dials. Its open state is the screen's, and the details keep their slot, so nothing is lost on a resize.
 *
 * Takes everything as props and reads no store and no clock: the screen derives the figures, as before.
 */
import React from 'react';
import { Pressable, Text, View } from 'react-native';

import type { BatteryStatus } from '../../domain/batteryStatus';
import { ArcGauge, Caption, Card, DetailsToggle, MAX_FONT_SCALE, StatusLine } from '../components';
import { Glyph } from '../icons';
import type { Layout } from '../layout';
import { space, type as T, type Theme } from '../theme';

export interface ChargeDial {
  value01: number | null; band?: [number, number]; color: string; label: string;
  /** chargeWords (gauge-charge-words), then the age hint (E40's range when wide). */
  words: string | null; hint: string | null; a11y: string;
}
export interface HealthDial {
  value01: number | null; color: string; label: string;
  /** The one plain line under the dial, only in its conditions (A.8.2). */
  plain: string | null;
  /** gauge-health-why: the Glance form of noHealthFigureLine. */
  why: string | null;
  /** gauge-health-words: healthDialWords, in the pill's own interval colour. */
  words: string | null; wordsColor: string; a11y: string;
}

export function VehicleHero({
  L, t, status, updatedText, note, onNote, flag, connection, charge, health, detailsOpen, onToggleDetails, details,
}: {
  L: Layout; t: Theme;
  status: BatteryStatus;
  updatedText: string | null;
  /** "Note: {headline}" for the newest open info alert; it never changes the tone. */
  note: string | null;
  onNote: () => void;
  /** A calm inline line under the status (the sharp resistance rise, RinRiseLine), or null. */
  flag?: React.ReactNode;
  /** The connection row and what renders under it (sync progress, the stale-sync line, the cache line). */
  connection: React.ReactNode;
  charge: ChargeDial;
  health: HealthDial;
  detailsOpen: boolean;
  onToggleDetails: () => void;
  details: React.ReactNode;
}) {
  const row = L.heroRow;
  const size = L.gauge.size;
  const colW = size + 24;
  const capStyle = { textAlign: 'center' as const, maxWidth: colW, marginTop: 2 };
  const toggle = (
    <View style={{ alignItems: 'flex-start' }}>
      <View style={{ minHeight: 44, justifyContent: 'center' }}>
        <DetailsToggle testID="vehicle-gauge-details-toggle" title="How sure is this?" color={t.link} open={detailsOpen} onPress={onToggleDetails} />
      </View>
    </View>
  );
  // Compact keeps today's geometry: two halves (A.3.1). From medium up a dial column is its gauge plus 24, and the pair is
  // centred together (A.3.2 "gauges 180, centred"): two flex halves of a 786-pt card put the dials about 360 pt apart
  // (E46 QA defect 22). At L.heroRow they sit beside the status block as before.
  const compact = L.sizeClass === 'compact';
  const dialCol = compact && !row ? { alignItems: 'center' as const, flex: 1, minWidth: 0 } : { alignItems: 'center' as const, width: colW };
  return (
    <Card testID="vehicle-hero">
      <View testID={row ? 'vehicle-hero-row' : undefined}
        style={row ? { flexDirection: 'row', alignItems: 'flex-start', gap: L.gap } : { flexDirection: 'column', gap: L.gap }}>
        <View style={row ? { flex: 1, minWidth: 0, gap: space.md } : { gap: space.md }}>
          <StatusLine status={status} size="hero" tinted updatedText={updatedText} testID="vehicle-status" />
          {note ? (
            <Pressable testID="vehicle-status-note" accessibilityRole="button" onPress={onNote} hitSlop={8}
              style={({ pressed }) => ({ flexDirection: 'row', alignItems: 'flex-start', gap: space.sm, minHeight: 44, paddingVertical: space.xs, opacity: pressed ? 0.7 : 1 })}>
              <View style={{ paddingTop: 1 }}><Glyph name="info" color={t.textDim} /></View>
              <Text maxFontSizeMultiplier={MAX_FONT_SCALE} style={[T.subhead, { color: t.text, flex: 1 }]}>{`Note: ${note} ›`}</Text>
            </Pressable>
          ) : null}
          {flag ?? null}
          {connection}
          {row ? toggle : null}
        </View>
        <View style={row
          ? { flexDirection: 'row', alignItems: 'flex-start', gap: space.md }
          : compact
            ? { flexDirection: 'row', alignItems: 'flex-start', justifyContent: 'space-around', gap: space.md }
            : { flexDirection: 'row', alignItems: 'flex-start', justifyContent: 'center', gap: space.xxl }}>
          <View style={dialCol}>
            <Text maxFontSizeMultiplier={MAX_FONT_SCALE} style={[T.label, { color: t.textDim, marginBottom: space.sm }]}>State of charge</Text>
            <ArcGauge
              testID="gauge-charge"
              value={charge.value01}
              band={charge.band}
              showBandEdges={false}
              color={charge.color}
              label={charge.label}
              size={size}
              stroke={L.gauge.stroke}
              accessibilityLabel={charge.a11y}
            />
            {charge.words ? (
              <Caption testID="gauge-charge-words" style={{ ...capStyle, marginTop: space.xs, color: t.textDim }}>{charge.words}</Caption>
            ) : null}
            {charge.hint ? <Caption style={capStyle}>{charge.hint}</Caption> : null}
          </View>
          <View style={dialCol}>
            <Text maxFontSizeMultiplier={MAX_FONT_SCALE} style={[T.label, { color: t.textDim, marginBottom: space.sm }]}>State of health</Text>
            <ArcGauge
              testID="gauge-health"
              value={health.value01}
              showBandEdges={false}
              color={health.color}
              label={health.label}
              size={size}
              stroke={L.gauge.stroke}
              accessibilityLabel={health.a11y}
            />
            {health.plain ? <Caption testID="gauge-health-plain" style={capStyle}>{health.plain}</Caption> : null}
            {health.why ? <Caption testID="gauge-health-why" style={capStyle}>{health.why}</Caption> : null}
            {health.words ? (
              <Caption testID="gauge-health-words" style={{ ...capStyle, marginTop: space.xs, color: health.wordsColor }}>{health.words}</Caption>
            ) : null}
          </View>
        </View>
      </View>
      {row ? null : <View style={{ marginTop: space.sm }}>{toggle}</View>}
      {detailsOpen ? details : null}
    </Card>
  );
}
