/**
 * E46 spec A.7 / B.5 / A.9 row 12a / A.8.2: the plain words for health labels, the dial, the closed charge hint and
 * Parked current, and the one narrowing of E24's colour.
 *
 * ⚠️ NEVER "Healthy" UNLESS THE LABEL IS Good. The words under the dial used to follow the point, so 78 % with a
 * displayed 70-85 range read "Healthy" beside "At watch line", and the Corolla's provisional 80 % read "Healthy (early
 * estimate)" in green. Coarser, never firmer.
 */
import { SOH_REPLACE_BELOW, SOH_WATCH_BELOW } from '../src/domain/sohEstimation';
import {
  chargeHintWords, healthDialWords, healthFigureShade, healthLabelWords, parkedWords, TOO_SOON_TO_CALL,
} from '../src/ui/statusWords';
import { darkTheme, healthFigureColor, healthFigureWords, lightTheme, type HealthLabel, type Theme } from '../src/ui/theme';

const LABELS: readonly HealthLabel[] = ['Good', 'At watch line', 'Watch', 'At replace line', 'Watch or replace - undetermined', 'Replace', 'Unknown'];
const POINTS: readonly (number | null)[] = [
  null, 0, 0.2, SOH_REPLACE_BELOW - 0.001, SOH_REPLACE_BELOW, 0.5, SOH_WATCH_BELOW - 0.001, SOH_WATCH_BELOW, 0.8, 0.95, 1, 1.05,
];
const THEMES: readonly [string, Theme][] = [['light', lightTheme], ['dark', darkTheme as unknown as Theme]];

describe('healthLabelWords', () => {
  it('the A.7 table, and no pill for Unknown', () => {
    expect(LABELS.map(healthLabelWords)).toEqual(['Healthy', 'May be wearing', 'Wearing', 'May need replacing', 'Uncertain', 'Replace it', null]);
  });
});

describe('healthDialWords', () => {
  it('Good: today\'s healthFigureWords by the point', () => {
    for (const p of POINTS) for (const early of [false, true]) expect(healthDialWords('Good', p, early)).toBe(healthFigureWords(p, early));
  });

  it('labelled healths: the interval\'s words, whatever the point', () => {
    for (const p of POINTS) {
      expect(healthDialWords('At watch line', p, false)).toBe('May be wearing - keep an eye on it');
      expect(healthDialWords('Watch', p, false)).toBe('Wearing - keep an eye on it');
      expect(healthDialWords('At replace line', p, false)).toBe('May need replacing - have it tested');
      expect(healthDialWords('Watch or replace - undetermined', p, false)).toBe('Uncertain - have it tested');
      expect(healthDialWords('Replace', p, false)).toBe('Worn - plan to replace it');
    }
  });

  it('Unknown: the cautious point words below the watch line; "too soon to call" at or above it, or with no number', () => {
    expect(healthDialWords('Unknown', 0.6, false)).toBe(healthFigureWords(0.6, true));
    expect(healthDialWords('Unknown', 0.6, false)).toBe('Wearing - keep an eye on it (early estimate)');
    expect(healthDialWords('Unknown', 0.3, false)).toBe('Worn - plan to replace it (early estimate)');
    expect(healthDialWords('Unknown', SOH_WATCH_BELOW, true)).toBe(TOO_SOON_TO_CALL);
    expect(healthDialWords('Unknown', 0.8, true)).toBe('Early estimate - too soon to call');
    expect(healthDialWords('Unknown', null, false)).toBe(TOO_SOON_TO_CALL);
  });

  it('never "Healthy" unless Good, and no entry says "will"', () => {
    for (const l of LABELS) {
      for (const p of POINTS) {
        for (const early of [false, true]) {
          const w = healthDialWords(l, p, early) ?? '';
          if (l !== 'Good') expect([l, p, w]).not.toEqual([l, p, expect.stringMatching(/Healthy/)]);
          expect(w).not.toMatch(/\bwill\b/i);
        }
      }
      const lw = healthLabelWords(l) ?? '';
      if (l !== 'Good') expect(lw).not.toMatch(/Healthy/);
      expect(lw).not.toMatch(/\bwill\b/i);
    }
  });
});

describe('healthFigureShade: E24 by the number, except no green while the label is Unknown', () => {
  it.each(THEMES)('%s: differs from healthFigureColor only for (Unknown, at or above the watch line), and then it is unknown', (_m, t) => {
    for (const l of LABELS) {
      for (const p of POINTS) {
        const by = healthFigureColor(t, p);
        const shade = healthFigureShade(t, p, l);
        const narrowed = l === 'Unknown' && p != null && p >= SOH_WATCH_BELOW;
        expect([l, p, shade]).toEqual([l, p, narrowed ? t.unknown : by]);
        if (narrowed) expect(by).toBe(t.good);
      }
    }
  });
  it('amber and red by the number stay as E24 has them, Unknown or not', () => {
    expect(healthFigureShade(lightTheme, 0.6, 'Unknown')).toBe(lightTheme.watch);
    expect(healthFigureShade(lightTheme, 0.3, 'Unknown')).toBe(lightTheme.bad);
    expect(healthFigureShade(lightTheme, 0.9, 'Good')).toBe(lightTheme.good);
  });
});

describe('chargeHintWords (A.9 row 12a)', () => {
  it('the four no-number hints in plain words; anything else unchanged', () => {
    expect(chargeHintWords('withheld')).toBe('No number yet');
    expect(chargeHintWords('no reading yet')).toBe('No reading yet');
    expect(chargeHintWords('monitor moved')).toBe('Monitor moved to another vehicle');
    expect(chargeHintWords('no battery connected')).toBe('No battery connected');
    expect(chargeHintWords('last rest, 21 h ago · has been driven since')).toBe('last rest, 21 h ago · has been driven since');
    expect(chargeHintWords('35–100% · last rest, 21 h ago')).toBe('35–100% · last rest, 21 h ago');
    expect(chargeHintWords(null)).toBeNull();
  });
});

describe('parkedWords (A.8.2)', () => {
  it('the table, and no entry says "will"', () => {
    const rows = [
      ['Normal', 'Normal while parked'],
      ['Elevated', 'Higher than usual while parked'],
      ['Too high', 'Too high: something may be draining the battery'],
      ['Inconclusive', 'Can\'t tell yet'],
      ['Not judged', 'Not judged'],
    ] as const;
    for (const [pill, words] of rows) {
      expect(parkedWords(pill)).toBe(words);
      expect(words).not.toMatch(/\bwill\b/i);
    }
  });
});
