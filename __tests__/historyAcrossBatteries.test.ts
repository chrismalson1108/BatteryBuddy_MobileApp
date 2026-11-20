/**
 * OPEN_WORK E45 A3 (Chris, 2026-11-20): "we should still be able to see like the state of charge change over time, the
 * state of health over time ... and then maybe indicate when a new battery was placed in those charts."
 *
 * src/domain/history.ts "Across batteries" on Luke's Camry's REAL rows (test-utils/lukeSwap.ts, bb-read 2026-11-20):
 * the old battery d836d453 (installed 2023-06-01, removed 2026-11-16 18:56:02Z) and the new c6a66965 (installed
 * 18:55:27Z). Pinned: each battery's points are the per-battery function's own on that battery's own input (never the
 * other battery's reference); nothing of one battery is drawn on the other's side of the marker (#36/#37, stamped with
 * the OLD battery but made on the new one, E44, are on neither); the line breaks at the swap; the marker sits at the
 * swap; a battery with nothing graded has nothing drawn; and the new battery's count is never banded from the old
 * battery's anchor. IN-SAMPLE REGRESSION PINS, not accuracy evidence.
 */

import { CHARGING_VOLTS, Chemistry, type CrankEvent, measuredRInt } from '../src/device/contract';
import { resistanceTrendPoints, type GradedCrank } from '../src/domain/estimation';
import {
  batteryChartNote, batteryMarkers, batterySohInput, batterySpans, breakAtMarkers, clipSocHistory, inSpan, rebootSpansFrom,
  resistanceAcrossBatteries, restedPointText, socAcrossBatteries, socAnchorsFrom, socHistory, socHistoryForSpan, socHistoryHours,
  socHistoryCaption, socHomeSpan, socPointText, sohAcrossBatteries, sohHistory, sohHistoryCaption, sohPointText, type BatterySpan, type HourlySoc,
  type SocHistory, type SohHistoryPoint,
} from '../src/domain/history';
import { qualifiedRestedAnchors } from '../src/domain/sohEstimation';
import { LUKE, loadLukeSwap } from '../test-utils/lukeSwap';
// Dates in labels are the phone's local dates (review N4): the expected words are built the same way, so these pass in any zone.
const DAY = (t: number) => new Date(t * 1000).toLocaleDateString([], { month: 'short', day: 'numeric', year: 'numeric' });


const fx = loadLukeSwap();
const H = 3600;
const toCrank = (c: any): GradedCrank => ({
  seq: c.seq, uptimeMs: c.uptime_ms, epochS: c.epoch_s, vRest: c.v_rest, vMin: c.v_min, iPeak: c.i_peak,
  durationMs: c.duration_ms, rInt: measuredRInt(c.r_int), ccaEst: c.cca_est ?? 0, tempC: c.temp_c, sampleCount: c.sample_count,
  flags: c.flags, bucketMs: c.bucket_ms ?? null, prePoints: c.pre_points ?? 0, vMax: c.v_max ?? null, iMax: c.i_max ?? null,
  iAtVmin: c.i_at_vmin ?? null, tVminMs: c.t_vmin_ms ?? null, tIpeakMs: c.t_ipeak_ms ?? null, tRecoverMs: c.t_recover_ms ?? null,
  tCatchMs: c.t_catch_ms ?? null, captureRev: c.capture_rev ?? null,
} as unknown as GradedCrank);

const mainBatteries = fx.batteries.filter((b: any) => b.vehicle_id === LUKE.vehicle);
const oldRow = mainBatteries.find((b: any) => b.id === LUKE.oldBattery);
const newRow = mainBatteries.find((b: any) => b.id === LUKE.newBattery);
const cfae: any[] = fx[`cranks_${LUKE.board}`];
const ofBattery = (id: string) => cfae.filter((c) => c.battery_id === id).map(toCrank);
// The merged boards' starts: by time, as fleetHealth pools them (earlierBoardsMarked).
const merged = LUKE.earlierBoards.flatMap((d) => (fx[`cranks_${d}`] as any[]).map((c, i) => ({ ...toCrank(c), seq: c.seq + (i + 1) * 0 + 10_000_000 * (LUKE.earlierBoards.indexOf(d) + 1) })));
const anchorsOf = (dev: string) => qualifiedRestedAnchors(fx[`ocv_${dev}`] as any, null);
const allAnchors = [...anchorsOf(LUKE.board), ...LUKE.earlierBoards.flatMap(anchorsOf)];
const swapS = LUKE.removedS;
const at = (s: string) => Date.parse(s) / 1000;

describe('batterySpans and batteryMarkers on the real battery rows', () => {
  const spans = batterySpans(mainBatteries);

  test('two spans: the old battery to the new one\'s install date, the new one from the recorded removal, current', () => {
    expect(spans.map((s) => [s.batteryId, s.fromS, s.toS, s.current])).toEqual([
      [LUKE.oldBattery, null, LUKE.installedS, false],
      [LUKE.newBattery, LUKE.removedS, null, true],
    ]);
    // installed_at (18:55:27Z) is 35 s before the removal was recorded: inside AMBIGUOUS_INSTALL_S, so those 35 s are
    // NEITHER battery's (review S3), and the new battery starts at the recorded removal.
    expect(newRow.installed_at).toBe(LUKE.installedS);
    expect(spans[1]).toMatchObject({ installBeforeSwapS: 35, ambiguousFromS: LUKE.installedS });
    expect(inSpan(LUKE.installedS + 10, spans[0]) || inSpan(LUKE.installedS + 10, spans[1])).toBe(false);
    expect(spans[0].label).toBe(`Battery 1 (${DAY(1685638800)} to ${DAY(LUKE.removedS)})`);
    expect(spans[1].label).toBe(`Current battery (since ${DAY(LUKE.removedS)})`);
  });

  test('one marker, labelled, at the new battery\'s start; none for a single battery', () => {
    expect(batteryMarkers(spans)).toEqual([{ t: LUKE.removedS, batteryId: LUKE.newBattery, label: `New battery · ${DAY(LUKE.removedS)}` }]);
    expect(batteryMarkers(batterySpans([oldRow]))).toEqual([]);
    expect(batterySpans([oldRow])[0]).toMatchObject({ fromS: null, toS: null, current: false });
  });

  test('an install date up to 14 days before the recorded swap leaves that window to neither, and the note says so', () => {
    const picked = batterySpans([oldRow, { ...newRow, installed_at: at('2026-11-13T12:00:00Z') }]);
    expect(picked.map((x) => [x.fromS, x.toS])).toEqual([[null, at('2026-11-13T12:00:00Z')], [LUKE.removedS, null]]);
    const note = batteryChartNote(picked.map((span) => ({ span, n: 1 })), 'health');
    expect(note).toContain(`The battery fitted ${DAY(LUKE.removedS)} has an install date 3 days before the swap was recorded; either battery could have been fitted then, so that stretch is drawn on neither side.`);
    // Luke's own 35 s.
    expect(batteryChartNote(batterySpans(mainBatteries).map((span) => ({ span, n: 1 })), 'health')).toContain('an install date 1 min before the swap was recorded');
  });

  test('beyond 14 days the predecessor keeps the window up to the recorded swap, and the note says so', () => {
    const picked = batterySpans([oldRow, { ...newRow, installed_at: at('2026-11-01T12:00:00Z') }]);
    expect(picked.map((x) => [x.fromS, x.toS])).toEqual([[null, LUKE.removedS], [LUKE.removedS, null]]);
    expect(picked[1].ambiguousFromS).toBeUndefined();
    expect(batteryChartNote(picked.map((span) => ({ span, n: 1 })), 'charge')).toContain(
      `The battery fitted ${DAY(LUKE.removedS)} has an install date 15 days before the swap was recorded, too far back to be the swap: it is drawn from the recorded swap, and the battery before it up to then.`);
  });

  test('ordered by removal, not by install date: a replacement dated before the old battery, or with no date, is still last and current (review S2)', () => {
    for (const installed_at of [oldRow.installed_at - 86400, null]) {
      const s2 = batterySpans([{ ...newRow, installed_at }, oldRow]);
      expect(s2.map((x) => [x.batteryId, x.fromS, x.toS, x.current])).toEqual([
        [LUKE.oldBattery, null, LUKE.removedS, false], [LUKE.newBattery, LUKE.removedS, null, true],
      ]);
      expect(batteryMarkers(s2)).toEqual([{ t: LUKE.removedS, batteryId: LUKE.newBattery, label: `New battery · ${DAY(LUKE.removedS)}` }]);
    }
  });

  test('an install date after the recorded removal starts the new battery there (the gap is the old battery\'s)', () => {
    // ...and one picked after it starts the new battery there (the gap is the old battery's).
    const later = batterySpans([oldRow, { ...newRow, installed_at: LUKE.removedS + 3 * H }]);
    expect(later[1].fromS).toBe(LUKE.removedS + 3 * H);
    expect(later[0].toS).toBe(LUKE.removedS + 3 * H);
  });

  test('three batteries tile the axis in order, whatever order the rows come in', () => {
    const third = { ...newRow, id: 'third', installed_at: at('2027-03-01T12:00:00Z'), removed_at: null };
    const s3 = batterySpans([third, { ...newRow, removed_at: at('2027-03-01T12:00:00Z') }, oldRow]);
    expect(s3.map((s) => s.batteryId)).toEqual([LUKE.oldBattery, LUKE.newBattery, 'third']);
    expect(s3.map((s) => [s.fromS, s.toS])).toEqual([[null, LUKE.installedS], [LUKE.removedS, at('2027-03-01T12:00:00Z')], [at('2027-03-01T12:00:00Z'), null]]);
    expect(s3.filter((s) => s.current).map((s) => s.batteryId)).toEqual(['third']);
    expect(s3[1].label).toBe(`Battery 2 (${DAY(LUKE.removedS)} to ${DAY(at('2027-03-01T12:00:00Z'))})`);
  });
});

describe('the real starts around the swap', () => {
  test('#36 and #37 carry the OLD battery but were made after the swap (E44); the new battery\'s own begin at #38', () => {
    const after = cfae.filter((c) => c.epoch_s >= swapS);
    expect(after.slice(0, 2).map((c) => [c.seq, c.battery_id])).toEqual([[36, LUKE.oldBattery], [37, LUKE.oldBattery]]);
    expect(after.slice(2).every((c) => c.battery_id === LUKE.newBattery)).toBe(true);
    expect(cfae.filter((c) => c.battery_id === LUKE.newBattery)).toHaveLength(12);
  });
});

describe('sohAcrossBatteries', () => {
  const spans = batterySpans(mainBatteries);
  const oldInput = batterySohInput(oldRow, { cranks: [...ofBattery(LUKE.oldBattery), ...merged], restedOcv: allAnchors, deviceId: LUKE.board });
  const newInput = batterySohInput(newRow, { cranks: ofBattery(LUKE.newBattery), restedOcv: allAnchors, deviceId: LUKE.board });
  const out = sohAcrossBatteries([{ span: spans[0], input: oldInput }, { span: spans[1], input: newInput }]);
  const ofB = (id: string) => out.points.filter((p) => p.batteryId === id);
  const strip = (ps: SohHistoryPoint[]) => ps.map(({ batteryId: _b, batteryBreak: _x, breakBefore: _y, ...p }) => p);

  test('each battery\'s points are sohHistory on that battery\'s own input, cut to its span', () => {
    const cut = (i: typeof oldInput, s: BatterySpan) => ({
      ...i, cranks: i.cranks.filter((c) => inSpan(c.epochS, s)), restedOcv: (i.restedOcv ?? []).filter((a) => inSpan(a.epochS, s)),
    });
    expect(strip(ofB(LUKE.oldBattery))).toEqual(strip(sohHistory(cut(oldInput, spans[0]))));
    expect(strip(ofB(LUKE.newBattery))).toEqual(strip(sohHistory(cut(newInput, spans[1]))));
    expect(ofB(LUKE.oldBattery).length).toBeGreaterThan(10);
  });

  test('a battery\'s reference is its own: changing the new battery\'s rating moves none of the old battery\'s points', () => {
    const other = sohAcrossBatteries([
      { span: spans[0], input: oldInput },
      { span: spans[1], input: batterySohInput({ ...newRow, rated_cca: 400 }, { cranks: ofBattery(LUKE.newBattery), restedOcv: allAnchors, deviceId: LUKE.board }) },
    ]);
    expect(strip(other.points.filter((p) => p.batteryId === LUKE.oldBattery))).toEqual(strip(ofB(LUKE.oldBattery)));
  });

  test('nothing of either battery on the other side of the marker, and #36/#37 on neither', () => {
    expect(ofB(LUKE.oldBattery).every((p) => p.t < swapS)).toBe(true);
    expect(ofB(LUKE.newBattery).every((p) => p.t >= swapS)).toBe(true);
    const t36 = cfae.filter((c) => c.seq === 36 || c.seq === 37).map((c) => c.epoch_s);
    expect(out.points.some((p) => t36.includes(p.t))).toBe(false);
  });

  test('the line breaks before the first point after the swap, and only the battery break is flagged as one', () => {
    const fake = sohAcrossBatteries([
      { span: spans[0], input: oldInput },
      // A second battery with the old one's own starts moved past the swap: it must break, not join.
      { span: spans[1], input: { ...oldInput, cranks: ofBattery(LUKE.oldBattery).map((c) => ({ ...c, epochS: c.epochS! + 20 * 86400 })) } },
    ]);
    const i = fake.points.findIndex((p) => p.t >= swapS);
    expect(i).toBeGreaterThan(0);
    expect(fake.points[i]).toMatchObject({ breakBefore: true, batteryBreak: true, batteryId: LUKE.newBattery });
    expect(fake.points.filter((p) => p.batteryBreak)).toHaveLength(1);
    // The caption counts capture breaks only; the battery change is the battery note's (review N5: exact count).
    const capture = fake.points.filter((p) => p.breakBefore && !p.batteryBreak).length;
    const all = fake.points.filter((p) => p.breakBefore).length;
    expect(all).toBe(capture + 1);
    const say = (n: number) => `The line breaks ${n === 1 ? 'once' : `${n} times`} where the monitor's crank capture changed`;
    const cap = sohHistoryCaption(fake.points);
    if (capture > 0) expect(cap).toContain(say(capture)); else expect(cap).not.toContain('The line breaks');
    expect(cap).not.toContain(say(all));
  });

  test('the counts are each battery\'s points; a battery with none gets the note\'s empty-stretch sentence (review N5)', () => {
    // These cranks are unmarked (computeSoh's deprecated unclassified path), so the new battery grades here; on the
    // screens, marked as fleetHealth marks them, it does not (batterySwapCharts.screens). In-sample pin.
    expect(out.counts.map((c) => [c.span.batteryId, c.n])).toEqual([[LUKE.oldBattery, ofB(LUKE.oldBattery).length], [LUKE.newBattery, 8]]);
    expect(batteryChartNote(out.counts, 'health')).not.toContain('has no health figure');
    const none = sohAcrossBatteries([{ span: spans[0], input: oldInput }, { span: spans[1], input: { ...newInput, cranks: [] } }]);
    expect(none.points.filter((p) => p.batteryId === LUKE.newBattery)).toHaveLength(0);
    const note = batteryChartNote(none.counts, 'health');
    expect(note).toContain(`the dashed line marks the new battery fitted ${DAY(LUKE.removedS)}`);
    expect(note).toContain("judged against its own rating and baseline");
    expect(note).toContain(`Current battery (since ${DAY(LUKE.removedS)}) has no health figure yet, so its stretch is empty.`);
    expect(batteryChartNote(out.counts.slice(0, 1), 'health')).toBe('');
    // A removed battery will never have one: no "yet" (review N3).
    const removedEmpty = batteryChartNote([{ ...out.counts[0], n: 0 }, out.counts[1]], 'health');
    expect(removedEmpty).toContain(`Battery 1 (${DAY(1685638800)} to ${DAY(LUKE.removedS)}) has no health figure, so its stretch is empty.`);
  });

  test('E45 B1: batterySohInput carries a learned reference, and the battery\'s points are sohHistory on it', () => {
    // The new battery's learned reference as fleetHealth computes it on these rows (A2: #41/#42/#43/#46/#48, 4.756 mOhm).
    const L = {
      r25: 0.004756207828375092, r25Lo: 0.004668808939275237, r25Hi: 0.004879441977289748, coverage: 0.9375, n: 5,
      seqs: [41, 42, 43, 46, 48], restarts: 5, segment: 'C', fromS: 1794947981, toS: 1795117699,
    };
    const learnedIn = batterySohInput(newRow, { cranks: ofBattery(LUKE.newBattery), restedOcv: allAnchors, deviceId: LUKE.board, learnedReference: L });
    expect(learnedIn.learnedReference).toEqual(L);
    expect(newInput.learnedReference).toBeNull();
    const across = sohAcrossBatteries([{ span: spans[0], input: oldInput }, { span: spans[1], input: learnedIn }]);
    const pts = across.points.filter((p) => p.batteryId === LUKE.newBattery);
    const own = sohHistory({
      ...learnedIn, cranks: learnedIn.cranks.filter((c) => inSpan(c.epochS, spans[1])),
      restedOcv: (learnedIn.restedOcv ?? []).filter((a) => inSpan(a.epochS, spans[1])),
    });
    expect(strip(pts)).toEqual(strip(own));
    // ...and the reference moves them: on the rated basis the same starts read lower (E44: 67.4 % against ~100 %).
    const rated = ofB(LUKE.newBattery);
    const withL = new Map(pts.map((p) => [p.t, p.soh]));
    const both = rated.filter((p) => withL.has(p.t));
    expect(both.length).toBeGreaterThan(0);
    for (const p of both) expect(withL.get(p.t)!).toBeGreaterThan(p.soh);
    // The old battery's points do not move with the new battery's reference.
    expect(strip(across.points.filter((p) => p.batteryId === LUKE.oldBattery))).toEqual(strip(ofB(LUKE.oldBattery)));
  });

  test('the wear span in the caption is one battery\'s, not first-to-last across both', () => {
    const pts: SohHistoryPoint[] = [
      { t: 0, soh: 0.9, band: 'good', cranksUsed: 5, batteryId: 'a' },
      { t: 30 * 86400, soh: 0.9, band: 'good', cranksUsed: 5, batteryId: 'a' },
      { t: 100 * 86400, soh: 0.95, band: 'good', cranksUsed: 5, batteryId: 'b', breakBefore: true, batteryBreak: true },
      { t: 101 * 86400, soh: 0.95, band: 'good', cranksUsed: 5, batteryId: 'b' },
    ];
    expect(sohHistoryCaption(pts)).toContain('30 days of cranks: a wear trend needs at least 90 days');
    expect(sohHistoryCaption(pts)).not.toContain('The line breaks once');
  });
});

describe('resistanceAcrossBatteries on the real starts', () => {
  const spans = batterySpans(mainBatteries);
  const oldPts = resistanceTrendPoints([...ofBattery(LUKE.oldBattery), ...merged], { chemistry: Chemistry.Flooded, anchors: allAnchors });
  const newPts = resistanceTrendPoints(ofBattery(LUKE.newBattery), { chemistry: Chemistry.Flooded, anchors: allAnchors });
  const out = resistanceAcrossBatteries([{ span: spans[0], points: oldPts }, { span: spans[1], points: newPts }]);

  test('two batteries, each on its side of the marker, broken at the swap', () => {
    const o = out.points.filter((p) => p.batteryId === LUKE.oldBattery);
    const n = out.points.filter((p) => p.batteryId === LUKE.newBattery);
    expect(o.length).toBeGreaterThan(10);
    expect(n.length).toBeGreaterThan(2);
    expect(o.every((p) => p.t < swapS) && n.every((p) => p.t >= swapS)).toBe(true);
    const first = out.points.findIndex((p) => p.batteryId === LUKE.newBattery);
    expect(out.points[first]).toMatchObject({ breakBefore: true, batteryBreak: true, batteryLabel: `Current battery (since ${DAY(LUKE.removedS)})` });
    expect(out.points.filter((p) => p.batteryBreak)).toHaveLength(1);
    expect(out.markers).toEqual([{ t: swapS, batteryId: LUKE.newBattery, label: `New battery · ${DAY(LUKE.removedS)}` }]);
    // The two batteries really differ (E44: R25 4.70 vs 5.35 mOhm): a joined line would have read as a 12 % "improvement".
    const med = (xs: number[]) => xs.sort((a, b) => a - b)[Math.floor(xs.length / 2)];
    expect(med(n.map((p) => p.v))).toBeLessThan(med(o.map((p) => p.v)) * 0.92);
  });

  test('a start stamped with the old battery but timed after the swap is on neither side (#36/#37, E44)', () => {
    const c36 = cfae.find((c) => c.seq === 36);
    const planted = [...oldPts, { t: c36.epoch_s, v: 4.87, u: 0, segment: oldPts[oldPts.length - 1].segment, restClass: null, seq: 36 }];
    const cut = resistanceAcrossBatteries([{ span: spans[0], points: planted }, { span: spans[1], points: newPts }]);
    expect(cut.points.some((p) => p.t === c36.epoch_s)).toBe(false);
    expect(cut.points).toHaveLength(out.points.length);
  });
});

describe('the charge count across the swap (cfae log 11-15 16:00Z .. 11-17 16:00Z)', () => {
  const spans = batterySpans(mainBatteries);
  const samples: any[] = fx[`samples_${LUKE.board}`];
  const byHour = new Map<number, number[]>();
  for (const s of samples) if (s.soc != null) (byHour.get(Math.floor(s.epoch_s / H) * H) ?? byHour.set(Math.floor(s.epoch_s / H) * H, []).get(Math.floor(s.epoch_s / H) * H)!).push(s.soc);
  const raw: HourlySoc[] = [...byHour].map(([hour_s, xs]) => ({ hour_s, soc: xs.reduce((a, b) => a + b, 0) / xs.length }));
  const hours = socHistoryHours(samples.map((s) => ({ epoch_s: s.epoch_s, volts: s.volts, amps: s.amps, temp_c: s.temp_c, tempValid: true })));
  const reads = (fx[`est_${LUKE.board}`] as any[]).map((r) => ({ ...r, anchored: r.anchored ? 1 : 0 }));
  const readings = (fx[`ocv_${LUKE.board}`] as any[]).map((o) => ({ epoch_s: o.epoch_s, method: o.rested_s >= 43200 ? 2 : 1, volts: o.volts, temp_c: o.temp_c, rested_s: o.rested_s }));
  const countAnchors = socAnchorsFrom({ reads, readings, firmware: '0.46.0', tempInvalidAt: () => false });
  const base = {
    raw, rollups: [], anchors: anchorsOf(LUKE.board), chemistry: Chemistry.Flooded, sinceS: fx.window.samples_from_s, countAnchors, hours,
    rebootSpans: rebootSpansFrom(reads), ratedAh: 50, ratedCca: 640, zeroed: false, deviceId: LUKE.board,
  };
  const oldSoc = socHistoryForSpan(base, spans[0]);
  const newSoc = socHistoryForSpan(base, spans[1]);

  test('the board\'s count runs on through the swap: its anchors after the swap still name the old battery\'s rest', () => {
    // E44: the board kept the OLD battery's 11-15 17:12Z 12-hour rest as its anchor after the swap.
    expect(readings.some((r) => r.epoch_s === 1794766320 || Math.abs(r.epoch_s - at('2026-11-15T17:12:00Z')) < 60)).toBe(true);
    expect(countAnchors.some((a) => a.epochS < swapS)).toBe(true);
    expect(countAnchors.filter((a) => a.epochS >= swapS && a.epochS < fx.window.samples_to_s)).toEqual([]);
  });

  test('each battery has only whole hours inside its span; the hour of the swap is neither\'s', () => {
    const swapHour = Math.floor(swapS / H) * H;
    expect(oldSoc.counted.every((p) => p.t + H <= swapS)).toBe(true);
    expect(newSoc.counted.every((p) => p.t >= swapS)).toBe(true);
    expect([...oldSoc.counted, ...newSoc.counted].some((p) => p.t === swapHour)).toBe(false);
    expect(oldSoc.counted.length).toBeGreaterThan(20);
  });

  test('⚠️ the new battery\'s count before its own first re-anchor is not drawn at all, and is counted (review S1)', () => {
    // Every hour of the new battery in this window is the board's count still anchored on the OLD battery's 11-15 rest:
    // the headline refuses that count (shownCharge.boardForBattery), so the chart does not draw it either.
    const unsplit = socHistory(base);
    const after = unsplit.counted.filter((p) => p.t >= swapS);
    expect(after.length).toBeGreaterThan(15);
    expect(newSoc.counted).toEqual([]);
    expect(newSoc.beforeOwnAnchor).toBe(after.length);
    expect(socHistoryCaption(newSoc, false)).toContain(`${after.length} hours after a battery change are not drawn: the monitor's count was still anchored on the previous battery's resting reading`);
    // The old battery has no predecessor here: nothing of its own is withheld.
    expect(oldSoc.beforeOwnAnchor).toBeUndefined();
  });

  test('the dots are each battery\'s own resting readings', () => {
    expect(oldSoc.rested.every((r) => r.t < swapS) && newSoc.rested.every((r) => r.t >= swapS)).toBe(true);
  });

  test('socAcrossBatteries: one series, broken at the swap, tagged, counts summed, marker', () => {
    // The new battery re-anchored on its own after the window: a reading at 11-17 12:00Z (synthetic, inside the log).
    const own = { epochS: at('2026-11-17T12:00:00Z'), kind: 'rested65orRestored' as const, volts: 12.68, tempC: 20, tempValid: true, parkedS: 3900, source: 'reading' as const };
    const newOwn = socHistoryForSpan({ ...base, countAnchors: [...countAnchors, own] }, spans[1]);
    expect(newOwn.counted.length).toBeGreaterThan(0);
    expect(newOwn.counted.every((p) => p.t >= own.epochS)).toBe(true);
    const all = socAcrossBatteries([{ span: spans[0], soc: oldSoc }, { span: spans[1], soc: newOwn }]);
    expect(all.counted).toHaveLength(oldSoc.counted.length + newOwn.counted.length);
    const i = all.counted.findIndex((p) => p.batteryId === LUKE.newBattery);
    expect(all.counted[i]).toMatchObject({ breakBefore: true, batteryBreak: true });
    expect(all.counted.filter((p) => p.breakBefore)).toHaveLength(1);
    expect(all.breaks!.noAnchor).toBe(oldSoc.breaks!.noAnchor + newOwn.breaks!.noAnchor);
    expect(all.beforeOwnAnchor).toBe(newOwn.beforeOwnAnchor);
    expect(all.markers).toEqual(batteryMarkers(spans));
    expect(all.caveats).toEqual(newOwn.caveats);
    expect(batteryChartNote(all.counts, 'charge')).toContain("a new battery's line starts only once the count is re-anchored on a resting reading of its own");
  });
});

describe('SYNTHETIC: a count banded from the old battery\'s anchor is not carried over to the new one', () => {
  // A quiet, fully logged night at 25 °C, a zeroed channel, a 12-hour rest on the OLD battery two hours before the swap.
  const spans = batterySpans(mainBatteries);
  const anchorS = Math.floor(swapS / H) * H - 2 * H;
  const hoursS = [-2, -1, 0, 1, 2, 3].map((k) => Math.floor(swapS / H) * H + k * H);
  const base = {
    raw: hoursS.map((hour_s) => ({ hour_s, soc: 0.9 })), rollups: [], anchors: [], chemistry: Chemistry.Flooded, sinceS: hoursS[0],
    countAnchors: [{ epochS: anchorS, kind: 'rested12h' as const, volts: 12.65, tempC: 25, tempValid: true, parkedS: 13 * H, source: 'reading' as const }],
    hours: hoursS.map((hour_s) => ({ hour_s, bins: { 25: H }, invalidS: 0, chargeAh: 0, dischargeAh: 0.02, fault: false, source: 'raw' as const })),
    ratedAh: 50, ratedCca: 640, zeroed: true, deviceId: LUKE.board,
    cal: { deviceId: LUKE.board, zeroed: true, zeroedAtS: anchorS - 86400, zeroTempC: 25, shuntMicroOhm: 100, itcCountsPerC: 0 },
  };
  test('unsplit, the hours after the swap carry the old anchor\'s band; per battery they are not drawn', () => {
    const unsplit = socHistory(base).counted.filter((p) => p.t >= swapS);
    const split = socHistoryForSpan(base, spans[1]);
    expect(unsplit.length).toBeGreaterThan(0);
    expect(unsplit.every((p) => p.lo != null && p.hi != null)).toBe(true);
    expect(split.counted).toEqual([]);
    expect(split.beforeOwnAnchor).toBe(unsplit.length);
    // The old battery keeps its own band.
    expect(socHistoryForSpan(base, spans[0]).counted.some((p) => p.lo != null)).toBe(true);
  });
});

describe('an earlier board\'s built series split by span', () => {
  const spans = batterySpans(mainBatteries);
  const h: SocHistory = {
    counted: [{ t: swapS - 5 * H, v: 80 }, { t: swapS - H / 2, v: 80 }, { t: swapS + H, v: 70 }],
    rested: [{ t: swapS - 2 * H, v: 85, volts: 12.6, settled: false }],
    longestUnanchoredH: 30, notPlotted: 2, breaks: { noAnchor: 3, fault: 0, reboot: 0, withheld: 0 },
  };
  test('points go to their span; the caption counts stay with the span of its newest point only', () => {
    expect(socHomeSpan(h, spans)).toBe(spans[1]);
    const a = clipSocHistory(h, spans[0], socHomeSpan(h, spans) === spans[0]);
    const b = clipSocHistory(h, spans[1], socHomeSpan(h, spans) === spans[1]);
    expect(a.counted.map((p) => p.t)).toEqual([swapS - 5 * H]);
    expect(a.rested).toHaveLength(1);
    expect(b.counted.map((p) => p.t)).toEqual([swapS + H]);
    expect([a.notPlotted ?? 0, b.notPlotted ?? 0]).toEqual([0, 2]);
    expect([a.breaks!.noAnchor, b.breaks!.noAnchor]).toEqual([0, 3]);
  });
});

describe('breakAtMarkers (the terminal-voltage chart)', () => {
  test('the first hour at or after a marker starts a new stroke', () => {
    const pts = [0, 1, 2, 3].map((k) => ({ t: swapS - 2 * H + k * H, v: 12.6 }));
    expect(breakAtMarkers(pts, [{ t: swapS }]).map((p) => p.breakBefore === true)).toEqual([false, false, true, false]);
    expect(breakAtMarkers(pts, []).some((p) => p.breakBefore)).toBe(false);
  });
});

describe('a selected point in words carries its range and tier', () => {
  test('counted hour, with and without a band', () => {
    expect(socPointText({ t: 0, v: 82.4, lo: 70.2, hi: 91.6, tier: 'rough' })).toBe('Count 82 % (70–92 %, Rough)');
    expect(socPointText({ t: 0, v: 94.4 })).toBe('Count 94 % (no band here: it cannot be bounded)');
  });
  test('resting reading', () => {
    expect(restedPointText({ t: 0, v: 88, volts: 12.6081, settled: false, tier: 'estimated', lo: 80.5, hi: 95.2 })).toBe('Resting reading 88 % at 12.608 V (80–96 %, Estimated)');
  });
  test('health: the qualified figure, the E12 wide figure, or no qualifier', () => {
    const q = { quantity: 'health_pct', tier: 'rough', value: 82, lo: 70, hi: 93, terms: [], caps: [], reason: null } as any;
    expect(sohPointText({ soh: 0.82, q })).toMatch(/^Health ≈80% \(70–95%, Rough\)$/);
    expect(sohPointText({ soh: 0.5, q: null })).toBe('Health 50 % (no qualifier)');
  });
});

void CHARGING_VOLTS; void (null as unknown as CrankEvent);
