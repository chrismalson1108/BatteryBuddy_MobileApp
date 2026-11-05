/** Where a battery's resistance sits between a new battery's and the replace line, for the end-of-life card. */
import React from 'react';
import { View, Text } from 'react-native';

import type { PreliminaryEol } from '../domain/eolPreliminary';
import { space, type as T, useTheme } from './theme';

export function ReplaceLineBar({ eol }: { eol: PreliminaryEol }) {
  const t = useTheme();
  const from = eol.rNewOhm * 0.9;
  const to = Math.max(eol.rLineHiOhm ?? eol.rLineOhm, eol.rNowOhm) * 1.05;
  const at = (r: number) => `${Math.max(0, Math.min(100, ((r - from) / (to - from)) * 100))}%` as const;
  const lineLabel = `Replace line ${(eol.rLineOhm * 1000).toFixed(2)} mΩ`;
  const color = eol.position === 'below' ? t.good : eol.position === 'at' ? t.watch : t.bad;
  return (
    <View testID="eol-replace-line-bar" style={{ marginTop: space.md, marginBottom: space.sm }}>
      <View style={{ height: 12, borderRadius: 6, backgroundColor: t.border, overflow: 'hidden' }}>
        {eol.rLineLoOhm != null && eol.rLineHiOhm != null ? (
          <View style={{ position: 'absolute', top: 0, bottom: 0, left: at(eol.rLineLoOhm), width: `${(parseFloat(at(eol.rLineHiOhm)) - parseFloat(at(eol.rLineLoOhm)))}%`, backgroundColor: t.watch, opacity: 0.3 }} />
        ) : null}
        <View style={{ position: 'absolute', top: 0, bottom: 0, left: at(eol.rLineOhm), width: 2, backgroundColor: t.text }} />
      </View>
      <View style={{ position: 'absolute', top: -2, left: at(eol.rNowOhm), width: 16, height: 16, marginLeft: -8, borderRadius: 8, borderWidth: 2, borderColor: t.surface, backgroundColor: color }} />
      <View style={{ height: 16, marginTop: space.xs }}>
        <Text style={[T.caption, { color: t.textDim, position: 'absolute', left: 0 }]}>{`New ${(eol.rNewOhm * 1000).toFixed(1)} mΩ`}</Text>
        {/* Under the line itself, not at the end of the bar. */}
        {parseFloat(at(eol.rLineOhm)) > 70
          ? <Text style={[T.caption, { color: t.textDim, position: 'absolute', right: 0 }]}>{lineLabel}</Text>
          : <Text style={[T.caption, { color: t.textDim, position: 'absolute', left: at(eol.rLineOhm), width: 160, marginLeft: -80, textAlign: 'center' }]}>{lineLabel}</Text>}
      </View>
    </View>
  );
}
